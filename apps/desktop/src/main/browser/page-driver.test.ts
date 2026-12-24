// `npm test -w @gnosis-echo/desktop`（Node の型ストリップで .ts をそのまま実行する）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockedReason, cdpKey, drivePage } from './page-driver.ts';
import type { ActionTarget } from './page-driver.ts';

test('cdpKey: 名前のキーは文字つき（Enter は \\r）、矢印・Tab は文字なし', () => {
  assert.deepEqual(cdpKey('Enter', true), { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 0, text: '\r' });
  assert.deepEqual(cdpKey('Tab', false), { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 0 });
  assert.deepEqual(cdpKey('Space', false), { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, modifiers: 0, text: ' ' });
  assert.equal(cdpKey('ArrowDown', true)?.windowsVirtualKeyCode, 40);
});

test('cdpKey: 修飾キー。ControlOrMeta は Mac で ⌘・ほかは Ctrl。修飾つきは文字を打たない（Shift だけは打つ）', () => {
  assert.deepEqual(cdpKey('ControlOrMeta+a', true), { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 4 });
  assert.deepEqual(cdpKey('ControlOrMeta+a', false), { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
  assert.deepEqual(cdpKey('Shift+Tab', true), { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
  assert.equal(cdpKey('Shift+A', true)?.text, 'A');
  assert.equal(cdpKey('Control+Enter', true)?.text, undefined);
  assert.equal(cdpKey('1', true)?.code, 'Digit1');
});

test('cdpKey: 知らないキー・修飾は null', () => {
  assert.equal(cdpKey('F13', true), null);
  assert.equal(cdpKey('Hyper+a', true), null);
  assert.equal(cdpKey('', true), null);
});

test('blockedReason: 無効・重なりは理由つき（無効を先に）、押せるなら null', () => {
  assert.equal(blockedReason({ covered: false, disabled: false }), null);
  assert.match(blockedReason({ covered: true, disabled: false }) ?? '', /重なって/);
  assert.match(blockedReason({ covered: true, disabled: true }) ?? '', /無効/);
});

test('drivePage: open shadow 内のボタンを押せるが、同じ root 内の覆いは押さない', async () => {
  const { chromium } = await import('playwright');
  const { RECORDER_JS } = await import('@gnosis-echo/core');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<x-panel></x-panel>');
    await page.evaluate(() => {
      document.querySelector('x-panel')!.attachShadow({ mode: 'open' }).innerHTML =
        '<button style="width:100px;height:50px"><x-message></x-message></button>';
      document.querySelector('x-panel')!.shadowRoot!.querySelector('x-message')!.attachShadow({ mode: 'open' }).innerHTML = '<slot>押す</slot>';
      document.addEventListener('click', () => { document.body.dataset.clicked = 'yes'; });
    });
    await page.evaluate(RECORDER_JS);
    const session = await page.context().newCDPSession(page);
    const wc = {
      isDestroyed: () => false,
      isLoading: () => false,
      executeJavaScriptInIsolatedWorld: (_world: number, scripts: { code: string }[]) => page.evaluate(scripts[0].code),
      debugger: {
        isAttached: () => true,
        sendCommand: (method: Parameters<typeof session.send>[0], params: never) => session.send(method, params),
      },
    } as unknown as Parameters<typeof drivePage>[0];
    const step = { action: 'click', role: 'button', name: '押す', describe: '押す' } as const;
    const host = { baseUrl: 'https://example.test', go: async () => {}, navigate: () => {} };
    assert.deepEqual(await drivePage(wc, step, host, () => false), { ok: true });
    assert.equal(await page.locator('body').getAttribute('data-clicked'), 'yes');
    await page.evaluate(() => {
      document.body.removeAttribute('data-clicked');
      const overlay = document.createElement('div');
      overlay.style.cssText = 'position:fixed;inset:0;background:white;z-index:10';
      document.querySelector('x-panel')!.shadowRoot!.append(overlay);
    });
    const result = await drivePage(wc, step, host, () => false);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.reason, /重なって/);
    assert.equal(await page.locator('body').getAttribute('data-clicked'), null);
    // 「要素を見る」の道具が出ていても、クリックは横取りせず記録にも載せない。
    const { VERIFY_JS } = await import('../../preload/verify-script.ts');
    const recorded: { action: string; name: string }[] = [];
    await page.exposeFunction('__echoRecord', (step: { action: string; name: string }) => recorded.push(step));
    await page.evaluate(() => document.querySelector('x-panel')!.shadowRoot!.querySelector('div')!.remove());
    // 自動レビューの確かめ（guard）つきでも、押す点を shadow の中まで降りて同じボタンと見なす。
    const seen: unknown[] = [];
    assert.deepEqual(await drivePage(wc, step, host, () => false, (target) => { seen.push(target); return null; }), { ok: true });
    assert.equal(await page.locator('body').getAttribute('data-clicked'), 'yes');
    assert.ok(seen.length > 0);
    assert.match((seen[0] as ActionTarget).name, /押す/, 'shadow の中の文字も確かめに渡す');
    // shadow の中にだけ書かれたボタンの字・確認ダイアログの文も guard に渡る（guard が止めれば押さない）。
    await page.evaluate(() => {
      document.body.removeAttribute('data-clicked');
      const del = document.createElement('x-danger');
      del.attachShadow({ mode: 'open' }).innerHTML = '<button style="width:100px;height:50px" id="danger"><x-message></x-message></button>';
      del.shadowRoot!.querySelector('x-message')!.attachShadow({ mode: 'open' }).innerHTML = '<slot>削除</slot>';
      const dlg = document.createElement('x-confirm');
      dlg.attachShadow({ mode: 'open' }).innerHTML = '<div role="dialog"><x-message></x-message><button style="width:100px;height:50px">はい</button></div>';
      dlg.shadowRoot!.querySelector('x-message')!.attachShadow({ mode: 'open' }).innerHTML = '<slot>削除しますか</slot>';
      document.body.append(del, dlg);
    });
    const policy = (_st: unknown) => (target: ActionTarget | null) => (/削除/.test(`${target?.name ?? ''} ${target?.dialog ?? ''}`) ? '止める' : null);
    for (const name of ['削除', 'はい']) {
      const danger = { action: 'click', role: 'button', name, describe: name } as const;
      const r = await drivePage(wc, danger, host, () => false, policy(danger as never));
      assert.equal(r.ok, false, name);
      if (!r.ok) assert.match(r.reason, /止める/, name);
      assert.equal(await page.locator('body').getAttribute('data-clicked'), null, name);
    }
    await page.evaluate(() => { document.querySelector('x-danger')!.remove(); document.querySelector('x-confirm')!.remove(); });
    // 普通のダイアログに中身の無い部品が 1 つあっても、前の読み方の文（「削除しますか」）で止める。
    await page.evaluate(() => {
      const empty = document.createElement('x-empty');
      empty.attachShadow({ mode: 'open' });
      const dlg = document.createElement('div');
      dlg.setAttribute('role', 'dialog');
      dlg.innerHTML = '<span>削</span><span>除</span>しますか<button style="width:100px;height:50px">はい</button>';
      dlg.prepend(empty);
      document.body.append(dlg);
    });
    {
      const yes = { action: 'click', role: 'button', name: 'はい', describe: 'はい' } as const;
      const r = await drivePage(wc, yes, host, () => false, policy(yes as never));
      assert.equal(r.ok, false);
      if (!r.ok) assert.match(r.reason, /止める/);
      assert.equal(await page.locator('body').getAttribute('data-clicked'), null);
    }
    // slot に light の文字を差し込んだボタン（部品の中の button）も、guard つきで押せる。
    await page.evaluate(() => {
      document.querySelector('[role="dialog"]')!.remove();
      const btn = document.createElement('x-slotbtn');
      btn.attachShadow({ mode: 'open' }).innerHTML = '<button style="width:100px;height:50px"><slot></slot></button>';
      btn.innerHTML = '<span>差し込み</span>';
      document.body.append(btn);
    });
    {
      const slotted = { action: 'click', role: 'button', name: '差し込み', describe: '差し込み' } as const;
      assert.deepEqual(await drivePage(wc, slotted, host, () => false, policy(slotted as never)), { ok: true });
      assert.equal(await page.locator('body').getAttribute('data-clicked'), 'yes');
      await page.evaluate(() => { document.body.removeAttribute('data-clicked'); document.querySelector('x-slotbtn')!.remove(); });
    }
    await page.evaluate(() => {
      document.body.removeAttribute('data-clicked');
      customElements.define('x-dialog', class extends HTMLElement {
        connectedCallback() { if (!this.shadowRoot) this.attachShadow({ mode: 'open' }).innerHTML = '<div role="dialog" aria-label="枠"><slot></slot></div>'; }
      });
      document.body.insertAdjacentHTML('beforeend', '<x-dialog><div><span id="note">注意の文</span></div></x-dialog>');
    });
    await page.evaluate(VERIFY_JS);
    await page.evaluate('window.__echoSetVerify("inspect")');
    await page.getByRole('button', { name: '押す', exact: true }).click();
    assert.equal(await page.locator('body').getAttribute('data-clicked'), 'yes');
    assert.equal(recorded.length, 0);
  } finally {
    await browser.close();
  }
});

test('drivePage: upload は隠れたファイルの欄にも上げ、許した所のファイルだけ使う', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { chromium } = await import('playwright');
  const { RECORDER_JS } = await import('@gnosis-echo/core');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-upload-'));
  fs.writeFileSync(path.join(dir, 'a.csv'), 'id\n1\n');
  fs.writeFileSync(path.join(dir, 'b.csv'), 'id\n2\n');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<label>CSV を選ぶ<input type="file" multiple style="display:none"></label><p id="out"></p>');
    await page.evaluate(() => {
      document.querySelector('input')!.addEventListener('change', (e) => {
        document.querySelector('#out')!.textContent = Array.from((e.target as HTMLInputElement).files!).map((f) => `${f.name}:${f.size}`).join(',');
      });
    });
    await page.evaluate(RECORDER_JS);
    const session = await page.context().newCDPSession(page);
    const wc = {
      isDestroyed: () => false,
      isLoading: () => false,
      executeJavaScriptInIsolatedWorld: (_world: number, scripts: { code: string }[]) => page.evaluate(scripts[0].code),
      debugger: { isAttached: () => true, sendCommand: (method: Parameters<typeof session.send>[0], params: never) => session.send(method, params) },
    } as unknown as Parameters<typeof drivePage>[0];
    const allowed = new Set(['code-runs/x/a.csv', 'files/b.csv']);
    const host = {
      baseUrl: 'https://example.test',
      go: async () => {},
      navigate: () => {},
      uploadPath: (ref: string) => (allowed.has(ref) ? { path: path.join(dir, path.basename(ref)) } : { problem: `not allowed: ${ref}` }),
    };
    const ok = await drivePage(wc, { action: 'upload', files: ['code-runs/x/a.csv', 'files/b.csv'], text: 'CSV を選ぶ', describe: '上げる' } as never, host, () => false);
    assert.deepEqual(ok, { ok: true });
    assert.equal(await page.textContent('#out'), 'a.csv:5,b.csv:5');
    const ng = await drivePage(wc, { action: 'upload', file: '/etc/hosts', describe: '上げる' } as never, host, () => false);
    assert.deepEqual(ng, { ok: false, reason: 'not allowed: /etc/hosts' });
    const none = await drivePage(wc, { action: 'upload', file: 'files/b.csv', describe: '上げる' } as never, { ...host, uploadPath: undefined }, () => false);
    assert.equal(none.ok, false);
  } finally {
    await browser.close();
  }
});

test('drivePage: goto は http(s) だけ開く。file: などで手元のファイルを読ませない（#1368）', async () => {
  const { chromium } = await import('playwright');
  const { RECORDER_JS } = await import('@gnosis-echo/core');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<p>start</p>');
    await page.evaluate(RECORDER_JS);
    const session = await page.context().newCDPSession(page);
    const wc = {
      isDestroyed: () => false,
      isLoading: () => false,
      executeJavaScriptInIsolatedWorld: (_world: number, scripts: { code: string }[]) => page.evaluate(scripts[0].code),
      debugger: { isAttached: () => true, sendCommand: (method: Parameters<typeof session.send>[0], params: never) => session.send(method, params) },
    } as unknown as Parameters<typeof drivePage>[0];
    const went: string[] = [];
    const host = { baseUrl: 'https://example.test', go: async (url: string) => void went.push(url), navigate: () => {} };
    for (const path of ['file:///etc/hosts', 'FILE:///Users', 'javascript:alert(1)', 'data:text/html,x', 'chrome://settings', 'view-source:https://example.test/']) {
      const r = await drivePage(wc, { action: 'goto', path, describe: '開く' } as never, host, () => false);
      assert.equal(r.ok, false, path);
    }
    assert.deepEqual(went, [], '開いていない');
    assert.deepEqual(await drivePage(wc, { action: 'goto', path: '/login', describe: '開く' } as never, host, () => false), { ok: true });
    assert.deepEqual(await drivePage(wc, { action: 'goto', url: 'http://127.0.0.1:3000/', describe: '開く' } as never, host, () => false), { ok: true });
    assert.deepEqual(went, ['https://example.test/login', 'http://127.0.0.1:3000/']);
  } finally {
    await browser.close();
  }
});
