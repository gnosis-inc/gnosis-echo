/**
 * `gnosis-echo browser smoke`: 計画（YAML）の確認を、動いているアプリのブラウザで実行先（--base）ごとに流す。
 * テスト（tests/）ではなく、PR のマージ前にローカルとサーバーで同じ画面を見るための軽い確認（スモーク）。
 * ここは純粋な部分（計画の読み取り・goto の解決・期待の照合・結果の形）。アプリとのやり取りは bin.ts。
 */
import YAML from 'yaml';
import { t } from './i18n';

export type SmokeStep = Record<string, unknown> & { action: string; describe: string };
export type SmokeItem = { name: string; steps: SmokeStep[]; expect: string[] };
export type SmokePlan = { name: string; checks: SmokeItem[] };

/** フォルダ・ファイル名になる名前（計画名・確認の名前・ラベル）に使える文字 */
export const NAME_OK = /^[\p{L}\p{N}_.-]+$/u;
/** 1 回の act に渡せる手の数（アプリの page-steps と同じ上限） */
export const MAX_STEPS = 20;

/** 計画の YAML を読む。形が違えば理由を投げる（流す前に全部確かめる。途中で止まって人のタブを動かしたままにしない） */
export function parsePlan(raw: string, fallbackName: string): SmokePlan {
  let v: unknown;
  try {
    v = YAML.parse(raw);
  } catch (e) {
    throw new Error(t('計画を YAML として読めません: {error}', { error: e instanceof Error ? e.message : String(e) }));
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(t('計画は name と checks を持つ YAML'));
  const o = v as { name?: unknown; checks?: unknown };
  const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim() : fallbackName;
  if (!NAME_OK.test(name)) throw new Error(t('計画の name「{name}」はフォルダ名になるので、文字・数字・_ . - だけにする', { name }));
  if (!Array.isArray(o.checks) || o.checks.length === 0) throw new Error(t('計画に checks がありません（name・steps・expect を持つ配列）'));
  const seen = new Set<string>();
  const checks = o.checks.map((c, i) => {
    const item = (c && typeof c === 'object' ? c : {}) as { name?: unknown; steps?: unknown; expect?: unknown };
    const cname = typeof item.name === 'string' ? item.name.trim() : '';
    if (!cname || !NAME_OK.test(cname)) throw new Error(t('checks[{i}] の name は文字・数字・_ . - だけ（結果のファイル名になる）', { i }));
    if (seen.has(cname)) throw new Error(t('checks の name「{name}」が重なっています', { name: cname }));
    seen.add(cname);
    const steps = Array.isArray(item.steps) ? item.steps : [];
    if (steps.length === 0) throw new Error(t('checks「{name}」に steps がありません（act と同じ Step の JSON）', { name: cname }));
    if (steps.length > MAX_STEPS) throw new Error(t('checks「{name}」の手が {max} 個を超えています（1 つの確認は {max} 手まで。分ける）', { name: cname, max: MAX_STEPS }));
    for (const s of steps) {
      if (!s || typeof s !== 'object' || typeof (s as { action?: unknown }).action !== 'string') throw new Error(t('checks「{name}」の手に action がありません', { name: cname }));
      if (typeof (s as { describe?: unknown }).describe !== 'string') throw new Error(t('checks「{name}」の手に describe（何をするか）がありません', { name: cname }));
    }
    const expect = item.expect === undefined ? [] : Array.isArray(item.expect) ? item.expect : [item.expect];
    if (!expect.every((x) => typeof x === 'string' && x.trim())) throw new Error(t('checks「{name}」の expect は文字列の配列', { name: cname }));
    return { name: cname, steps: steps as SmokeStep[], expect: (expect as string[]).map((x) => x.trim()) };
  });
  return { name, checks };
}

/** goto の path を --base に対して解く（アプリは project.yaml の baseUrl に解くので、ここで絶対 URL にしておく） */
export function resolveSteps(steps: SmokeStep[], base: string): SmokeStep[] {
  return steps.map((s) => {
    if (s.action !== 'goto') return s;
    const raw = String(s.path ?? s.url ?? '').trim();
    if (!raw) return s;
    const { url: _url, ...rest } = s;
    return { ...rest, path: new URL(raw, base).toString() };
  });
}

/** 結果に残す手。入れた値（value・valueFrom）は写さない（パスワード等が証跡に残らないように） */
export function recordedSteps(steps: SmokeStep[]): SmokeStep[] {
  return steps.map(({ value: _v, valueFrom: _f, ...rest }) => rest as SmokeStep);
}

/** --base が URL として読めるか。読めなければ理由 */
export function checkBase(base: string | undefined): { base: string } | { error: string } {
  if (!base) return { error: t('--base <URL> で実行先（http://localhost:3000 など）を渡す') };
  try {
    const u = new URL(base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: t('--base は http か https の URL') };
    return { base: u.toString() };
  } catch {
    return { error: t('--base「{base}」は URL として読めません', { base }) };
  }
}

/** ラベルの既定は実行先のホスト（localhost:3000 → localhost-3000）。フォルダ名に使えない文字は - に */
export function labelOf(base: string): string {
  const u = new URL(base);
  return u.host.replace(/[^\p{L}\p{N}_.-]+/gu, '-');
}

/** いまの画面が実行先のホストか（ログイン基盤・別のサイトへ飛んだら、製品の失敗ではなく環境の問題） */
export function sameHost(pageUrl: string | null | undefined, base: string): boolean {
  if (!pageUrl) return false;
  try {
    return new URL(pageUrl).host === new URL(base).host;
  } catch {
    return false;
  }
}

/** 期待の照合。read の行（outline）に文字列が含まれるか。/…/ で囲めば正規表現 */
export function matchExpect(outline: string, expect: string[]): { found: string[]; missing: string[] } {
  const found: string[] = [];
  const missing: string[] = [];
  for (const e of expect) {
    const m = /^\/(.+)\/([a-z]*)$/s.exec(e);
    let hit: boolean;
    if (m) {
      try {
        hit = new RegExp(m[1], m[2]).test(outline);
      } catch {
        hit = outline.includes(e);
      }
    } else hit = outline.includes(e);
    (hit ? found : missing).push(e);
  }
  return { found, missing };
}

/**
 * 1 件の結果の種類。ok / stopped（人が止めた）/ unreachable（最初の goto から開けない）/ environment（実行先と違うホストの画面。
 * ログイン画面に飛ばされた等。手の失敗より先に見る）/ step-failed（手が通らない）/ expect-missing（期待の文が無い）
 */
export type SmokeKind = 'ok' | 'stopped' | 'environment' | 'unreachable' | 'step-failed' | 'expect-missing';

export type SmokeResult = {
  name: string;
  ok: boolean;
  kind: SmokeKind;
  steps: Array<{ n: number; describe: string; ok: boolean; reason?: string }>;
  found: string[];
  missing: string[];
  page: { url: string; title: string } | null;
  shot: string | null;
};

export function kindOf(x: { stopped: boolean; steps: SmokeResult['steps']; missing: string[]; pageUrl: string | null; base: string }): SmokeKind {
  if (x.stopped) return 'stopped';
  const bad = x.steps.find((s) => !s.ok);
  // 最初の goto から開けなければ環境に届いていない。開けた後に実行先と違うホストにいれば（ログイン画面へ飛ばされた等）、手の失敗より先に環境
  if (bad && bad.n === 1) return 'unreachable';
  if (!sameHost(x.pageUrl, x.base)) return 'environment';
  if (bad) return 'step-failed';
  if (x.missing.length) return 'expect-missing';
  return 'ok';
}

export type SmokeSummary = {
  plan: string;
  base: string;
  label: string;
  /** --version で申告された版。確かめてはいない（無ければ null = 不明） */
  claimedVersion: string | null;
  at: string;
  app: { pid: number; name: string };
  project: string | null;
  ok: boolean;
  checks: SmokeResult[];
  /** 人が止めたので流さなかった確認 */
  skipped: string[];
};

/** 1 件の結果の 1 行（✅ / ❌ と種類・理由） */
export function resultLine(r: SmokeResult): string {
  if (r.ok) return `✅ ${r.name}`;
  const bad = r.steps.find((s) => !s.ok);
  const why =
    r.kind === 'stopped'
      ? t('人が止めました')
      : r.kind === 'environment'
        ? t('実行先と違う画面にいます（{url}）。ログイン画面へ飛ばされていれば、そのタブで人が先にログインする', { url: r.page?.url ?? '' })
        : r.kind === 'unreachable' || r.kind === 'step-failed'
          ? t('手 {n}「{describe}」: {reason}', { n: bad?.n ?? 0, describe: bad?.describe ?? '', reason: bad?.reason ?? '' })
          : t('見当たらない: {list}', { list: r.missing.join(' / ') });
  return t('❌ {name}（{kind}）: {why}', { name: r.name, kind: r.kind, why });
}

/** 結果の置き場: <_local/smoke>/<計画名>/<ラベル>/<時刻>/（時刻に : を使わない。Windows でも作れる） */
export function resultDir(localDir: string, plan: string, label: string, at: Date): string {
  const stamp = at.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `${localDir}/${plan}/${label}/${stamp}`;
}
