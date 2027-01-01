import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { createLineSplitter, encodeLine, requireBaseUrl, type ControlLink, type ExploreReply, type ExploreView, type Project, type RunnerEvent } from '@gnosis-echo/core';
import { resolveRunnerEntry } from './run';
import { t } from './i18n';

/**
 * `look` と `login` の中身。アプリの会話の AI が道具で使う「画面を読む」「ログインを頼む」と同じことを、
 * CLI を使うエージェント（と人）にも用意する。look はランナーを起動し（--explore、窓は出ない）、login は動いている echo のアプリのタブで人を待つ。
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

/** ログインの終わり方。cancelled = 人がやめた、gone = タブが閉じた・アプリとのつながりが切れた、timeout = 時間切れ */
export type LoginEnd = 'saved' | 'cancelled' | 'gone' | 'timeout';

/**
 * アプリのタブでのログインを待つ（core の login-link）。タブを見てログインできたかを決めるのも、保存するのもアプリ。
 * ask があれば（端末）、人が Enter を押すたびに保存を頼む。解けた値が cancel ならやめる
 */
export function waitForAppLogin(link: ControlLink, opts: { limitMs: number; ask?: (retry: boolean) => Promise<'save' | 'cancel'> }): Promise<LoginEnd> {
  return new Promise((resolve, reject) => {
    let ended = false;
    const end = (r: LoginEnd | Error) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      link.close();
      if (r instanceof Error) reject(r);
      else resolve(r);
    };
    const giveUp = (r: LoginEnd) => {
      link.send({ type: 'login:cancel' });
      end(r);
    };
    const timer = setTimeout(() => giveUp('timeout'), opts.limitMs);
    const ask = async (retry: boolean) => {
      const a = await opts.ask?.(retry);
      if (ended || !a) return;
      if (a === 'cancel') giveUp('cancelled');
      else link.send({ type: 'login:save' });
    };
    link.onMessage((m) => {
      if (m.type === 'login:saved') end('saved');
      else if (m.type === 'login:cancelled') end('cancelled');
      else if (m.type === 'login:gone') end('gone');
      else if (m.type === 'login:failed') end(new Error(String(m.error ?? '')));
      else if (m.type === 'login:unconfirmed') void ask(true);
    });
    link.onClose(() => end('gone'));
    void ask(false);
  });
}
