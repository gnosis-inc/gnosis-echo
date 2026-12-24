import { useEffect, useState } from 'react';
import type React from 'react';
import type { Consultation, JobView } from '../../main/jobs/job-types';
import { BrowserNav, LoginScreen, type LoginFrame } from './LoginScreen';
import './consult-screen.css';
import { t } from './lib/i18n';

/**
 * 相談している仕事のブラウザを本文に映す枠（会話の相談カードと対で、返事は会話の入力欄から）。
 *
 * - 映すのはこの枠を出している間だけ（job:watch）。ブラウザは裏で開いたまま待っている
 * - 利用者は画面の上でそのまま操作できる（ログインと同じ伝え方）。操作は人の手として記録され、返事と一緒に AI に返る
 * - AI が気にしている要素に枠を描く
 * - 待っているブラウザが多すぎた・長く答えが無かったときは閉じられている。そのときは相談したときの写しを出し、
 *   返事をすると AI が開き直して続ける
 * - 「閉じる」で本文を元に戻す（相談は会話に残っていて、カードの「画面を見る」でまた出せる）
 */
export function ConsultFrame({ job, c, onClose }: { job: JobView; c: Consultation; onClose: () => void }) {
  const [frame, setFrame] = useState<LoginFrame | null>(null);
  const [live, setLive] = useState<boolean | null>(null);

  useEffect(() => {
    let alive = true;
    setFrame(null);
    setLive(null);
    const off = window.echo.onJobFrame((f) => {
      if (f.jobId === job.id) setFrame({ src: `data:image/jpeg;base64,${f.data}`, width: f.width, height: f.height });
    });
    void window.echo
      .jobWatch(job.id, true)
      .then((ok) => alive && setLive(ok))
      .catch(() => alive && setLive(false));
    return () => {
      alive = false;
      off();
      void window.echo.jobWatch(job.id, false).catch(() => undefined);
    };
  }, [job.id]);

  const vp = c.viewport ?? (frame ? { width: frame.width, height: frame.height } : { width: 1280, height: 720 });
  const boxes = (c.focus ?? []).map((b, i) => (
    <div
      key={i}
      className="consult-focus"
      style={{
        left: `${(b.x / vp.width) * 100}%`,
        top: `${(b.y / vp.height) * 100}%`,
        width: `${(b.w / vp.width) * 100}%`,
        height: `${(b.h / vp.height) * 100}%`,
      }}
    />
  ));
  const showLive = live === true && c.live !== false;
  const input = (i: Parameters<typeof window.echo.jobInput>[1]) => window.echo.jobInput(job.id, i);

  return (
    <section className="cframe" aria-label={t('相談している画面')} style={{ '--ar': vp.width / vp.height } as React.CSSProperties}>
      <div className="cframe-head">
        {showLive && <BrowserNav ready={frame !== null} onInput={input} />}
        <i className="sdot wait" />
        <span className="cframe-text">{t('「{title}」で AI が相談しています', { title: job.item.title })}{showLive ? '' : live === false ? t('（相談したときの画面）') : ''}</span>
        <span className="sp" />
        <button type="button" className="link" onClick={onClose}>
          {t('閉じる')}
        </button>
      </div>
      <div className="cframe-body">
        <div className="cframe-screen">
          {showLive ? (
            <LoginScreen frame={frame} aspect={vp.width / vp.height} blankText={t('画面を映しています…')} label={t('相談している画面')} onInput={input}>
              <div className="consult-focus-layer">{boxes}</div>
            </LoginScreen>
          ) : (
            <div className="lscreen consult-still" style={{ aspectRatio: String(vp.width / vp.height) }}>
              {c.shot ? <img src={`data:image/jpeg;base64,${c.shot}`} alt={t('相談したときの画面')} draggable={false} /> : <div className="live-blank">{t('画面を映しています…')}</div>}
              <div className="consult-focus-layer">{boxes}</div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
