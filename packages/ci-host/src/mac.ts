/**
 * macOS から、本数を決めるのに要る PC の状態を読む（電源・電池・最後の入力からの秒数・CI に届くか）。
 * どれも OS に付いているコマンド（pmset・ioreg・curl）で読み、読めないときは「拾わない」側に倒す。
 */
import { execFile } from 'node:child_process';

export type Run = (cmd: string, args: string[], timeoutMs?: number) => Promise<string>;

export const run: Run = (cmd, args, timeoutMs = 10_000) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, encoding: 'utf8' }, (_err, stdout) => resolve(stdout ?? ''));
  });

/** 終了コードも要るとき（launchctl が受け付けたか）。コマンドが無い・時間切れは code を 0 以外にする */
export type RunCode = (cmd: string, args: string[], timeoutMs?: number) => Promise<{ code: number; out: string }>;

export const runCode: RunCode = (cmd, args, timeoutMs = 10_000) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, encoding: 'utf8' }, (err, stdout) => {
      const c = (err as (Error & { code?: unknown }) | null)?.code;
      resolve({ code: !err ? 0 : typeof c === 'number' && c !== 0 ? c : 1, out: stdout ?? '' });
    });
  });

/** `pmset -g batt` の出力から電源と電池の残り。デスクトップ機は電池の行が無く "AC Power" だけが出る */
export function parsePower(out: string): { onAc: boolean; battery: number | null } {
  const m = out.match(/(\d+)%/);
  return { onAc: out.includes("'AC Power'"), battery: m ? Number(m[1]) : null };
}

/** `ioreg -c IOHIDSystem` の出力から、最後の入力からの秒数。読めないときは 0（= 人が使っている、少なく拾う） */
export function parseIdleSeconds(out: string): number {
  const m = out.match(/"HIDIdleTime"\s*=\s*(\d+)/);
  return m ? Number(m[1]) / 1e9 : 0;
}

/**
 * `pmset -g` の出力から、スリープそのものを止める設定（`sudo pmset -a disablesleep 1`）が入っているか。
 * 入っていれば蓋を閉じても眠らないので、ジョブはそのまま続き、手放しは起きない
 */
export function parseSleepDisabled(out: string): boolean {
  return /^\s*SleepDisabled\s+1\s*$/m.test(out);
}

/**
 * 使い手の CI に届くか。URL ごとに curl で HTTP の答えを見る（proxy は curl が環境変数から読む）。
 * 届いた印は 200 と 401（認証の要る API に未認証で届いた）。それ以外（WAF の 403・つながらない）は届かない。
 */
export async function reachable(urls: string[], exec: Run = run, timeoutSeconds = 5): Promise<boolean> {
  for (const url of urls) {
    const code = (await exec('curl', ['-s', '-o', '/dev/null', '-w', '%{http_code}', '-m', String(timeoutSeconds), url],
      (timeoutSeconds + 2) * 1000)).trim();
    if (code !== '200' && code !== '401') return false;
  }
  return true;
}

export async function readMacState(reachUrls: string[], exec: Run = run) {
  const [power, sleepDisabled, idle, ok] = await Promise.all([
    exec('pmset', ['-g', 'batt']).then(parsePower),
    exec('pmset', ['-g']).then(parseSleepDisabled),
    exec('ioreg', ['-c', 'IOHIDSystem', '-d', '4']).then(parseIdleSeconds),
    reachable(reachUrls, exec),
  ]);
  return { ...power, sleepDisabled, idleSeconds: idle, reachable: ok };
}

/** 走っているジョブの間、放置のスリープを止める（蓋を閉じたときのスリープは止められない。それは handoff で受ける） */
export function keepAwake(seconds: number): void {
  execFile('caffeinate', ['-i', '-t', String(seconds)]).unref();
}
