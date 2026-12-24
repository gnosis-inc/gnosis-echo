import assert from 'node:assert/strict';

// 同意画面の利用状況送信は既定でオフ。任意の選択を保存してからお試しへ進む。
export async function verifyOnboarding(page, url, share) {
  await page.addInitScript(() => {
    const done = { step: null, pending: [], tutorial: false };
    const values = { getSettings: { project: null }, getSession: [], aiList: [], browserBookmarks: [], browserBookmarkLayout: { folders: [], order: [] }, listRecents: [], listRuns: [], jobList: [], testsList: [] };
    window.probe = { calls: [] };
    window.echo = new Proxy({}, { get: (_, name) => {
      if (name === 'lang') return 'ja';
      if (/^on[A-Z]/.test(name)) return () => () => {};
      return async (...args) => {
        if (name === 'getOnboarding') return { step: 'terms', pending: ['terms', 'telemetry'] };
        if (name === 'setTelemetry') window.probe.calls.push([name, ...args]);
        if (name === 'acceptTerms') { window.probe.calls.push([name, ...args]); return done; }
        return values[name] ?? null;
      };
    } });
  });
  await page.goto(url);
  const start = page.getByRole('button', { name: '同意して始める', exact: true });
  assert.equal(await start.isDisabled(), true);
  const optional = page.getByLabel('匿名の利用状況を送って改善に協力する（任意）');
  assert.equal(await optional.isChecked(), false);
  await page.getByLabel('利用規約とプライバシーポリシーに同意します', { exact: true }).check();
  await page.getByLabel('検証するのは、自分が管理しているか、検証する権限を持っているサービスだけです', { exact: true }).check();
  if (share) await optional.check();
  await start.click();
  await page.locator('.onb').waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => window.probe.calls), [
    ['setTelemetry', share, 'onboarding'], ['acceptTerms', true, true],
  ]);
  assert.equal(await page.getByText('あなたについて', { exact: true }).count(), 0);
}
