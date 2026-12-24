import { useEffect, useState } from 'react';
import type { FailureDiagnosis } from '@gnosis-echo/core';
import { t } from './lib/i18n';

const LABEL = { login: t('ログイン画面'), test: t('テストの問題'), product: t('製品の不具合'), environment: t('環境の問題'), unknown: t('判断できない') };

export function FailureReview({ runId, caseId, initial, initialError, busy }: {
  runId: string; caseId: string; initial?: FailureDiagnosis; initialError?: string; busy: boolean;
}) {
  const [diagnosis, setDiagnosis] = useState(initial);
  const [error, setError] = useState(initialError);
  const [working, setWorking] = useState(false);
  useEffect(() => {
    let active = true;
    const reload = async () => {
      const payload = await window.echo.loadResult(runId, caseId);
      if (active) { setDiagnosis(payload.result?.diagnosis); setError(payload.result?.diagnosisError); }
    };
    void reload().catch((e) => active && setError(String(e)));
    const unsubscribe = window.echo.onRunEvent((raw) => {
      const e = raw as { type: string; runId?: string; caseId?: string; state?: string };
      if (e.type === 'run:diagnosis' && e.runId === runId && e.caseId === caseId && e.state === 'done') void reload().catch((err) => active && setError(String(err)));
    });
    return () => { active = false; unsubscribe(); };
  }, [runId, caseId]);
  const act = async (action: 'diagnose' | 'apply' | 'reject') => {
    setWorking(true); setError(undefined);
    try {
      if (action === 'diagnose') {
        const result = await window.echo.diagnoseResult(runId, caseId);
        setDiagnosis(result?.diagnosis); setError(result?.diagnosisError);
      } else setDiagnosis(await window.echo.resolveDiagnosis(runId, caseId, action));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setWorking(false); }
  };
  return <div className="shared-fail">
    {diagnosis ? <>
      <strong>{t('失敗（{category}）', { category: LABEL[diagnosis.category] + (diagnosis.fixes.length ? t('・修正案あり') : '') })}</strong>
      <p>{diagnosis.summary}</p><p>{t('根拠:')} {diagnosis.evidence}</p>
      {diagnosis.fixes.length > 0 && <ul>{diagnosis.fixes.map((fix) => <li key={fix.handId}>
        <strong>{fix.handId}</strong>: {fix.reason}
        {fix.toScreenId && <p>{t('手を置く画面:')} {fix.fromScreenId} → {fix.toScreenId}</p>}
        {fix.changes !== undefined && <p>{t('変える状態:')} {(() => { try { return (JSON.parse(fix.before).changes ?? []).join(t('・')) || t('なし'); } catch { return t('不明'); } })()} → {fix.changes.join(t('・')) || t('なし')}</p>}
      </li>)}</ul>}
      {diagnosis.status === 'pending' && diagnosis.fixes.length > 0 && <div>
        <button disabled={working || busy} onClick={() => void act('apply')}>{t('承認して遷移図に適用')}</button>{' '}
        <button disabled={working || busy} onClick={() => void act('reject')}>{t('この案を却下')}</button>
      </div>}
      {diagnosis.status === 'applied' && <p>{t('修正案を適用しました。今回の結果は失敗として残っています。テストを再実行して確かめてください。')}</p>}
      {diagnosis.status === 'rejected' && <p>{t('この修正案は却下しました。')}</p>}
    </> : <>
      <p>{working || busy ? t('失敗時の画面をもとに AI が原因を判定します…') : t('この失敗の AI 判定はまだありません。')}</p>
      <button disabled={working || busy} onClick={() => void act('diagnose')}>{t('AI に失敗を判定させる')}</button>
    </>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
