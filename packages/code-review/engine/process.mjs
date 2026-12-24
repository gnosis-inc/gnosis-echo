import { spawn } from 'node:child_process';
import { failure } from './provider.mjs';

// Bounded output; kill the CLI and its children on timeout. Never include stdout/stderr in errors.
export function run(cmd, args, { cwd, input, signal, onLine = () => {} }) {
  return new Promise((resolve, reject) => {
    const grouped = process.platform !== 'win32';
    const child = spawn(cmd, args, { cwd, detached: grouped, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', pending = '', bytes = 0, stopped = false, killer;
    const kill = (sig) => { try { if (grouped) process.kill(-child.pid, sig); else child.kill(sig); } catch {} };
    const stop = () => { stopped = true; kill('SIGTERM'); killer ??= setTimeout(() => kill('SIGKILL'), 1000); killer.unref(); };
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (data) => {
      bytes += Buffer.byteLength(data);
      if (bytes > 4 * 1024 * 1024) { stop(); return; }
      out += data;
      pending += data;
      const lines = pending.split('\n');
      pending = lines.pop();
      try { for (const line of lines) onLine(line); } catch { stop(); }
    });
    child.stderr.on('data', (data) => { bytes += data.length; if (bytes > 4 * 1024 * 1024) stop(); });
    child.stdin.on('error', () => {});
    child.on('error', () => reject(failure('cli-unavailable')));
    child.on('close', (code) => {
      signal.removeEventListener('abort', stop);
      // Keep the kill timer when aborted: grandchildren can outlive the parent.
      if (!stopped) clearTimeout(killer);
      try { if (pending) onLine(pending); } catch { stopped = true; }
      if (signal.aborted) reject(failure('timeout'));
      else if (stopped) reject(failure('output-limit'));
      else if (code !== 0) reject(failure('cli-error', true));
      else resolve(out);
    });
    child.stdin.end(input);
  });
}
