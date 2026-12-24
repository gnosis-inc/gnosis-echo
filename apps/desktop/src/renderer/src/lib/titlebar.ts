import { t } from './i18n';

/**
 * mac のタイトルバー（信号機ボタンの右の帯）に出す文字。
 * 左にテスト先の名前とブランチ、右にテストの実行中・AI の作業中を、状態のときだけ出す。
 */

export type TitlebarInput = {
  projectName: string | null;
  git: { branch: string | null; head: string | null; ahead: number; behind: number } | null;
  /** テストの実行中（終わった後の小窓の表示中は含めない） */
  run: { awaiting: boolean; done?: number; total?: number } | null;
  /** 会話の AI の作業で動いているものの数 */
  activeJobs: number;
};

export type TitlebarView = {
  /** テスト先の名前。開いていなければ null */
  name: string | null;
  /** ブランチ名（detached なら短い SHA）。git でなければ null */
  branch: string | null;
  /** ↑n ↓n。差が無ければ空 */
  sync: string;
  /** 「実行中 2/5」「対応待ち」。実行していなければ null */
  run: { text: string; wait: boolean } | null;
  /** 「AI 作業中 n」。無ければ null */
  ai: string | null;
  /** 窓の名前（Window メニュー・Mission Control） */
  windowTitle: string;
};

export const APP_TITLE = 'gnosis-echo';

export function titlebarView(i: TitlebarInput): TitlebarView {
  const name = i.projectName?.trim() || null;
  const branch = i.git ? (i.git.branch ?? i.git.head) : null;
  const sync = i.git
    ? [i.git.ahead > 0 ? `↑${i.git.ahead}` : '', i.git.behind > 0 ? `↓${i.git.behind}` : ''].filter(Boolean).join(' ')
    : '';
  let run: TitlebarView['run'] = null;
  if (i.run) {
    const count = i.run.total && i.run.total > 1 ? ` ${Math.min((i.run.done ?? 0) + 1, i.run.total)}/${i.run.total}` : '';
    run = { text: `${i.run.awaiting ? t('対応待ち') : t('実行中')}${count}`, wait: i.run.awaiting };
  }
  return {
    name,
    branch,
    sync,
    run,
    ai: i.activeJobs > 0 ? t('AI 作業中 {n}', { n: i.activeJobs }) : null,
    windowTitle: name ? `${name} — ${APP_TITLE}` : APP_TITLE,
  };
}
