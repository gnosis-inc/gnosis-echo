import { t } from './lib/i18n';

export function ReviewInputEvidence({ raw }: { raw: string }) {
  let value: { length: number; valid: boolean; failures: string[] } | undefined;
  try { value = JSON.parse(raw).inputValidation; } catch { /* interrupted or unavailable */ }
  const labels: Record<string, string> = {
    valueMissing: t('必須項目が空です'), typeMismatch: t('入力形式が不正です'), patternMismatch: t('入力形式が不正です'),
    tooLong: t('文字数が上限を超えています'), tooShort: t('文字数が足りません'), rangeUnderflow: t('値が下限を下回っています'),
    rangeOverflow: t('値が上限を超えています'), stepMismatch: t('指定された刻みの値ではありません'), badInput: t('入力を値として読み取れません'), customError: t('画面の入力チェックでエラーになりました'),
  };
  return <div className="review-input-evidence">
    <strong>{t('入力時の観測')}</strong>
    {value && Number.isSafeInteger(value.length) && typeof value.valid === 'boolean' && Array.isArray(value.failures) ? <>
      <p>{t('入力後 {n} 文字', { n: value.length })}</p>
      {value.valid ? <p>{t('ブラウザの入力制限ではエラーなし')}</p> : value.failures.map(flag => <p key={flag}>{labels[flag] || t('入力後の状態を観測できませんでした')}</p>)}
    </> : <p>{t('入力後の状態を観測できませんでした')}</p>}
  </div>;
}
