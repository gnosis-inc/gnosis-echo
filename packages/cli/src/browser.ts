import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { createLineSplitter, encodeLine, requireBaseUrl, type ExploreReply, type ExploreView, type Project, type RunnerEvent } from '@gnosis-echo/core';
import { resolveRunnerEntry } from './run';
import { t } from './i18n';

/**
 * `look` と `login` の中身。アプリの会話の AI が道具で使う「画面を読む」「ログインを頼む」と同じことを、
 * CLI を使うエージェント（と人）にも用意する。どちらもランナーを起動して使う（look は --explore、login は --login --window）。
 */

function startRunner(args: string[], stdin: 'pipe' | 'ignore' = 'pipe'): ChildProcess {
  return spawn(process.execPath, [resolveRunnerEntry(), ...args], {
    env: { ...process.env },
    stdio: [stdin, 'pipe', 'pipe'],
    windowsHide: true,
  });
}

/** そのアカウントのログイン状態で対象を開き、path（省略なら開始画面）を読む。notes = 開くまでの知らせ（ログインし直した等） */
export async function lookScreen(project: Project, opts: { storage?: string; path?: string }): Promise<ExploreView & { notes: string[] }> {
  requireBaseUrl(project.readConfig());
  const args = ['--workspace', project.root, '--explore'];
  // --relogin: 切れていたら保存したログイン（自動が入）でログインし直してから読む
  if (opts.storage && fs.existsSync(opts.storage)) args.push('--storage', opts.storage, '--relogin');
  const child = startRunner(args);
  const logs: string[] = [];
  const notes: string[] = [];
  let opened = false;
  const replies = new Map<string, (r: ExploreReply) => void>();
  let ready: (() => void) | null = null;
  child.stdout?.on(
    'data',
    createLineSplitter((line) => {
      let event: RunnerEvent;
      try {
        event = JSON.parse(line) as RunnerEvent;
      } catch {
        logs.push(line);
        return;
      }
      if (event.type === 'snapshot') {
        opened = true;
        ready?.();
      } else if (event.type === 'explore:reply') replies.get(event.id)?.(event.reply);
      else if (event.type === 'log') {
        logs.push(event.message);
        if (!opened) notes.push(event.message);
      }
    }),
  );
  child.stderr?.on('data', (c: Buffer) => logs.push(c.toString().trimEnd()));
  const gone = new Promise<never>((_, reject) => {
    child.on('error', (e) => reject(new Error(t('ランナーを起動できません: {error}', { error: e.message }))));
    child.on('close', () => reject(new Error(t('ブラウザが終了しました: {logs}', { logs: logs.slice(-3).join(' / ') }))));
  });
  gone.catch(() => undefined);
  const within = <T>(p: Promise<T>, ms: number, what: string): Promise<T> =>
    Promise.race([
      p,
      gone,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(t('{what}が時間内に終わりませんでした', { what }))), ms).unref()),
    ]);
  let seq = 0;
  const ask = async (op: Record<string, unknown>, ms: number): Promise<Extract<ExploreReply, { ok: true }>> => {
    const id = `o${++seq}`;
    const r = await within(
      new Promise<ExploreReply>((resolve) => {
        replies.set(id, resolve);
        child.stdin?.write(encodeLine({ type: 'explore:op', id, op }));
      }),
      ms,
      t('画面の読み取り'),
    );
    if (!r.ok) throw new Error(r.error);
    return r;
  };
  try {
    await within(new Promise<void>((resolve) => (ready = resolve)), 120_000, t('対象ページの読み込み'));
    if (opts.path) {
      const r = await ask({ op: 'act', steps: [{ action: 'goto', path: opts.path, describe: t('{path} を開く', { path: opts.path }) }] }, 90_000);
      if (r.act && !r.act.ok) throw new Error(r.act.error ?? t('{path} を開けませんでした', { path: opts.path }));
    }
    const r = await ask({ op: 'look', shot: false }, 60_000);
    if (!r.view) throw new Error(t('画面を読めませんでした'));
    return { ...r.view, notes };
  } finally {
    child.stdin?.write(encodeLine({ type: 'explore:end' }));
    child.stdin?.end();
    setTimeout(() => child.kill(), 10_000).unref();
  }
}

/**
 * ブラウザのウィンドウを開いて人にログインしてもらい、ログイン状態を storage に保存する。
 * askDone が解けるたびに保存を試み、保存した状態で開き直してまだログイン画面なら、もう一度待つ。
 * askDone が null を返したら（入力が閉じた等）やめる。
 */
export async function loginWithWindow(
  project: Project,
  opts: {
    storage: string;
    /** 人が「ログインできた」と言うまで待つ。'cancel' ならやめる */
    askDone: (retry: boolean) => Promise<'save' | 'cancel'>;
    onLog?: (message: string) => void;
  },
): Promise<{ saved: boolean }> {
  requireBaseUrl(project.readConfig());
  const child = startRunner(['--workspace', project.root, '--login', '--window', '--storage', opts.storage]);
  let saved = false;
  let readyResolve: (() => void) | null = null;
  const ready = new Promise<void>((r) => (readyResolve = r));
  let verdict: ((ok: boolean) => void) | null = null;
  child.stdout?.on(
    'data',
    createLineSplitter((line) => {
      let event: RunnerEvent;
      try {
        event = JSON.parse(line) as RunnerEvent;
      } catch {
        return;
      }
      if (event.type === 'login:ready') readyResolve?.();
      else if (event.type === 'login:saved') {
        saved = true;
        verdict?.(true);
      } else if (event.type === 'login:unconfirmed') verdict?.(false);
      else if (event.type === 'log') opts.onLog?.(event.message);
    }),
  );
  const closed = new Promise<void>((resolve) => {
    child.on('close', () => {
      verdict?.(false);
      resolve();
    });
    child.on('error', () => resolve());
  });
  await Promise.race([ready, closed]);
  let retry = false;
  while (!saved && child.exitCode === null) {
    const answer = await Promise.race([opts.askDone(retry), closed.then(() => 'cancel' as const)]);
    if (answer === 'cancel' || child.exitCode !== null) break;
    const ok = await new Promise<boolean>((resolve) => {
      verdict = resolve;
      child.stdin?.write(encodeLine({ type: 'login:save' }));
    });
    verdict = null;
    retry = !ok;
  }
  if (child.exitCode === null) {
    if (!saved) child.stdin?.write(encodeLine({ type: 'login:cancel' }));
    setTimeout(() => child.kill(), 5_000).unref();
  }
  await closed;
  return { saved };
}
