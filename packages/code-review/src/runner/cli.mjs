// gnosis-echo code-review runner start|stop|status（docs/code-review/runner.md）
// start は前に出したまま動き続ける（launchd に登録するのは持ち主）。stop は動いている受け手に止まるよう頼む。
import path from 'node:path';
import { hostId, loadSettings, readStatus, runnerDir, writeStatus } from './settings.mjs';
import { serverClient, startRunner } from './runner.mjs';

/** 札の MR の URL（受け手の手元の clone で、その forge の口を使って回す） */
export function refOf(job) {
  return job.forge === 'gitlab' ? `https://${job.host}/${job.project}/-/merge_requests/${job.number}` : `https://${job.host}/${job.project}/pull/${job.number}`;
}

/**
 * 中継所への資格情報。持ち主の echo のログインから取り出す方法は決めている途中なので、今は環境変数だけ
 * （セルフホストの中継所と検証用。設定ファイルには書かない）
 */
export function tokenSource(env = process.env) {
  return async () => {
    const t = env.GNOSIS_ECHO_SERVER_TOKEN?.trim();
    if (!t) throw new Error('中継所の資格情報がありません（GNOSIS_ECHO_SERVER_TOKEN）');
    return t;
  };
}

export async function runnerCli(argv, { dir = runnerDir(), env = process.env, review } = {}) {
  const sub = argv[0];
  if (sub === 'status') {
    const s = readStatus(dir);
    const alive = s?.pid && (() => { try { process.kill(s.pid, 0); return true; } catch { return false; } })();
    if (!s || !alive) {
      console.log('受け手は動いていません');
      return;
    }
    console.log(`受け手 ${s.runnerId ?? '(登録中)'} が動いています（pid ${s.pid}、最後の心拍 ${s.lastBeat ?? 'まだ'}）`);
    for (const j of s.running ?? []) console.log(`  回している札: ${j}`);
    return;
  }
  if (sub === 'stop') {
    const s = readStatus(dir);
    if (!s?.pid) return console.log('受け手は動いていません');
    try {
      process.kill(s.pid, 'SIGTERM');
      console.log(`受け手（pid ${s.pid}）に止まるよう頼みました。回している札は中継所へ返します`);
    } catch {
      console.log('受け手は動いていません');
    }
    return;
  }
  if (sub !== 'start') {
    console.error('使い方: gnosis-echo code-review runner start|stop|status');
    process.exitCode = 2;
    return;
  }
  const settings = loadSettings(dir);
  const call = serverClient({ base: settings.server, workspace: settings.workspace, token: tokenSource(env) });
  const { codeReview } = await import('../entry.mjs');
  const runReview = review ?? (async (job, { renew }) => {
    const repo = settings.repos.find((r) => r.forge === job.forge && r.host === job.host && r.project === job.project);
    if (!repo) throw new Error('受けていない repo の札');
    // コメント・マージの直前に貸し出しを延ばす（取り消されていれば投げて、書かせない）。版は forge で取り直して確かめる
    // マージまでするかは受け手の持ち主が決める（既定はコメント・ラベル・status まで。札にはマージの指示を載せない）
    return codeReview([refOf(job), ...(settings.merge ? ['--merge'] : [])], { root: repo.path, beforeWrite: renew, expectHead: job.head, useAI: job.requiredAI });
  });
  const status = { pid: process.pid, startedAt: new Date().toISOString(), runnerId: null, lastBeat: null, running: [] };
  const log = (line) => {
    console.error(`${new Date().toISOString()} ${line}`);
    writeStatus(dir, { ...status, runnerId: runner?.id ?? null, running: runner?.running() ?? [] });
  };
  let runner = null;
  runner = startRunner({
    call: async (method, p, body) => {
      const r = await call(method, p, body);
      if (p.endsWith('/heartbeat')) status.lastBeat = new Date().toISOString();
      return r;
    },
    hostId: hostId(dir),
    settings,
    review: runReview,
    log,
  });
  writeStatus(dir, status);
  const stop = async () => {
    log('止めます');
    await runner.stop();
    writeStatus(dir, { ...status, pid: null, running: [] });
    process.exit(0);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

/** launchd の plist の見本（持ち主が ~/Library/LaunchAgents に置いて登録する） */
export function launchdPlist({ bin, logDir }) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.gnosis-echo.code-review-runner</string>
  <key>ProgramArguments</key>
  <array><string>${esc(bin)}</string><string>code-review</string><string>runner</string><string>start</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardErrorPath</key><string>${esc(path.join(logDir, 'runner.log'))}</string>
</dict>
</plist>
`;
}

