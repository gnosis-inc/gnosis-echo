import { t } from './i18n.ts';

/**
 * system-prompts.ts が出すエラーの文。system-prompts.ts は組み込みのプロンプトそのもので英語化の検査から外してあるので、
 * 画面に出る文だけここで t() に包む（検査が辞書の見出しを数えられるように）。
 */
export const PROMPT_ERRORS = {
  unknown: t('このプロンプトはありません'),
  badModel: t('モデル名に使えない文字があります（英数字・. _ - だけ）'),
  empty: t('文を入れてください'),
  noProject: t('テスト先を開いていません'),
  noPersonalDir: t('個人の上書きの置き場が決まっていません'),
};
