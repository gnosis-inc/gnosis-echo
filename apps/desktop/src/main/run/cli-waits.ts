import crypto from 'node:crypto';
import { t } from '../i18n.ts';
import type { ControlLink } from '@gnosis-echo/core';

/**
 * CLI（gnosis-echo login・run の手での操作）が人を待っている間の帳簿。人の操作は echo のタブで受ける。
 * 画面はお知らせとして出すだけで、アプリの実行・会話のログイン待ち（waitForLogin）とは別に持つ（そちらを止めない）。
 * electron に依存しない
 */
export type CliWaitView = {
  id: string;
  kind: 'login' | 'user';
  text: string;
  /** 操作するタブ */
  tabId?: string;
};
export type CliWaitAnswer = 'done' | 'cancel';

export class CliWaits {
  private readonly entries = new Map<string, { view: CliWaitView; answer: (a: CliWaitAnswer) => void }>();
  onChange: (views: CliWaitView[]) => void = () => undefined;

  list(): CliWaitView[] {
    return [...this.entries.values()].map((e) => e.view);
  }

  /** 待ちを 1 件載せる。返り値の end で消す（何度呼んでもよい） */
  open(view: Omit<CliWaitView, 'id'>, answer: (a: CliWaitAnswer) => void): { id: string; end: () => void } {
    const id = crypto.randomUUID();
    this.entries.set(id, { view: { id, ...view }, answer });
    this.onChange(this.list());
    return {
      id,
      end: () => {
        if (this.entries.delete(id)) this.onChange(this.list());
      },
    };
  }

  /** 人が「続ける」「やめる」を押した。もう終わった待ちなら何もしない */
  answer(id: string, a: CliWaitAnswer): void {
    this.entries.get(id)?.answer(a);
  }
}

/** タブのログインを見て保存した結果。login-screen = まだログイン画面、waiting = 読み込み中など、gone = タブが閉じた */
export type TabLoginSave = 'saved' | 'login-screen' | 'waiting' | 'gone';
/** auto = 自分で見て決める、asked = 人が端末で Enter を押した、sure = 人が画面の「ログインできた」を押した（見立てによらず保存する） */
export type TabLoginHow = 'auto' | 'asked' | 'sure';

/**
 * CLI のログインの待ち。タブを見て、続けて SETTLED 回ログイン済みに見えたら保存する
 *（開いた直後、ログイン画面へ送られる前の一瞬を「ログイン済み」と取り違えない）。
 * CLI からは login:save（端末の Enter）と login:cancel が来る。返すのは login:saved・login:unconfirmed・login:cancelled・login:gone
 */
export const SETTLED = 3;
export function watchCliLogin(input: {
  conn: ControlLink;
  /** そのタブがログイン済みに見えるか（保存はしない） */
  look: () => Promise<TabLoginSave>;
  save: (how: TabLoginHow) => Promise<TabLoginSave>;
  /** 終わった（保存した・やめた・切れた）。1 回だけ */
  onEnd: () => void;
  everyMs?: number;
}): { answer: (a: CliWaitAnswer) => void } {
  const { conn } = input;
  let ended = false;
  let settled = 0;
  let timer: NodeJS.Timeout | null = null;
  /** 見る・保存するは 1 つずつ */
  let chain: Promise<unknown> = Promise.resolve();
  const finish = (msg?: Record<string, unknown>) => {
    if (ended) return;
    ended = true;
    if (timer) clearTimeout(timer);
    if (msg) conn.send(msg);
    conn.close();
    input.onEnd();
  };
  const serial = (fn: () => Promise<void>) => {
    chain = chain.then(() => (ended ? undefined : fn())).catch((e: unknown) => finish({ type: 'login:failed', error: e instanceof Error ? e.message : String(e) }));
    return chain;
  };
  const trySave = (how: TabLoginHow) =>
    serial(async () => {
      const r = await input.save(how);
      if (r === 'saved') finish({ type: 'login:saved' });
      else if (r === 'gone') finish({ type: 'login:gone' });
      else if (how === 'asked') conn.send({ type: 'login:unconfirmed' });
    });
  const tick = async () => {
    await serial(async () => {
      const r = await input.look();
      if (r === 'gone') return finish({ type: 'login:gone' });
      settled = r === 'saved' ? settled + 1 : 0;
    });
    if (!ended && settled >= SETTLED) {
      settled = 0;
      await trySave('auto');
    }
    if (!ended) timer = setTimeout(() => void tick(), input.everyMs ?? 1000);
  };
  conn.onMessage((m) => {
    if (m.type === 'login:save') void trySave('asked');
    if (m.type === 'login:cancel') finish();
  });
  conn.onClose(() => finish());
  void tick();
  return {
    answer: (a) => {
      if (a === 'cancel') finish({ type: 'login:cancelled' });
      else void trySave('sure');
    },
  };
}

/** お知らせの文 */
export const loginWaitText = (project: string, label: string): string => t('{project}: 「{label}」としてログインしてください', { project, label });

/** 対象と同じサイトのページか（同じホストか、片方がもう片方のサブドメイン）。ID プロバイダーなど別のサイトにいる間は、ログインの途中とみなす */
export function onTargetSite(url: string, baseUrl: string): boolean {
  try {
    const a = new URL(url).hostname;
    const b = new URL(baseUrl).hostname;
    return a !== '' && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`));
  } catch {
    return false;
  }
}
