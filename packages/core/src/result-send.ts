import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { DEVICE_IDS, runItemKey } from './device';
import { projectKeyOf } from './evidence';
import { redactNetUrl } from './net-rules';
import { registeredSecretNames, secretUses } from './project-secrets';
import { Record, Run } from './records';
import type { RecordStore, RunWithRecords } from './record-store';
import { openResults, resultsStatus, type EchoAccess } from './result-config';
import { ResultStoreError, sameResultPlace, type ResultPlace, type ResultStore, type ResultStoreOptions } from './result-store';
import { CaseResult, StepStatus, TaskReason } from './schema';
import { maskSecrets } from './secret-scan';
import { KeychainValueBroken, resolveSecret, secretNameProblem } from './secrets';
import { COMMON_ACCOUNT } from './test-graph';

/**
 * 終わった実行を、テスト先の結果の保存先へ送る（アプリと CLI が同じものを使う）。
 *
 * - 送る分は実行が終わったときに手元の記録（result_sends）へ控える。送れなければ残り、次の機会に送り直す。つなぐ前の実行は送らない
 * - 並び: runs/<テスト先の id>-<実行の id>/ の evidence/<記録の id>/<番号>.<拡張子> → records/<記録の id>.json → run.json。
 *   run.json を最後に置くので、読む側は run.json があれば全部そろっているとみなせる
 * - 送るのは下の形（SharedRun・SharedRecord）に書いた項目だけ。録画・trace・画面の文字・取り出した値・受け取ったファイルは送らない
 * - 文の中の秘密と手元のパスは、控えるときに伏せて固める。送り直しでもそれを使う（後で秘密を変えても、前の値が伏せられずに出ない）
 * - 写真は中を消せないので、共通のログインを使った記録の分と、同じ画面の文字に秘密があった分は送らない
 * - 1 つ置くたびに、いまの許し（つないであるか・写真も送るか）を確かめる。途中で切れば、そこから先は送らない
 */

/** run.json。project はテスト先の id（project.yaml の results.id）。手元の鍵は PC ごとに違うので送らない */
export const SharedRun = Run.extend({ v: z.literal(1), records: z.array(z.string()) });
export type SharedRun = z.infer<typeof SharedRun>;

const Text = z.string().optional();
/** 写真を送らなかった理由: off = 写真は送らない設定・common = 共通のログインを使った・secret = 画面に秘密があった・gone = 手元の保存の上限で消えていた */
const NoPhoto = z.enum(['off', 'common', 'secret', 'gone']).optional();
type NoPhoto = z.infer<typeof NoPhoto>;
/** records/<id>.json */
export const SharedRecord = Record.extend({
  v: z.literal(1),
  result: z
    .object({
      steps: z.array(
        z.object({
          index: z.number(),
          action: z.string(),
          describe: z.string(),
          status: StepStatus,
          tStartMs: z.number(),
          tEndMs: z.number(),
          sourceNode: Text,
          sourceTitle: Text,
          account: Text,
          url: Text,
          error: Text,
          phase: z.enum(['finally', 'cleanup']).optional(),
          by: z.enum(['human', 'ai']).optional(),
          why: Text,
          screen: Text,
          target: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).optional(),
          /** この記録の evidence/ の中の名前。無ければ noPhoto に理由（撮っていなければどちらも無い） */
          photo: Text,
          noPhoto: NoPhoto,
        }),
      ),
      units: z
        .array(
          z.object({
            key: z.string(),
            title: z.string(),
            kind: z.enum(['op', 'check', 'task']),
            account: z.string(),
            device: z.enum(DEVICE_IDS).optional(),
            status: z.enum(['passed', 'failed', 'notRun']),
            confirms: Text,
            error: Text,
            task: z.object({ result: z.enum(['done', 'not-done', 'not-judged']), reason: TaskReason.optional(), note: Text, impression: Text }).optional(),
          }),
        )
        .optional(),
      features: CaseResult.shape.features,
      checks: z
        .array(z.object({ title: z.string(), expected: z.string(), result: z.enum(['passed', 'failed', 'unverified']), observed: z.string(), url: Text, at: Text, photo: Text, noPhoto: NoPhoto }))
        .optional(),
      diagnosis: z.object({ category: z.string(), summary: z.string(), evidence: z.string() }).optional(),
      finallyFailed: z.boolean().optional(),
      attempts: z.number().optional(),
      flaky: z.literal(true).optional(),
    })
    .optional(),
});
export type SharedRecord = z.infer<typeof SharedRecord>;

/** 伏せ字の印を入れると形が壊れる項目（echo が決める値だけ。人・ページ・AI が書く文は入れない） */
const FIXED = new Set(['id', 'run', 'project', 'records', 'runId', 'status', 'kind', 'trigger', 'action', 'device', 'photo', 'noPhoto', 'startedAt', 'finishedAt', 'at', 'phase', 'by', 'result', 'reason', 'category', 'commit']);

const LOCAL_PATH = /(^|[\s"'`(<=\u300c]|file:\/\/)((?:[A-Za-z]:[\\/]|\/(?:Users|home|root|private|var|tmp|opt|mnt|Volumes|Applications)\/)[^\s"'`<>)\u300d]+)/g;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** このテスト先で使う秘密の値。読めない（鍵の置き場が閉じている）ときは throw し、伏せずに送ることをしない */
function secretValues(project: Project): string[] {
  const names = new Set([...registeredSecretNames(project), ...secretUses(project).keys()]);
  return [...names].flatMap((name) => {
    if (secretNameProblem(name)) return [];
    try {
      const s = resolveSecret(name);
      return s ? [s.value] : [];
    } catch (e) {
      // 壊れた値は実行でも使えていない
      if (e instanceof KeychainValueBroken) return [];
      throw e;
    }
  });
}
type Project = Parameters<typeof openResults>[0];

/** 送る文の伏せ字: 登録した秘密の値・秘密の形をしたもの・URL の問い合わせの秘密・手元のパス */
export function resultMasker(values: readonly string[], dirs: readonly string[]): (text: string) => string {
  const forms = [...new Set(values.flatMap((v) => [v, encodeURIComponent(v)]))].filter(Boolean).sort((a, b) => b.length - a.length);
  // 短い値は語の一部と偶然重なるので、単独で現れたときだけ
  const secret = forms.map((v) => new RegExp(v.length < 4 ? `(?<![\\p{L}\\p{N}])${escapeRe(v)}(?![\\p{L}\\p{N}])` : escapeRe(v), 'gu'));
  const local = [...new Set(dirs.flatMap((d) => [d, d.replaceAll('\\', '/'), encodeURI(d.replaceAll('\\', '/'))]))].filter((d) => d.length > 1).sort((a, b) => b.length - a.length);
  return (text) => {
    let out = secret.reduce((s, re) => s.replace(re, () => '***'), text);
    for (const d of local) out = out.replaceAll(d, '~');
    out = out.replace(/\bhttps?:\/\/[^\s"'`<>]+/g, (u) => redactNetUrl(u));
    // ホームの外の、手元のファイルの場所（最後の名前だけ残す）。URL の中の path は区切りの後ろから始まらないので当たらない
    out = out.replace(LOCAL_PATH, (_m, head: string, p: string) => `${head}…/${p.split(/[\\/]/).filter(Boolean).at(-1)}`);
    return maskSecrets(out).text;
  };
}

function maskAll<T>(v: T, mask: (s: string) => string, key = ''): T {
  if (typeof v === 'string') return (FIXED.has(key) ? v : mask(v)) as T;
  if (Array.isArray(v)) return v.map((x) => maskAll(x, mask, key)) as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskAll(x, mask, k)])) as T;
  return v;
}

/** 共通のログイン（端末に 1 つの、外のサービスのログイン）を使ったか。使っていれば写真を送らない */
export function usedCommonLogin(as: string | undefined, r: CaseResult | null): boolean {
  return as === COMMON_ACCOUNT || [...(r?.units ?? []), ...(r?.steps ?? [])].some((x) => x.account === COMMON_ACCOUNT) || !!r?.checks?.some((c) => c.common);
}

/** 控えに入れる中身（伏せ字の済んだもの）。写真は手元の置き場から送るときに読む */
type Payload = { run: SharedRun; records: Array<{ body: SharedRecord; /** 置き場（runs/）からの場所 */ dir: string }> };

const PHOTO = /^steps\/([A-Za-z0-9_-]+\.(?:png|jpg))$/;

function payloadOf(project: Project, run: RunWithRecords, id: string, photosOk: boolean): Payload {
  const mask = resultMasker(secretValues(project), [project.root, os.homedir()]);
  const records = run.records.map((record) => {
    const caseId = runItemKey(record.test, record.device);
    const r = project.readCaseResult(run.runId, caseId);
    const why: NoPhoto = !photosOk ? 'off' : usedCommonLogin(record.as, r) ? 'common' : undefined;
    /** texts = その写真と同じ画面の文字（分かる分） */
    const photo = (rel: string | undefined, texts: Array<string | undefined>): { photo?: string; noPhoto?: NoPhoto } => {
      const name = rel && PHOTO.exec(rel)?.[1];
      if (!name) return {};
      const no = why ?? (texts.some((x) => x && mask(x) !== x) ? 'secret' : undefined);
      return no ? { noPhoto: no } : { photo: name };
    };
    const { evidence: _evidence, ...rest } = record;
    const result = r && {
      ...r,
      steps: r.steps.map((s) => ({ ...s, ...photo(s.screenshot, [s.aria, s.observed?.text, ...Object.values(s.took ?? {})]) })),
      checks: r.checks?.map((c) => ({ ...c, ...photo(c.shot, [c.observed]) })),
    };
    // parse が、形に書いていない項目を落とす
    return { body: maskAll(SharedRecord.parse({ ...rest, v: 1, project: id, ...(result ? { result } : {}) }), mask), dir: `${run.runId}/${caseId}` };
  });
  const { records: all, ...rest } = run;
  return { run: maskAll(SharedRun.parse({ ...rest, v: 1, project: id, records: all.map((r) => r.id) }), mask), records };
}

const json = (v: unknown) => Buffer.from(JSON.stringify(v));
/** 写真を同時に送る数 */
const PARALLEL = 4;
/** 送っている途中で接続を外した・保存先を替えた */
class Stopped extends Error {}

async function sendRun(project: Project, { run, records }: Payload, store: ResultStore, place: ResultPlace): Promise<void> {
  const allowed = (): { photos: boolean } => {
    const s = resultsStatus(project);
    if (s.state !== 'ready' || !sameResultPlace(s.place!, place)) throw new Stopped();
    return s;
  };
  const base = `runs/${run.project}-${run.id}`;
  for (const { body, dir } of records) {
    const items = [...(body.result?.steps ?? []), ...(body.result?.checks ?? [])];
    const left = [...new Set(items.flatMap((x) => x.photo ?? []))];
    const no = new Map<string, NoPhoto>();
    const worker = async () => {
      for (let name = left.shift(); name; name = left.shift()) {
        const file = path.join(project.runsDir, dir, 'steps', name);
        const data = fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() ? await fs.promises.readFile(file).catch(() => null) : null;
        if (!allowed().photos) no.set(name, 'off');
        else if (!data) no.set(name, 'gone');
        else await store.put(`${base}/evidence/${body.id}/${name}`, data, name.endsWith('.png') ? 'image/png' : 'image/jpeg');
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    for (const x of items) {
      const why = x.photo && no.get(x.photo);
      if (!why) continue;
      delete x.photo;
      x.noPhoto = why;
    }
    allowed();
    await store.put(`${base}/records/${body.id}.json`, json(body), 'application/json');
  }
  allowed();
  await store.put(`${base}/run.json`, json(run), 'application/json');
}

/** 終わった実行を、送る分として控える。つないでいなければ何もしない */
export function queueResults(project: Project, runs: RecordStore, run: string): boolean {
  const s = resultsStatus(project);
  const full = s.state === 'ready' ? runs.getRun(run) : null;
  if (!full || !s.place) return false;
  const payload = payloadOf(project, full, project.readProjectConfig().results!.id, s.photos);
  runs.queueSend({ run, project: projectKeyOf(project.root), place: s.place, payload: JSON.stringify(payload) });
  return true;
}

/** まだ送れていない数と、最後に送れなかった理由（いまの保存先の分だけ） */
export function unsentResults(project: Project, runs: RecordStore): { count: number; error?: string } {
  const place = project.readProjectConfig().results?.place;
  const all = place ? runs.unsent(projectKeyOf(project.root), place) : [];
  const error = all.filter((u) => u.error).at(-1)?.error;
  return { count: all.length, ...(error ? { error } : {}) };
}

/** 控えた分を古い順に送る。送れなくても throw しない（控えに理由を残す） */
export async function sendResults(project: Project, runs: RecordStore, o: ResultStoreOptions & { echo?: EchoAccess } = {}): Promise<{ sent: number; error?: string }> {
  let sent = 0;
  let error: string | undefined;
  const place = resultsStatus(project).state === 'ready' ? project.readProjectConfig().results!.place : undefined;
  const waiting = place ? runs.unsent(projectKeyOf(project.root), place) : [];
  if (waiting.length === 0) return { sent };
  const store = openResultsNow(project, o);
  for (const u of waiting) {
    // アプリと CLI が同時に同じ実行を送らない
    if (!runs.claimSend(u.run)) continue;
    try {
      const payload = runs.sendPayload(u.run);
      if (payload) await sendRun(project, JSON.parse(payload) as Payload, store(), place!);
      runs.endSend(u.run, { sent: true });
      sent += 1;
    } catch (e) {
      if (e instanceof Stopped) {
        runs.endSend(u.run, {});
        break;
      }
      error = e instanceof Error ? e.message : String(e);
      runs.endSend(u.run, { error });
      // 置き場そのものの問題なら、残りも送れない
      if (!(e instanceof ResultStoreError) || e.problem !== 'failed') break;
    }
  }
  return { sent, ...(error ? { error } : {}) };
}

/** 最初に要るときに 1 度だけ開く（GCS の短い鍵を使い回す） */
function openResultsNow(project: Project, o: Parameters<typeof openResults>[1]): () => ResultStore {
  let held: ResultStore | undefined;
  return () => {
    held ??= openResults(project, o)?.store;
    if (!held) throw new Stopped();
    return held;
  };
}
