import crypto from 'node:crypto';
import { z } from 'zod';
import { sessionKeys } from './branches';
import { t } from './i18n';
import { ResultPlace, ResultStoreError, openResultStore, sameResultPlace, type ResultCredential, type ResultStore, type ResultStoreOptions } from './result-store';
import { deleteInternalSecret, resolveInternalSecret, setInternalSecret } from './secrets';
import type { Project } from './workspace';

/**
 * テスト先の結果の保存先（project.yaml の results）と、この PC の鍵。アプリの設定と CLI（results）が同じものを使う。
 *
 * - 場所は git でチームに配る。鍵は OS の鍵で守る置き場（secrets.ts）に、つないだときの場所と組で置く
 * - 人がつなぐまで送らない。場所が書き換わったら、もう一度つなぐまで止まる（他人が書いた場所へ結果と鍵を送らない）
 */

const KeyOnPc = z.object({
  for: ResultPlace,
  /** この PC で人が写真も送ると決めたか。共有の設定（git・AI が書き換えうる）だけでは広げない */
  photos: z.boolean(),
  credential: z.discriminatedUnion('kind', [
    /** 公式はサインインを使う。ここに残すのは「ここへ送ると決めた」ことだけ */
    z.object({ kind: z.literal('echo') }),
    z.object({ kind: z.literal('gcs'), json: z.string().min(1) }),
    z.object({ kind: z.literal('s3'), accessKeyId: z.string().min(1), secretAccessKey: z.string().min(1), sessionToken: z.string().min(1).optional() }),
    z.object({ kind: z.literal('azure'), sas: z.string().min(1) }),
  ]),
});
type KeyOnPc = z.infer<typeof KeyOnPc>;
/** この PC に置く鍵。echo は鍵を持たない */
export type ResultKeyInput = KeyOnPc['credential'];
/** 公式につなぐときの、サーバーとサインイン（アプリが渡す。CLI だけでは持たない） */
export type EchoAccess = { server: string; token: () => Promise<string | null> };

/** 渡された鍵の文（CLI の標準入力）を読む。gcs は鍵の JSON・s3 は { accessKeyId, secretAccessKey } の JSON・azure は SAS */
export function resultKeyFrom(kind: ResultPlace['kind'], raw: string): ResultKeyInput {
  let value: unknown = { kind };
  if (kind === 'gcs') value = { kind, json: raw };
  else if (kind === 'azure') value = { kind, sas: raw };
  else if (kind === 's3') {
    try {
      value = { ...(JSON.parse(raw) as object), kind };
    } catch {
      // 下の形の確かめで断る（鍵の文は理由に入れない）
    }
  }
  return parseResultKey(value);
}

/** 画面・CLI から来た鍵の形を確かめる。理由に鍵の中身を入れない */
export function parseResultKey(raw: unknown): ResultKeyInput {
  const r = KeyOnPc.shape.credential.safeParse(raw);
  if (!r.success) throw new Error(t('結果の保存先の鍵の書き方が違います'));
  return r.data;
}

/** none: 保存先なし・waiting: 場所はあるがこの PC でつないでいない・moved: つないだ後に場所が変わった・ready: 送れる */
export type ResultsState = 'none' | 'waiting' | 'moved' | 'ready';
export type ResultsStatus = { state: ResultsState; place?: ResultPlace; photos: boolean };

const secretName = (project: Project) => `GNOSIS_ECHO_RESULTS_${sessionKeys(project.root).key}`;

function keyOf(project: Project): KeyOnPc | null {
  // 環境変数の同じ名前は見ない（鍵は人がこの PC でつないだものだけ）
  const held = resolveInternalSecret(secretName(project));
  if (held?.source !== 'keyring') return null;
  try {
    return KeyOnPc.parse(JSON.parse(held.value));
  } catch {
    return null;
  }
}

export function resultsStatus(project: Project): ResultsStatus {
  const results = project.readProjectConfig().results;
  if (!results) return { state: 'none', photos: true };
  const key = keyOf(project);
  const state = !key ? 'waiting' : sameResultPlace(key.for, results.place) ? 'ready' : 'moved';
  // つないだ後は、共有の設定とこの PC の許しの両方があるときだけ写真も送る
  return { state, place: results.place, photos: results.photos !== false && (state !== 'ready' || key!.photos) };
}

export function parseResultPlace(raw: unknown): ResultPlace {
  const r = ResultPlace.safeParse(raw);
  if (!r.success) throw new Error(t('結果の保存先の書き方が違います（{fields}）', { fields: [...new Set(r.error.issues.map((i) => i.path.join('.') || 'kind'))].join(', ') }));
  return r.data;
}

/** 場所を project.yaml に書く。テスト先の id と写真の設定は、場所を変えても同じものを使い続ける */
export function setResultPlace(project: Project, raw: unknown, o: { photos?: boolean } = {}): ResultPlace {
  const place = parseResultPlace(raw);
  const config = project.readProjectConfig();
  const had = config.results;
  const photos = o.photos ?? had?.photos !== false;
  if (had && sameResultPlace(had.place, place) && (had.photos !== false) === photos) return place;
  project.writeConfig({ ...config, results: { id: had?.id ?? crypto.randomBytes(8).toString('hex'), place, ...(photos ? {} : { photos: false }) } });
  return place;
}

/** 写真も送るかだけを変える。byPerson は人が画面で決めたとき（この PC の許しも変える） */
export function setResultPhotos(project: Project, photos: boolean, o: { byPerson?: boolean } = {}): void {
  const place = project.readProjectConfig().results?.place;
  if (!place) throw new Error(t('結果の保存先が決まっていません（gnosis-echo results set）'));
  setResultPlace(project, place, { photos });
  const key = o.byPerson ? keyOf(project) : null;
  if (key) setInternalSecret(secretName(project), JSON.stringify({ ...key, photos }));
}

/** 保存先をやめる。この PC の鍵も消す。送った結果は保存先に残る */
export function clearResultPlace(project: Project): void {
  disconnectResults(project);
  project.writeConfig({ ...project.readProjectConfig(), results: undefined });
}

/** この PC の鍵だけを消す */
export function disconnectResults(project: Project): void {
  deleteInternalSecret(secretName(project));
}

const withEcho = (key: ResultKeyInput, echo?: EchoAccess): ResultCredential => {
  if (key.kind !== 'echo') return key;
  if (!echo) throw new ResultStoreError('auth', t('echo の公式の保存先は、サインインした echo のアプリでつないでください'));
  return { kind: 'echo', ...echo };
};

/** 小さいものを 1 つ置いて、読めて、一覧に出るか。消す権限は求めないので、置いたもの（echo-check/）は残る */
export async function checkResultStore(store: ResultStore): Promise<void> {
  const name = `echo-check/${crypto.randomUUID()}`;
  const body = Buffer.from('gnosis-echo');
  await store.put(name, body, 'text/plain');
  if (!(await store.get(name))?.equals(body) || !(await store.list(name)).items.some((i) => i.name === name))
    throw new ResultStoreError('failed', t('結果の保存先に置いたものを読み戻せませんでした'));
}

/**
 * この PC をつなぐ。place は人が見て「ここに送る」と決めた場所。置いて読めると確かめてから、場所（project.yaml）と鍵を書く
 * （つながらない場所・鍵は残さない）
 */
export async function connectResults(project: Project, place: ResultPlace, key: ResultKeyInput, o: ResultStoreOptions & { echo?: EchoAccess; photos?: boolean } = {}): Promise<void> {
  await checkResultStore(openResultStore(place, { for: place, ...withEcho(key, o.echo) }, o));
  setResultPlace(project, place, o);
  const photos = project.readProjectConfig().results?.photos !== false;
  setInternalSecret(secretName(project), JSON.stringify(KeyOnPc.parse({ for: place, photos, credential: key })));
}

/** 送る・読むときに開く。つないでいない・場所が変わったときは null */
export function openResults(project: Project, o: ResultStoreOptions & { echo?: EchoAccess } = {}): { store: ResultStore; id: string; photos: boolean } | null {
  const results = project.readProjectConfig().results;
  const key = results && keyOf(project);
  if (!results || !key || !sameResultPlace(key.for, results.place)) return null;
  return { store: openResultStore(results.place, { for: key.for, ...withEcho(key.credential, o.echo) }, o), id: results.id, photos: results.photos !== false && key.photos };
}

/** 場所を 1 行で見せる（鍵は入らない） */
export function resultPlaceText(p: ResultPlace): string {
  const folder = p.kind !== 'echo' && p.folder ? `/${p.folder}` : '';
  if (p.kind === 'echo') return `echo · ${p.workspace}`;
  if (p.kind === 'gcs') return `gs://${p.bucket}${folder}`;
  if (p.kind === 's3') return `s3://${p.bucket}${folder} (${[p.region, p.endpoint].filter(Boolean).join(' · ')})`;
  return `${p.container}${folder}`;
}
