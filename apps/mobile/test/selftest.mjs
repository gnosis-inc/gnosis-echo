// アプリ（iOS・Android）の中で画面を動かして確かめる（#1439 の N1）。ECHO_MOBILE_SELFTEST を付けた build にだけ入る。
// 結果は手元の受け口（native.mjs が立てる）へ送る。1 回目は作って登録、2 回目（アプリを開き直した後）は開いて同じコードが出るか
import { code, parse } from './otp.mjs';
import { AI, REPORT, SITE } from './selftest-config.mjs';
import { getItem, setItem } from './store.mjs';
const SEED = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // RFC 6238 の公開試験値
const $ = s => document.querySelector(s);
const until = async (f, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = f(); if (v) return v; await new Promise(r => setTimeout(r, 100)); } throw Error('timeout: ' + f); };
const report = body => fetch(REPORT, { method: 'POST', body: JSON.stringify(body) }).catch(() => {});
const set = (s, v) => { const e = $(s); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
(async () => {
  const steps = [];
  // ページの操作だけの確かめ（native.mjs <ios|android> page）。サインインの前でも動く
  if (SITE) {
    try {
      const [{ openPage }, { steps: run }] = await Promise.all([import('./page.mjs'), import('./page-steps.mjs')]);
      const platform = window.Capacitor.getPlatform();
      const p = openPage(window.Capacitor.Plugins.EchoPage, platform);
      const frame = { x: 0, y: 90, width: innerWidth, height: innerHeight - 260 };
      const out = await run(p, SITE, frame, platform);
      await p.load(SITE + '/login');
      await report({ stage: 'page', ok: true, steps: out, shot: (await p.shot()).data });
      await p.close();
    } catch (e) { await report({ stage: 'error', ok: false, error: String(e?.stack ?? e), steps }); }
    return;
  }
  // AI をつなぐ画面だけの確かめ（native.mjs <ios|android> ai）。仮の人でサインインした後から始める
  if (AI) {
    try {
      // 保存を読み終えて最初の画面が出るまで待つ
      await until(() => !$('#signin').hidden || !$('#home').hidden);
      if (!getItem('echo.account.v1')) {
        await setItem('echo.account.v1', JSON.stringify({ id: 'user_selftest', name: 'selftest', email: '' }));
        // 読み直すと OS 側からの返事が失われることがあるので、ロックのし直しで仮の人を読ませる
        dispatchEvent(new Event('storage'));
      }
      await (await import('./ai-steps.mjs')).steps(new URL(REPORT).origin, report);
    } catch (e) { await report({ stage: 'error', ok: false, error: String(e?.stack ?? e), steps }); }
    return;
  }
  try {
    // サインインしていなければ、最初に echo のサインインが出る。押すと OS のブラウザでサインインの画面が開き、
    // 戻り（gnosis-echo://auth/callback）がアプリに届く。合わない戻りは断る。本物のサインインは人がするので、ここでは仮の人を置いて進む
    // 保存を読み終えて最初の画面が出るまで待つ
    await until(() => !$('#signin').hidden || !$('#home').hidden);
    if (!getItem('echo.account.v1')) {
      const s = [['signin shown', !$('#signin').hidden && $('#unlock').hidden]];
      await report({ stage: 'signin-screen', ok: true, steps: s });
      await new Promise(r => setTimeout(r, 1500));
      const { EchoAuth, Browser } = window.Capacitor.Plugins;
      const ios = window.Capacitor.getPlatform() === 'ios';
      // Android は Custom Tabs が読み終わるのを待つ。iOS のサインイン用の画面は読み終わりを知らせないので少し待つ
      const loaded = ios ? new Promise(r => setTimeout(() => r(true), 8000)) : new Promise(r => Browser.addListener('browserPageLoaded', () => r(true)));
      $('#signin-go').click();
      s.push(['browser opened', await Promise.race([loaded, new Promise(r => setTimeout(() => r(false), 20000))])]);
      // 受け口はサインインの画面を撮り終えてから答える
      await report({ stage: 'signin-open', ok: true, steps: s });
      // 閉じてから合わない戻りを送ってもらう（開いたままだと OS が「echo で開きますか」と聞く）
      if (ios) await EchoAuth.cancel(); else await Browser.close().catch(() => {});
      await new Promise(r => setTimeout(r, 1500));
      s.push(['cancel stays', !$('#signin').hidden && $('#notice').textContent === '']);
      await report({ stage: 'signin', ok: true, steps: s });
      // Android は OS から戻り（intent）を送ってもらう。iOS は戻りを OS を通さずサインイン用の画面から直接受け取るので、受け取る処理を直に呼ぶ
      if (ios) s.push(['bad callback refused', await import('./account.mjs').then(m => m.finish('gnosis-echo://auth/callback?code=x&state=not-ours')).then(() => false, e => /戻りが合いません/.test(e.message))]);
      else s.push(['bad callback refused', !!await until(() => /戻りが合いません/.test($('#notice').textContent), 30000)]);
      s.push(['still signin', !$('#signin').hidden]);
      await report({ stage: 'signin-done', ok: true, steps: s });
      await setItem('echo.account.v1', JSON.stringify({ id: 'user_selftest', name: 'selftest', email: '' }));
      location.reload();
      return;
    }
    steps.push(['native', !!window.Capacitor?.isNativePlatform?.(), window.Capacitor?.getPlatform?.()]);
    // サインインの後は、合言葉なしで端末の鍵（キーチェーン・Keystore）で開く（N2）
    await until(() => !$('#home').hidden);
    // 端末の鍵で開いた保管庫に、まだ鍵が無ければ 1 回目
    const fresh = !$('#list .key');
    steps.push(['no password', $('#unlock').hidden && $('#lock').hidden]);
    if (fresh) {
      $('#add').click();
      set('#secret', SEED);
      set('#site', 'Example');
      $('#register button').click();
    }
    const out = await until(() => $('.key output')?.textContent);
    const now = Date.now();
    const want = [await code(parse(SEED), now), await code(parse(SEED), now - 30000)];
    steps.push(['code', out, want.includes(out.replace(' ', ''))]);
    steps.push(['site', $('.key h2').textContent]);
    const stored = JSON.parse(getItem('echo.auth.v1'));
    steps.push(['stored', stored.v, !/GEZDG|Example/.test(getItem('echo.auth.v1')) && !localStorage.getItem('echo.auth.v1')]);
    steps.push(['device only', !!stored.device && !stored.wrap]);
    steps.push(['offline hidden', $('#offline').hidden]);
    await report({ stage: fresh ? 'first' : 'reopen', ok: true, steps });
  } catch (e) {
    await report({ stage: 'error', ok: false, error: String(e), steps });
  }
})();
