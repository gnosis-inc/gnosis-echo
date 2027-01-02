import { useEffect, useMemo, useState } from 'react';
import type { OnboardingView } from '../../main/app/onboarding';
import termsSrc from '../../../../../packages/core/legal/terms.ja.md?raw';
import privacySrc from '../../../../../packages/core/legal/privacy.ja.md?raw';
import { CrashDisclosure, TelemetryDisclosure } from './TelemetryDisclosure';
import { ServiceConnections, type ConnectionStatus } from './ServiceConnections';
import { parseLegalDoc, type LegalBlock, type LegalItem } from './lib/legal-doc';
import './onboarding.css';
import { t } from './lib/i18n';

/**
 * 初回起動: 規約と宣誓（必須）と、GitHub・GitLab の接続・利用状況送信（任意）を同じ画面で済ませ、お試しへ。
 * 推奨設定は main が PC を見て黙って入れ、AI の接続は初めて AI を使うときに聞く。
 * 全画面の専用画面（モーダルにしない）。状態は main（userData/onboarding.json）が持つので、途中で閉じても続きから出る。
 */

const OS = navigator.userAgent.includes('Mac') ? 'mac' : 'win';
const message = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));

export function Onboarding({ initial, onDone }: { initial: OnboardingView; onDone: (v: OnboardingView) => void }) {
  const [view, setView] = useState(initial);
  // 「1 / 2」の分母は最初に出したときの段の数（済ませるたびに減らさない）
  const [total] = useState(initial.pending.length);
  const index = total - view.pending.length + 1;

  const next = (v: OnboardingView) => {
    if (v.step === null) onDone(v);
    else setView(v);
  };

  // CLI（gnosis-echo app telemetry）で答えたときも進める
  useEffect(() => window.echo.onOnboardingChanged((v) => next(v as OnboardingView)), []);

  return (
    <div className={`app onb os-${OS}`}>
      <header />
      <div className="onb-body">
        <div className="onb-inner">
          {view.step === 'terms' && <TermsStep index={1} total={1} askTelemetry={view.pending.includes('telemetry')} onNext={next} />}
          {view.step === 'telemetry' && <TelemetryStep index={index} total={total} onNext={next} />}
        </div>
      </div>
    </div>
  );
}

function StepHead({ title, index, total }: { title: string; index: number; total: number }) {
  return (
    <div className="onb-head">
      <h1>{title}</h1>
      {total > 1 && (
        <span className="onb-count">
          {index} / {total}
        </span>
      )}
    </div>
  );
}

// ---- ① 規約と宣誓 ----

function TermsStep({ index, total, askTelemetry, onNext }: { index: number; total: number; askTelemetry: boolean; onNext: (v: OnboardingView) => void }) {
  const docs = useMemo(() => ({ terms: parseLegalDoc(termsSrc), privacy: parseLegalDoc(privacySrc) }), []);
  const [tab, setTab] = useState<'terms' | 'privacy'>('terms');
  const [agreed, setAgreed] = useState(false);
  const [shareUsage, setShareUsage] = useState(false);
  const [shareCrash, setShareCrash] = useState(false);
  const [pledge, setPledge] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const doc = docs[tab];

  return (
    <>
      <StepHead title="gnosis-echo" index={index} total={total} />
      <div className="onb-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'terms'} className={tab === 'terms' ? 'on' : ''} onClick={() => setTab('terms')}>
          {t('利用規約')}
        </button>
        <button role="tab" aria-selected={tab === 'privacy'} className={tab === 'privacy' ? 'on' : ''} onClick={() => setTab('privacy')}>
          {t('プライバシーポリシー')}
        </button>
        <span className="onb-grow" />
        <button className="link" onClick={() => void window.echo.openLegal(tab)}>
          {t('ブラウザで開く')}
        </button>
      </div>
      <div className="onb-doc" key={tab} tabIndex={0}>
        {doc.blocks.map((b, i) => (
          <Block key={i} b={b} />
        ))}
      </div>
      <div className="onb-checks">
        <label>
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          {t('利用規約とプライバシーポリシーに同意します')}
        </label>
        <label>
          <input type="checkbox" checked={pledge} onChange={(e) => setPledge(e.target.checked)} />
          {t('検証するのは、自分が管理しているか、検証する権限を持っているサービスだけです')}
        </label>
      </div>
      <RepoConnections disabled={!agreed || !pledge} />
      {askTelemetry && (
        <section>
          <label>
            <input type="checkbox" checked={shareUsage} onChange={(e) => setShareUsage(e.target.checked)} />
            {t('匿名の利用状況を送って改善に協力する（任意）')}
          </label>
          <details>
            <summary>{t('利用状況の送信')}</summary>
            <TelemetryDisclosure />
          </details>
          <label>
            <input type="checkbox" checked={shareCrash} onChange={(e) => setShareCrash(e.target.checked)} />
            {t('クラッシュの要約を公開の Issue として送る（任意）')}
          </label>
          <details>
            <summary>{t('クラッシュの要約')}</summary>
            <CrashDisclosure />
          </details>
        </section>
      )}
      {error && <div className="uierror">{error}</div>}
      <div className="onb-actions">
        <button
          className="primary"
          disabled={!agreed || !pledge}
          onClick={() =>
            void (async () => {
              try {
                if (askTelemetry) await window.echo.setTelemetry(shareUsage, 'onboarding');
                if (askTelemetry && shareCrash) await window.echo.setCrashReports(true);
                onNext((await window.echo.acceptTerms(agreed, pledge)) as OnboardingView);
              } catch (e) {
                setError(message(e));
              }
            })()
          }
        >
          {t('同意して始める')}
        </button>
        <button onClick={() => void window.echo.declineTerms()}>{t('同意しない（終了）')}</button>
      </div>
    </>
  );
}

/**
 * GitHub・GitLab をここでつないでおく（任意。設定 → GitHub・GitLab と同じ行・同じ置き場）。gh・glab でログイン済みなら「gh のログインを使う」が出る（選ぶまで使わない）。
 * 規約に同意する前にトークンを保存しないよう、2 つのチェックが入るまでは押せない
 */
function RepoConnections({ disabled }: { disabled: boolean }) {
  const [list, setList] = useState<ConnectionStatus[] | null>(null);
  useEffect(() => {
    void window.echo.connectionsStatus().then(
      (v) => setList(v as ConnectionStatus[]),
      () => setList([]),
    );
  }, []);
  // 読めないときは出さない（始めるのを止めない。設定からつなげる）
  if (list?.length === 0) return null;
  return (
    <fieldset className="onb-connect" disabled={disabled}>
      <legend className="onb-q">{t('GitHub・GitLab の接続（任意）')}</legend>
      {list ? <ServiceConnections only={['github', 'gitlab']} flash={(_id, base) => ({ className: base })} list={list} onChange={setList} /> : <div className="add-wait">{t('読み込み中…')}</div>}
    </fieldset>
  );
}

function Block({ b }: { b: LegalBlock }) {
  switch (b.kind) {
    case 'h1':
      return <h2 className="onb-doc-title">{b.text}</h2>;
    case 'h2':
      return <h3>{b.text}</h3>;
    case 'p':
      return (
        <p>
          {b.lines.map((l, i) => (
            <span key={i}>
              {i > 0 && <br />}
              {l}
            </span>
          ))}
        </p>
      );
    case 'ol':
    case 'ul':
      return <Items ordered={b.kind === 'ol'} items={b.items} />;
    case 'table':
      return (
        <table>
          <thead>
            <tr>
              {b.head.map((h, i) => (
                <th key={i}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {b.rows.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) => (
                  <td key={j}>{c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
  }
}

function Items({ ordered, items }: { ordered: boolean; items: LegalItem[] }) {
  const body = items.map((it, i) => (
    <li key={i}>
      {it.text}
      {it.children.length > 0 && <Items ordered={ordered} items={it.children} />}
    </li>
  ));
  return ordered ? <ol>{body}</ol> : <ul className="onb-ul">{body}</ul>;
}

// ---- ② 利用状況の送信（どちらを選んでも同じように使える。既に使っている人にもこの 1 枚だけ出す） ----

function TelemetryStep({ index, total, onNext }: { index: number; total: number; onNext: (v: OnboardingView) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = (optedIn: boolean) =>
    void (async () => {
      setBusy(true);
      setError(null);
      try {
        await window.echo.setTelemetry(optedIn, 'onboarding');
        onNext((await window.echo.getOnboarding()) as OnboardingView);
      } catch (e) {
        setError(message(e));
        setBusy(false);
      }
    })();

  return (
    <>
      <StepHead title={t('利用状況の送信')} index={index} total={total} />
      <p className="onb-lead">{t('gnosis-echo の改善のため、匿名の利用状況（機能を使った回数など）を送ってもよいですか？')}</p>
      <TelemetryDisclosure />
      {error && <div className="uierror">{error}</div>}
      <div className="onb-actions">
        <button disabled={busy} onClick={() => choose(true)}>
          {t('協力する')}
        </button>
        <button disabled={busy} onClick={() => choose(false)}>
          {t('送らない')}
        </button>
      </div>
    </>
  );
}
