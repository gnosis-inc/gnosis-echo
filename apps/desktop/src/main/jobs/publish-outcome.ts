import { t } from '../i18n.ts';
import type { Job } from './job-types.ts';

/** 「AI で作成」が会話のブランチへ積んだ結果（core の gitPublishFiles の返り値のうち使うもの） */
export type PublishReply = { commit: string | null; created: boolean; skipped?: { path: string }[] };

/**
 * 積んだ結果を、仕事に残すもの（published）・仕事の記録の一行・AI への返事の続き・trace の一行にする。
 * 共有のブランチでも同じところが変わっていたら何も積んでいない（手元にはある。取り込んでから積み直す）ので、
 * 会話のカードには push の失敗として出す（published.error）。electron に依存しない
 */
export function publishOutcome(branch: string, r: PublishReply, at: string) {
  const skipped = (r.skipped ?? []).map((s) => s.path);
  const held = skipped.length > 0 ? t('（共有のブランチでも同じところが変わっていたので push しなかった: {files}。共有のブランチを取り込んでから積み直す）', { files: skipped.join(', ') }) : '';
  const published: NonNullable<Job['published']> = { branch, commit: r.commit, at, ...(held ? { skipped, error: held } : {}) };
  const log = held || (r.commit ? t('{branch} に push（{commit}）', { branch, commit: r.commit }) : t('{branch} は変わりなし', { branch }));
  const reply = (r.commit ? t('。{branch} に積んで push しました（{commit}）', { branch, commit: r.commit }) : '') + held;
  const trace = `push: ${branch} ${r.commit ?? t('(変わりなし)')}${r.created ? t('（ブランチを作った）') : ''}${held}`;
  return { published, log, reply, trace };
}
