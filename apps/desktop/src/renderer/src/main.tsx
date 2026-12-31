import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { Onboarding } from './Onboarding';
import type { OnboardingView } from '../../main/app/onboarding';
import './styles.css';
import { currentLang } from './lib/i18n';
import { applyTheme } from './lib/theme';
import { setUiZoom } from './lib/ui-zoom';

document.documentElement.lang = currentLang();
applyTheme(window.echo.theme, document.documentElement);
window.echo.onThemeChanged((v) => applyTheme(v, document.documentElement));
setUiZoom(window.echo.uiZoom, document.documentElement);
window.echo.onUiZoomChanged((v) => setUiZoom(v, document.documentElement));

/** 初回起動（規約と宣誓 → 推奨設定 → AI の接続）が済むまで、いつもの画面は出さない */
function Root() {
  const [onboarding, setOnboarding] = useState<OnboardingView | null>(null);
  useEffect(() => {
    void window.echo.getOnboarding().then((v) => setOnboarding(v as OnboardingView));
  }, []);
  if (!onboarding) return null;
  if (onboarding.step) return <Onboarding initial={onboarding} onDone={setOnboarding} />;
  return (
    <App
      privacyUpdated={onboarding.privacyUpdated}
      tutorial={onboarding.tutorial}
      onPrivacySeen={() => void window.echo.privacySeen().then((v) => setOnboarding(v as OnboardingView))}
    />
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
