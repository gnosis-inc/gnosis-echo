import { useEffect, useState } from 'react';
import type { ScreenItem, ScreenRecord } from '@gnosis-echo/code-review/screen';
import { Storyboard } from './Storyboard';
import { t } from './lib/i18n';
import { decisiveOf, followSteps, screenCheckCounts, screenItemMark, storyboardOf, stuckOf } from './lib/change-overview';

/**
 * 「変更を開く」画面の「AI が画面で確かめたもの」（#1271）。npm run review -- screen が共有の ref に残した確かめを 1 行 1 項目で並べ、
 * 画面で使った項目は押すとその下に紙芝居（AI が起こした手と手ごとのスクショ）が開く。画面に出ない変更は根拠のテストか一言だけ
 */
export function ScreenChecks({ changeId, check }: { changeId: string; check: { record: ScreenRecord; sameHead: boolean } }) {
  const [open, setOpen] = useState<number | null>(null);
  const { done, total } = screenCheckCounts(check.record);
  return (
    <section className="co-card co-checks" aria-label={t('AI が画面で確かめたもの')}>
      <div className="co-screen-head">
        <span className="co-screen-name">{t('AI が画面で確かめたもの')}</span>
        <span className={`co-check-count ${done === total ? 'ok' : 'ng'}`}>{`${done}/${total}`}</span>
        {!check.sameHead && <span className="co-tag">{t('前の版')}</span>}
      </div>
      <ul className="co-check-list">
        {check.record.items.map((item, i) => (
          <li key={i} className={`co-check ${item.result}`}>
            <CheckRow item={item} open={open === i} onToggle={() => setOpen(open === i ? null : i)} />
            {open === i && item.story && <CheckStory changeId={changeId} item={item} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

const RESULT_LABEL: Record<ScreenItem['result'], () => string> = {
  done: () => t('できた'),
  'not-done': () => t('できなかった'),
  'not-judged': () => t('判断できなかった'),
};

function CheckRow({ item, open, onToggle }: { item: ScreenItem; open: boolean; onToggle: () => void }) {
  const head = (
    <>
      <span className="co-check-mark" aria-label={RESULT_LABEL[item.result]()} title={RESULT_LABEL[item.result]()}>{screenItemMark(item.result)}</span>
      <span className="co-check-change">{item.change}</span>
      {item.cannotSetUp && <span className="co-tag">{t('前提を作れない')}</span>}
      {item.story && <span className="co-check-frames">{t('コマ {n}', { n: item.story.frames.length })}</span>}
    </>
  );
  return (
    <>
      {item.story
        ? <button type="button" className="co-check-head" aria-expanded={open} onClick={onToggle}>{head}</button>
        : <div className="co-check-head">{head}</div>}
      {item.note && <p className="co-check-note">{item.note}</p>}
      {item.tested && item.tests && <p className="co-check-note">{t('根拠のテスト: {tests}', { tests: item.tests.join(t('、')) })}</p>}
    </>
  );
}

/**
 * 1 項目の中身。上から 決め手（審判が見た最後の画面と理由）・振り返り（感想・詰まった所）・紙芝居・自分で辿る手順。
 * スクショは開いたときに 1 枚ずつ、決め手の画から読む（共有の ref から）
 */
function CheckStory({ changeId, item }: { changeId: string; item: ScreenItem }) {
  const sb = storyboardOf(item);
  const decisive = decisiveOf(item);
  const stuck = stuckOf(item);
  const steps = followSteps(item);
  const [shots, setShots] = useState<Record<number, string>>({});
  useEffect(() => {
    let alive = true;
    void (async () => {
      const out: Record<number, string> = {};
      const first = decisive ? decisive.n - 1 : -1;
      for (const { index, shot } of [...sb.shots].sort((a, b) => Number(b.index === first) - Number(a.index === first))) {
        const url = await window.echo.changeScreenShot(changeId, shot).catch(() => null);
        if (!alive) return;
        if (url) { out[index] = url; setShots({ ...out }); }
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sb・decisive は item から決まる
  }, [changeId, item]);
  const decisiveShot = decisive ? shots[decisive.n - 1] : undefined;
  return (
    <div className="co-check-story">
      {decisive && (
        <section className={`co-decisive ${decisive.ok ? 'ok' : 'ng'}`} aria-label={t('決め手')}>
          <h3>{t('決め手')} <span className="co-muted">{t('{n} コマ目', { n: decisive.n })}{decisive.screen ? ` · ${decisive.screen}` : ''}</span></h3>
          <div className="co-decisive-body">
            {decisiveShot ? <img src={decisiveShot} alt={t('AI が終えたときの画面')} /> : <div className="co-noshot">{decisive.shot ? t('読んでいます') : t('写真なし')}</div>}
            <p><b>{decisive.ok ? t('審判の AI: できた') : t('審判の AI: できていない')}</b><br />{decisive.reason}</p>
          </div>
        </section>
      )}
      {(item.story?.impression || stuck.length > 0) && (
        <section className="co-reflect" aria-label={t('振り返り')}>
          <h3>{t('振り返り')}</h3>
          {item.story?.impression && <p>{item.story.impression}</p>}
          {stuck.length > 0 && <ul>{stuck.map((x, i) => <li key={i}>{t('コマ {n} で詰まった: {note}', { n: x.n, note: x.note })}</li>)}</ul>}
        </section>
      )}
      <Storyboard detailId="ai" steps={sb.steps} finallySteps={[]} isTest accountLabelText="" accountSaved shots={shots} recs={sb.recs} envText={t('AI が画面で使った手（左から順に）')} />
      <section className="co-follow" aria-label={t('自分で辿る')}>
        <h3>{t('自分で辿る')}</h3>
        <ol>
          {steps.map((x) => (
            <li key={x.n} className={x.failed ? 'ng' : undefined}>
              {x.screen && <b className="co-follow-screen">{t('画面: {screen}', { screen: x.screen })}</b>}
              <span>{x.describe}</span>
              {x.url && <code>{x.url}</code>}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
