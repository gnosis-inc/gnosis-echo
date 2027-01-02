// ログインのフォームのページ側（login-form-script）を本物の Chromium で確かめる
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';
import { LOGIN_FORM_JS } from '@gnosis-echo/core';

const ORIGIN = 'http://login.example.test';

async function withPage(html: string, fn: (page: Page) => Promise<void>, path = '/login'): Promise<void> {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><body>${html}</body>` }));
    await page.goto(`${ORIGIN}${path}`);
    await page.evaluate((js) => {
      (window as unknown as { sent: unknown[] }).sent = [];
      (window as unknown as { __echoLoginSubmit: (p: unknown) => void }).__echoLoginSubmit = (p) => (window as unknown as { sent: unknown[] }).sent.push(p);
      (0, eval)(js);
    }, LOGIN_FORM_JS);
    await fn(page);
  } finally {
    await browser.close();
  }
}

const sent = (page: Page) => page.evaluate(() => (window as unknown as { sent: Array<Record<string, string>> }).sent);
const scan = (page: Page) => page.evaluate(() => (window as unknown as { __echoLoginScan: () => Record<string, boolean> }).__echoLoginScan());
const fill = (page: Page, kind: string, value: Record<string, string>, origin = ORIGIN) =>
  page.evaluate(([k, v, o]) => (window as unknown as { __echoLoginFill: (k: unknown, v: unknown, o: unknown) => string }).__echoLoginFill(k, v, o), [kind, value, origin] as const);
const press = (page: Page, kind: string) => page.evaluate((k) => (window as unknown as { __echoLoginPress: (k: string) => string }).__echoLoginPress(k), kind);

const LOGIN_FORM = `
  <input type="search" aria-label="サイト内検索" id="q">
  <form onsubmit="event.preventDefault(); document.body.dataset.sent = [this.mail.value, this.pw.value].join('/')">
    <input type="text" name="mail" aria-label="メールアドレス">
    <input type="password" name="pw" aria-label="パスワード">
    <button>ログイン</button>
  </form>`;

test('人が送ったログイン: フォームのユーザー名とパスワードだけを渡す（フォームの外の欄の値は渡さない）', async () => {
  await withPage(LOGIN_FORM, async (page) => {
    await page.fill('#q', 'search words');
    await page.fill('[name=mail]', 'a@example.test');
    await page.fill('[name=pw]', 'pw-1');
    await page.click('button');
    assert.deepEqual(await sent(page), [{ kind: 'login', url: `${ORIGIN}/login`, password: 'pw-1', username: 'a@example.test' }]);
  });
});

test('Enter で送っても 1 回だけ渡す', async () => {
  await withPage(LOGIN_FORM, async (page) => {
    await page.fill('[name=mail]', 'a@example.test');
    await page.fill('[name=pw]', 'pw-1');
    await page.press('[name=pw]', 'Enter');
    assert.equal((await sent(page)).length, 1);
  });
});

test('新規登録（パスワード欄が 2 つ・new-password・登録の URL）は渡さない', async () => {
  await withPage(`<form onsubmit="event.preventDefault()"><input name="mail"><input type="password" id="a"><input type="password" id="b"><button>登録</button></form>`, async (page) => {
    await page.fill('[name=mail]', 'a@example.test');
    await page.fill('#a', 'pw-1');
    await page.fill('#b', 'pw-1');
    await page.click('button');
    assert.deepEqual(await sent(page), []);
    assert.equal((await scan(page)).signup, true);
  });
  await withPage(`<form onsubmit="event.preventDefault()"><input name="mail"><input type="password" autocomplete="new-password"><button>続ける</button></form>`, async (page) => {
    await page.fill('[name=mail]', 'a@example.test');
    await page.fill('[type=password]', 'pw-1');
    await page.click('button');
    assert.deepEqual(await sent(page), []);
  });
  await withPage(LOGIN_FORM, async (page) => {
    await page.fill('[name=mail]', 'a@example.test');
    await page.fill('[name=pw]', 'pw-1');
    await page.click('button');
    assert.deepEqual(await sent(page), []);
  }, '/signup');
});

test('ユーザー名だけの画面: autocomplete で名乗る欄は強い見立て、名乗らない 1 つの欄は弱い見立て。ユーザー名だけ渡す', async () => {
  await withPage(`<form onsubmit="event.preventDefault()"><input type="email" autocomplete="username webauthn" id="u"><button>次へ</button></form>`, async (page) => {
    assert.deepEqual(await scan(page), { pw: false, pwHidden: false, pwEmpty: false, signup: false, user: true, userWeak: false, code: false });
    await page.fill('#u', 'a@example.test');
    await page.click('button');
    assert.deepEqual(await sent(page), [{ kind: 'user', url: `${ORIGIN}/login`, username: 'a@example.test' }]);
  });
  await withPage(`<form onsubmit="event.preventDefault()"><input type="email" id="news"><button>購読</button></form>`, async (page) => {
    assert.equal((await scan(page)).user, false);
    assert.equal((await scan(page)).userWeak, true);
  });
});

test('ユーザー名だけの画面に隠しのパスワード欄がある（Clerk のメールアドレスの画面）: 人が送ったユーザー名を渡す。入れるときは今までどおりユーザー名とパスワードを一度に', async () => {
  // Clerk のサインインの最初の画面と同じ形: 見えるメールアドレスの欄と、パスワード管理ソフト向けの隠しのパスワード欄・送信のボタン
  const CLERK = `<form onsubmit="event.preventDefault(); document.body.dataset.sent = this.identifier.value + '/' + this.password.value">
    <input name="identifier" id="identifier-field" type="text" autocomplete="email">
    <div aria-hidden="true" style="position:absolute;opacity:0;pointer-events:none"><input name="password" id="password-field" type="password" tabindex="-1"></div>
    <button type="submit" aria-hidden="true" tabindex="-1" style="width:0;height:0;padding:0;border:0"></button>
    <button type="submit" id="go">Continue</button>
  </form>`;
  await withPage(CLERK, async (page) => {
    await page.fill('#identifier-field', 'a@example.test');
    await page.click('#go');
    assert.deepEqual(await sent(page), [{ kind: 'user', url: `${ORIGIN}/login`, username: 'a@example.test' }]);
  });
  await withPage(CLERK, async (page) => {
    // 保存したログインを入れるとき: 隠しの欄にもパスワードを入れて送る（Clerk はメールアドレスとパスワードを一度に受け取る）
    // 隠しの欄だけのパスワード欄はそう印を付け、ユーザー名の欄も見立てる（保存にユーザー名が無ければ、ここで人を待つ）
    assert.deepEqual(await scan(page), { pw: true, pwHidden: true, pwEmpty: true, signup: false, user: false, userWeak: true, code: false });
    assert.equal(await fill(page, 'login', { username: 'a@example.test', password: 'pw-1' }), 'ok');
    assert.equal(await press(page, 'login'), 'ok');
    assert.equal(await page.evaluate(() => document.body.dataset.sent), 'a@example.test/pw-1');
  });
  // 見えるパスワード欄があるログインのフォームは、ユーザー名だけとしては渡さない（値の無いパスワード欄で送っても渡さない）
  await withPage(`<form onsubmit="event.preventDefault()"><input name="mail" id="m"><input type="password"><button>ログイン</button></form>`, async (page) => {
    await page.fill('#m', 'a@example.test');
    await page.click('button');
    assert.deepEqual(await sent(page), []);
  });
});

test('入れる: origin が違えば入れない。同じなら入れて送る。欄が無効の間は待つ', async () => {
  await withPage(LOGIN_FORM, async (page) => {
    assert.equal(await fill(page, 'login', { username: 'a@example.test', password: 'pw-1' }, 'https://evil.example.test'), 'origin');
    assert.equal(await page.inputValue('[name=pw]'), '');
    assert.equal(await fill(page, 'login', { username: 'a@example.test', password: 'pw-1' }), 'ok');
    assert.equal(await page.inputValue('#q'), '', 'フォームの外の欄には入れない');
    assert.equal(await press(page, 'login'), 'ok');
    assert.equal(await page.evaluate(() => document.body.dataset.sent), 'a@example.test/pw-1');
    // echo が入れて送ったものは人の送信として拾わない（本物の操作ではない）
    assert.deepEqual(await sent(page), []);
  });
  await withPage(`<form><input name="mail" disabled><input type="password" disabled><button disabled>ログイン中...</button></form>`, async (page) => {
    assert.equal(await fill(page, 'login', { username: 'a', password: 'b' }), 'wait');
  });
  await withPage(`<form onsubmit="event.preventDefault()"><input name="mail"><input type="password"><button disabled>ログイン</button></form>`, async (page) => {
    assert.equal(await fill(page, 'login', { username: 'a', password: 'b' }), 'ok');
    assert.equal(await press(page, 'login'), 'wait', '送信のボタンが無効の間は押さない');
  });
});

test('2 段階認証のコード: 1 つの欄・1 桁ずつの欄の組。人の送信としては渡さない', async () => {
  await withPage(`<form onsubmit="event.preventDefault()"><input autocomplete="one-time-code" id="c"><button>認証する</button></form>`, async (page) => {
    assert.deepEqual(await scan(page), { pw: false, pwHidden: false, pwEmpty: false, signup: false, user: false, userWeak: false, code: true });
    assert.equal(await fill(page, 'code', { code: '123456' }), 'ok');
    assert.equal(await page.inputValue('#c'), '123456');
    await page.click('button');
    assert.deepEqual(await sent(page), []);
  });
  const boxes = Array.from({ length: 6 }, (_, i) => `<input maxlength="1" id="b${i}">`).join('');
  await withPage(`<form onsubmit="event.preventDefault()"><div>${boxes}</div><button>認証する</button></form>`, async (page) => {
    assert.equal((await scan(page)).code, true);
    assert.equal(await fill(page, 'code', { code: '1234' }), 'mismatch', '欄の数とコードの桁が違えば入れない');
    assert.equal(await fill(page, 'code', { code: '918273' }), 'ok');
    const values = await page.evaluate(() => Array.from(document.querySelectorAll('input')).map((x) => x.value).join(''));
    assert.equal(values, '918273');
    // 人が 1 桁ずつ打っても、コードは値として渡さない
    await page.fill('#b0', '5');
    await page.click('button');
    assert.deepEqual(await sent(page), []);
  });
});

test('autocomplete="one-time-code" を付けた検索欄はコードの欄と見ない（管理画面の一覧の検索でログインを試みない）', async () => {
  await withPage(`<meta charset="utf-8"><input type="text" autocomplete="one-time-code" placeholder="メールアドレス・表示名で検索..." id="q">`, async (page) => {
    const s = await scan(page);
    assert.equal(s.code, false);
    assert.equal(s.user, false);
    assert.equal(await fill(page, 'code', { code: '123456' }), 'none');
  }, '/admin');
});
