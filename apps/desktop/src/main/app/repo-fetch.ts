import { fetch as request, ProxyAgent } from 'undici';
import type { RepoFetch } from '@gnosis-echo/core';

/**
 * 「リポジトリから取り込む」の一覧を読む fetch。ふだんは Electron の net.fetch（OS のプロキシ設定に乗る）、
 * glab にそのホスト向けのプロキシが設定されていれば、そのプロキシ経由で送る（PR/MR 確認の GitLab と同じ）
 */
export function repoFetch(netFetch: (url: string, init: { headers?: Record<string, string>; redirect?: 'error' }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>): RepoFetch {
  return async (url, init = {}) => {
    const { proxy, ...rest } = init;
    if (!proxy) return netFetch(url, rest);
    const dispatcher = new ProxyAgent(proxy);
    try {
      const res = await request(url, { ...rest, dispatcher, signal: AbortSignal.timeout(30_000) });
      const body = await res.text();
      return { ok: res.ok, status: res.status, json: async () => JSON.parse(body) as unknown };
    } finally {
      await dispatcher.close();
    }
  };
}
