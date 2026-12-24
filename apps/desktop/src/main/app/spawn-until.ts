import { spawn } from 'node:child_process';
import type { EchoCliResult } from '../chat/echo-cli.ts';

/** 溜める出力の上限（AI に返すのはこの一部） */
const MAX_KEEP = 1_000_000;

/** 子のプロセスを終わるまで走らせる。stopped が真になるか limitMs を過ぎたら止める。electron に依存しない（node:test で確かめる） */
export function spawnUntil(
  command: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; stdin?: string; stopped?: () => boolean; limitMs: number },
): Promise<EchoCliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: opts.cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    let ended: EchoCliResult['ended'];
    child.stdout.setEncoding('utf8').on('data', (c: string) => { if (stdout.length < MAX_KEEP) stdout += c; });
    child.stderr.setEncoding('utf8').on('data', (c: string) => { if (stderr.length < MAX_KEEP) stderr += c; });
    const started = Date.now();
    const watch = setInterval(() => {
      if (opts.stopped?.()) ended = 'stopped';
      else if (Date.now() - started > opts.limitMs) ended = 'timeout';
      if (!ended) return;
      clearInterval(watch);
      child.kill();
    }, 300);
    child.once('error', (e) => {
      clearInterval(watch);
      reject(e);
    });
    child.once('close', (code) => {
      clearInterval(watch);
      resolve({ code, stdout, stderr, ...(ended ? { ended } : {}) });
    });
    // 読まずに終わる相手への書き込みは失敗してよい
    child.stdin.on('error', () => undefined);
    child.stdin.end(opts.stdin ?? '');
  });
}
