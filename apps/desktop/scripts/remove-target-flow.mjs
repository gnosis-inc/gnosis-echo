import assert from 'node:assert/strict';

/** 通常クリック・キーボードの入口と、拒否・削除後の表示を本物の renderer で確かめる。 */
export async function verifyRemoveTarget(page, url, lang, values) {
  page.setDefaultTimeout(10_000);
  await page.addInitScript(({ lang, values }) => {
    let menuAction;
    window.probe = { reject: true, opened: 0, menu: null };
    window.echo = new Proxy({}, { get: (_, name) => {
      if (name === 'lang') return lang;
      if (name === 'onMenuAction') return (handler) => { menuAction = handler; return () => {}; };
      if (/^on[A-Z]/.test(name)) return () => () => {};
      return async (...args) => {
        if (name === 'openProject') window.probe.opened++;
        if (name === 'sessionTargetMenu') window.probe.menu = args;
        if (name === 'sessionRemoveTarget') {
          if (window.probe.reject) throw new Error('Removal blocked');
          const closed = values.getSettings.project?.path === args[0];
          if (closed) values.getSettings.project = null;
          values.sessionTree = values.sessionTree.filter((target) => target.path !== args[0]);
          window.probe.removed = (window.probe.removed ?? 0) + 1;
          return closed;
        }
        return structuredClone(values[name] ?? null);
      };
    } });
    window.removeFromMenu = () => menuAction({ type: 'remove-target', dir: window.probe.menu[0] });
  }, { lang, values });
  await page.goto(url);
  // 見出しはテスト先ごと（#1346 段 5）なので、メニューのボタンはテスト先の名前で指す
  const current = values.sessionTree.find((x) => x.path === values.getSettings.project.path);
  const menu = page.getByRole('button', { name: lang === 'ja' ? `${current.name}のメニュー` : `${current.name} menu`, exact: true });
  await menu.click();
  assert.equal(await page.evaluate(() => window.probe.menu[0]), values.getSettings.project.path);
  assert.equal(await page.evaluate(() => window.probe.opened), 0, 'メニューボタンはテスト先を開き直さない');
  for (const width of [300, 420]) {
    await page.locator('.bside').evaluate((el, width) => {
      el.style.width = `${width}px`;
      el.style.flex = `0 0 ${width}px`;
    }, width);
    const box = await menu.boundingBox();
    const head = await page.locator('.stree-head').boundingBox();
    assert.ok(box && head && box.x >= head.x && box.x + box.width <= head.x + head.width, '狭い幅でもメニューボタンが収まる');
    await menu.focus();
    await menu.press('Enter');
    assert.equal(await page.evaluate(() => window.probe.menu[0]), values.getSettings.project.path);
  }
  await page.evaluate(() => window.removeFromMenu());
  await page.getByText('Removal blocked', { exact: false }).waitFor();
  assert.equal(await page.locator('.stree-head').count(), 1, '閉じられなければ開いたまま残す');
  // いま開いていない対象を外しても、表示中の対象を閉じない。
  await page.evaluate((dir) => { window.probe.reject = false; window.probe.menu = [dir]; window.removeFromMenu(); }, values.sessionTree[1].path);
  await page.waitForFunction(() => window.probe.removed === 1);
  assert.equal(await page.locator('.stree-head').count(), 1);
  await menu.click();
  await page.evaluate(() => window.removeFromMenu());
  await page.waitForFunction(() => document.querySelectorAll('.stree-head').length === 0);
  // 最後の対象を外したら、左の欄の下に「＋ テスト先を足す」（テスト先が 0 個のときだけ出す）
  await page.locator('.bside-foot-add').waitFor();
}
