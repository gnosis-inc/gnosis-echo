import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Only synchronous credential-state operations run under this lock, never network I/O. */
export function withMailOAuthLock<T>(key: string, action: () => T, directory = path.join(os.homedir(), '.gnosis-echo', 'mail-oauth-locks')): T {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, crypto.createHash('sha256').update(key).digest('hex') + '.lock');
  const mine = JSON.stringify({ pid: process.pid, nonce: crypto.randomUUID() });
  const deadline = Date.now() + 10_000;
  for (;;) {
    let fd: number | undefined;
    try {
      fd = fs.openSync(file, 'wx', 0o600);
      fs.writeFileSync(fd, mine);
      fs.closeSync(fd);
      break;
    } catch (e) {
      if (fd !== undefined) { fs.closeSync(fd); fs.rmSync(file, { force: true }); throw e; }
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    // Never steal a lock by age: a paused process may still own it. Crash recovery is explicit.
    if (Date.now() >= deadline) throw new Error(`Mail connection state is busy; if its process has crashed, remove the stale lock: ${file}`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
  try { return action(); }
  finally { if (fs.readFileSync(file, 'utf8') === mine) fs.rmSync(file); }
}
