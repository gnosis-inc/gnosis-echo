/**
 * アプリの中から接続（project.yaml の net）の中継口を使う（#1141）。中継口は core の net-relay（echo-net を PC で 1 本、
 * CLI とも使い回す）。ここはアプリの分だけ:
 * - echo-net の場所（配布物は Resources/net。ソースからなら core が packages/net/bin を探す）
 * - タブのセッションの中継口の合言葉を、Chromium のプロキシの認証（app の login）で返す。返すのは開いた中継口の
 *   127.0.0.1:<port> に聞かれたときだけ（ほかのプロキシ・サイトの Basic 認証には返さない）
 */
import path from 'node:path';
import { app } from 'electron';
import { netProxyEnv, openNetRelay, resolveNetBin, type NetRelay, type Project } from '@gnosis-echo/core';
import { proxyCredentials } from './net-proxy-auth.ts';

const byPort = new Map<number, NetRelay>();

/** 接続 name の中継口（開いていなければ echo-net を起動して、相手と握手できるまで待つ）。使えなければ NetError */
export async function netRelay(name: string): Promise<NetRelay> {
  const bin = resolveNetBin(app.isPackaged ? [path.join(process.resourcesPath, 'net')] : []);
  const relay = await openNetRelay(app.getPath('userData'), name, { bin });
  byPort.set(relay.port, relay);
  return relay;
}

/**
 * テスト先のランナー（探検・遷移図・移し替え）に渡す環境変数。テスト先が接続（project.yaml の net）を使うなら、その中継口
 * （GNOSIS_ECHO_NET_PROXY）。使わなければ空。開けなければ NetError（ランナーを起動せずに理由を言って止まる）
 */
export async function netEnvFor(project: Project): Promise<Record<string, string>> {
  const name = project.readConfig().net;
  return name ? netProxyEnv(await netRelay(name)) : {};
}

/** タブ（どのセッションでも）の中継口の認証に、その合言葉を返す。起動時に 1 回 */
export function installNetProxyLogin(): void {
  app.on('login', (event, _wc, _details, authInfo, callback) => {
    const relay = proxyCredentials(authInfo, byPort);
    if (!relay) return;
    event.preventDefault();
    callback(relay.username, relay.password);
  });
}
