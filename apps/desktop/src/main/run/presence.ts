import { BrowserWindow, Notification, app } from 'electron';
import { t } from '../i18n.ts';

// ---- 実行の見える化（OS 側）----
// アプリを見ていない人に「いま手が要る」「終わった」を届ける。Orca の通知設計に倣い、
//  - 通知はウィンドウが前面（フォーカス中）なら出さない。見ている人に二重に言わない
//  - 通知を押すとアプリを前に出し、対応待ちなら入力欄へ、終了なら結果へ案内する
//  - Dock / タスクバー: 実行中は進捗バー、バッジは「対応待ちの件数」だけ（失敗件数には使わない）
// 設定は「対応待ち」「終了」「音」の ON/OFF（既定すべて ON）。この PC の設定で、プロジェクトには入れない。

export type NotificationSettings = {
  /** 対応待ち（MFA コードの入力・手での操作）が起きたときに通知する。 */
  waiting: boolean;
  /** 「ぜんぶ実行」が終わったときに通知する（1 件だけの実行は通知しない）。 */
  finished: boolean;
  /** 通知に音を付ける。 */
  sound: boolean;
};

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  waiting: true,
  finished: true,
  sound: true,
};

/** 設定ファイルの値（欠け・型違いを許す）を既定で埋める。 */
export function normalizeNotificationSettings(v: unknown): NotificationSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const pick = (k: keyof NotificationSettings) =>
    typeof o[k] === 'boolean' ? (o[k] as boolean) : DEFAULT_NOTIFICATION_SETTINGS[k];
  return { waiting: pick('waiting'), finished: pick('finished'), sound: pick('sound') };
}

/** 通知を押したときに renderer にしてほしいこと。 */
export type NotifyAction =
  | { type: 'focus-input' }
  /** CLI の手待ち（cli-waits）のタブへ */
  | { type: 'open-wait'; id: string }
  | { type: 'open-result'; runId: string; caseId: string | null };

type Store = {
  read: () => unknown;
  write: (next: NotificationSettings) => void;
};

export class RunPresence {
  /** 同じ種類の通知の連打を 1 つにまとめる（同じ対象で短時間に 2 回出さない）。 */
  private lastAt: Partial<Record<'waiting' | 'finished', number>> = {};

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly store: Store,
  ) {}

  settings(): NotificationSettings {
    return normalizeNotificationSettings(this.store.read());
  }

  update(patch: Partial<NotificationSettings>): NotificationSettings {
    const next = normalizeNotificationSettings({ ...this.settings(), ...patch });
    this.store.write(next);
    return next;
  }

  /**
   * Dock / タスクバーの進捗バー。done/total で、対応待ちのあいだは「一時停止」の見た目
   * （Windows のタスクバーは黄色になる。macOS は同じバー）。
   */
  progress(done: number, total: number, waiting: boolean): void {
    const w = this.getWindow();
    if (!w || total <= 0) return;
    // 0 だと OS によってはバーが出ないので、始まったことが分かる最小値にする
    const value = Math.min(1, Math.max(0.02, done / total));
    w.setProgressBar(value, { mode: waiting ? 'paused' : 'normal' });
  }

  /** バッジ = 対応待ちの件数。0 で消す。 */
  waiting(count: number): void {
    try {
      app.setBadgeCount(count > 0 ? count : 0);
    } catch {
      /* バッジを出せない環境（Linux の一部）でも実行は続ける */
    }
  }

  /** 実行が終わった。進捗バーもバッジも消す。 */
  clear(): void {
    this.getWindow()?.setProgressBar(-1);
    this.waiting(0);
  }

  /** ウィンドウを見ている（前面でフォーカスされている）なら OS 通知は出さない。 */
  private isWatching(): boolean {
    const w = this.getWindow();
    return Boolean(w && !w.isDestroyed() && w.isVisible() && !w.isMinimized() && w.isFocused());
  }

  private notify(
    kind: 'waiting' | 'finished',
    input: { title: string; body: string },
    action: NotifyAction,
  ): void {
    if (!this.settings()[kind]) return;
    if (this.isWatching()) return;
    if (!Notification.isSupported()) return;
    const now = Date.now();
    if (now - (this.lastAt[kind] ?? 0) < 1500) return;
    this.lastAt[kind] = now;

    const n = new Notification({
      title: input.title,
      body: input.body,
      silent: !this.settings().sound,
      // macOS: 通知センターに残る間も「対応待ち」が分かるように
      ...(process.platform === 'darwin' && kind === 'waiting' ? { hasReply: false } : {}),
    });
    n.on('click', () => this.bringToFront(action));
    n.show();
  }

  /** 通知を押した。アプリを前に出し、案内先を renderer に伝える。 */
  private bringToFront(action: NotifyAction): void {
    const w = this.getWindow();
    if (!w || w.isDestroyed()) return;
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
    app.focus({ steal: true });
    w.webContents.send('notify:action', action);
  }

  /** 対応待ち（MFA コードの入力・手での操作）が起きた。 */
  notifyWaiting(input: { caseTitle: string; message: string; kind: 'user' | 'input'; timeoutMs?: number }): void {
    const remain =
      input.kind === 'input' && input.timeoutMs
        ? t('（あと {n} 分）', { n: Math.max(1, Math.round(input.timeoutMs / 60000)) })
        : '';
    this.notify(
      'waiting',
      {
        title: t('対応待ち：{message}', { message: input.message }),
        body: t('「{title}」が止まっています', { title: input.caseTitle }) + remain,
      },
      { type: 'focus-input' },
    );
  }

  /** CLI（login・run の手での操作）が人を待っている。押すとそのタブへ */
  notifyCliWait(id: string, text: string): void {
    this.notify('waiting', { title: t('対応待ち：{message}', { message: text }), body: t('gnosis-echo コマンドが待っています') }, { type: 'open-wait', id });
  }

  /** 「ぜんぶ実行」が終わった。件数と「新しく失敗」したテストの名前を伝える。 */
  notifyFinished(input: {
    runId: string;
    passed: number;
    failed: number;
    /** 前回成功 → 今回失敗のテスト（先頭を通知の案内先にする）。 */
    newlyFailed: Array<{ caseId: string; title: string }>;
    /** 失敗した最初のテスト（新しく失敗が無いときの案内先）。 */
    firstFailed: string | null;
  }): void {
    const body =
      input.newlyFailed.length > 0
        ? t('新しく失敗：{titles}', { titles: input.newlyFailed.map((c) => t('「{title}」', { title: c.title })).join(t('・')) })
        : input.failed > 0
          ? t('失敗は前回と同じテストです')
          : t('すべて成功しました');
    this.notify(
      'finished',
      {
        title: t('ぜんぶ実行が終わりました：成功 {passed}・失敗 {failed}', { passed: input.passed, failed: input.failed }),
        body,
      },
      {
        type: 'open-result',
        runId: input.runId,
        caseId: input.newlyFailed[0]?.caseId ?? input.firstFailed,
      },
    );
  }
}
