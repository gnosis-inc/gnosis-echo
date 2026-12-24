import { t } from './i18n';
import { ciBoxName, openCiBox, type CiBox, type EchoKey } from './echo-key';

/**
 * echo の鍵で、CI の鍵の箱（vault/ci/<box>/box.json）をサーバーから取って開く。CI などアプリの無いところが使う（読むだけ）。
 * 箱は箱だけの鍵で暗号化してあり（改ざんすると開けない）、サーバーは中を読めない・作れない。
 */
export type EchoBoxFetch = (url: string, init: { headers: Record<string, string> }) => Promise<{ status: number; ok: boolean; arrayBuffer(): Promise<ArrayBuffer> }>;

export class EchoBoxError extends Error {}

export async function openEchoBox(k: EchoKey, fetchFn: EchoBoxFetch = fetch as unknown as EchoBoxFetch): Promise<CiBox> {
  const url = `${k.server.replace(/\/+$/, '')}/v1/blobs/${ciBoxName(k.box).split('/').map(encodeURIComponent).join('/')}`;
  let res;
  try {
    res = await fetchFn(url, { headers: { authorization: `Bearer ${k.token}` } });
  } catch {
    throw new EchoBoxError(t('echo のサーバーに接続できませんでした'));
  }
  if (res.status === 401) throw new EchoBoxError(t('echo の鍵が受け付けられませんでした（外されたか、作り直された鍵です）。アプリの 設定 → アカウント で CI の鍵を作り直してください'));
  if (res.status === 404) throw new EchoBoxError(t('CI の鍵の箱がまだありません。鍵を作ったアプリで一度同期してください'));
  if (!res.ok) throw new EchoBoxError(t('echo のサーバーが失敗しました（{status}）', { status: res.status }));
  const opened = openCiBox(Buffer.from(k.key, 'base64url'), k.user, k.box, Buffer.from(await res.arrayBuffer()));
  if (!opened) throw new EchoBoxError(t('CI の鍵の箱を開けませんでした（鍵が違うか、中身が壊れています）'));
  return opened.content;
}
