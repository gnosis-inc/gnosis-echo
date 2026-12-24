import { fetch as undiciFetch, ProxyAgent } from 'undici';
import { glabProxy, type FetchLike, type PrHost, type UploadFetchLike } from '@gnosis-echo/core';

/**
 * PR / Issue を作る通信の送り方。自前ホストの GitLab で glab にプロキシを設定していればそれを通す（PR / MR の確認と同じ。
 * 社内の GitLab は直接では 403 になり、glab のプロキシ経由でだけ届くことがある）。
 * undici の fetch は Node 組み込みの FormData をそのまま受けないことがあるので、multipart は先にバイト列にする
 */
export async function forgeNetFor(h: PrHost): Promise<{ fetchImpl: FetchLike; uploadFetch: UploadFetchLike } | null> {
  if (h.kind !== 'gitlab') return null;
  const configured = await glabProxy(h.host).catch(() => null);
  if (!configured) return null;
  const dispatcher = new ProxyAgent(configured);
  const send = async (url: string, init: { method?: string; headers: Record<string, string>; body?: string | FormData }) => {
    let body: string | Uint8Array | undefined;
    const headers = { ...init.headers };
    if (init.body instanceof FormData) {
      const packed = new Response(init.body);
      body = new Uint8Array(await packed.arrayBuffer());
      headers['Content-Type'] = packed.headers.get('content-type') ?? 'multipart/form-data';
    } else body = init.body;
    const res = await undiciFetch(url, { method: init.method, headers, body, dispatcher, signal: AbortSignal.timeout(60_000) });
    return { status: res.status, ok: res.ok, json: () => res.json() };
  };
  return { fetchImpl: send, uploadFetch: send };
}
