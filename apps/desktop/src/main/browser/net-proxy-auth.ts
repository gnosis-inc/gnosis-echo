import type { NetRelay } from '@gnosis-echo/core';

/**
 * Chromium のプロキシの認証（app の login）に返す中継口（#1141）。返すのは開いた中継口の 127.0.0.1:<port> に
 * 聞かれたときだけ（サイトの Basic 認証・ほかのプロキシには返さない）。electron を読まないので単体で試せる
 */
export function proxyCredentials(authInfo: { isProxy: boolean; host: string; port: number }, relays: Map<number, NetRelay>): NetRelay | undefined {
  if (!authInfo.isProxy || authInfo.host !== '127.0.0.1') return undefined;
  return relays.get(authInfo.port);
}
