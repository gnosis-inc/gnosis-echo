// ログインのメールのコードを受信口から取って入れる（#845）を、本物の Chromium の画面で確かめる。受信口は偽物（読む関数を差し替える）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WebContents } from 'electron';
import { chromium, type Page } from 'playwright';
import { echoMailGrants, setMailCodeLink, useMemoryKeyring, type Inbox, type InboxMessage } from '@gnosis-echo/core';
import { LOGIN_FORM_JS } from '@gnosis-echo/core';
import { runLoginFlow } from './login-autofill.ts';
import { inboxUsableFor, mailCodeAllowed, mailCodeSourceFor, withMailCodeLock } from './mail-code-login.ts';

const ORIGIN = 'https://id.example.test';
const PIT: Inbox = { id: 'dev-mail', kind: 'mailpit', url: 'http://127.0.0.1:8025' };

/** 画面: /password → /mfa（1 桁ずつ）→ /home。パスワードを送るとコードのメールが「届く」。違うコードなら /mfa のまま */
async function withSite(fn: (wc: WebContents, site: { screen: string; mail: InboxMessage[]; issue: (to: string) => void; code: string }) => Promise<void>, start = '/password'): Promise<void> {
  const browser = await chromium.launch({ headless: true });
  const site = {
    screen: start,
    mail: [] as InboxMessage[],
    code: '482913',
    issue(to: string) {
      site.mail.unshift({ from: 'noreply@id.example.test', to, subject: 'ログインの確認', at: new Date(), text: `認証コードは ${site.code} です` });
    },
  };
  const PAGES: Record<string, string> = {
    '/password': `<form method="get" action="/check"><input type="email" name="u" autocomplete="username"><input type="password" name="p"><button>ログイン</button></form>`,
    '/mfa': `<form method="get" action="/verify"><div>${Array.from({ length: 6 }, (_, i) => `<input maxlength="1" name="c${i}">`).join('')}</div><button>認証する</button></form>`,
    '/home': `<h1>ようこそ</h1>`,
  };
  try {
    const page: Page = await browser.newPage();
    const serve = (route: Parameters<Parameters<Page['route']>[1]>[0], name: string) => {
      site.screen = name;
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><body>${PAGES[name] ?? ''}</body>` });
    };
    await page.route(`${ORIGIN}/**`, (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === '/check') {
        if (u.searchParams.get('p') !== 'pw-1') return serve(route, '/password');
        site.issue(u.searchParams.get('u') ?? '');
        return serve(route, '/mfa');
      }
      if (u.pathname === '/verify') {
        const code = Array.from({ length: 6 }, (_, i) => u.searchParams.get(`c${i}`) ?? '').join('');
        return serve(route, code === site.code ? '/home' : '/mfa');
      }
      return serve(route, u.pathname);
    });
    await page.addInitScript(LOGIN_FORM_JS);
    await page.goto(`${ORIGIN}${start}`);
    const wc = {
      isDestroyed: () => page.isClosed(),
      isLoading: () => false,
      getURL: () => page.url(),
      executeJavaScriptInIsolatedWorld: async (_world: number, scripts: Array<{ code: string }>) => {
        try {
          return await page.evaluate(scripts[0].code);
        } catch {
          return null;
        }
      },
    } as unknown as WebContents;
    await fn(wc, site);
  } finally {
    await browser.close();
  }
}

const linked = (user: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-mail-login-'));
  setMailCodeLink(dir, { origin: ORIGIN, user, inbox: PIT });
  return dir;
};

const source = (dir: string, user: string, mail: () => InboxMessage[], resumeFrom?: number) =>
  mailCodeSourceFor({ dir, root: dir, inboxes: [PIT], origin: ORIGIN, user, resumeFrom, read: () => async (since) => mail().filter((m) => m.at >= since), waitMs: 3_000, pollMs: 50 });

const flow = (user: string, mailCode: Awaited<ReturnType<typeof source>>, site: { screen: string }, password?: string) => ({
  origin: ORIGIN,
  codeOrigins: [],
  fill: { username: user, ...(password ? { password } : {}) },
  weakUser: () => true,
  onLogin: async () => site.screen !== '/home',
  mailCode: mailCode && 'source' in mailCode ? mailCode.source : null,
});

test('パスワードを送った後に届いたメールのコードを、人の手なしで入れて通る（前から受信口にあったコードは使わない）', async () => {
  const user = 'qa1@example.test';
  const dir = linked(user);
  await withSite(async (wc, site) => {
    site.mail.push({ from: 'noreply@id.example.test', to: user, subject: '前のログイン', at: new Date(), text: '認証コードは 111111 です' });
    const src = await source(dir, user, () => site.mail);
    assert.ok(src && 'source' in src);
    const r = await runLoginFlow(() => wc, flow(user, src, site, 'pw-1'), () => false);
    assert.deepEqual(r, { kind: 'done' });
    assert.equal(site.screen, '/home');
  });
});

test('ほかのログイン ID 宛てのコードは入れず、人に渡して理由を言う', async () => {
  const user = 'qa2@example.test';
  const dir = linked(user);
  await withSite(async (wc, site) => {
    const src = await source(dir, user, () => site.mail.map((m) => ({ ...m, to: 'someone-else@example.test' })));
    const r = await runLoginFlow(() => wc, flow(user, src, site, 'pw-1'), () => false);
    assert.equal(r.kind, 'handed');
    assert.match(r.kind === 'handed' ? (r.why ?? '') : '', /届きませんでした/);
    assert.equal(site.screen, '/mfa');
  });
});

test('入れたコードが通らなければ入れ直さず人に渡し、次からもメールでは入れない', async () => {
  const user = 'qa3@example.test';
  const dir = linked(user);
  await withSite(async (wc, site) => {
    const src = await source(dir, user, () => site.mail.map((m) => ({ ...m, text: '認証コードは 999999 です' })));
    const r = await runLoginFlow(() => wc, flow(user, src, site, 'pw-1'), () => false);
    assert.equal(r.kind, 'handed');
    assert.match(r.kind === 'handed' ? (r.why ?? '') : '', /通りませんでした/);
    const again = await source(dir, user, () => site.mail);
    assert.ok(again && 'reason' in again && again.reason === 'held');
  });
});

test('止まったコードの画面から続ける: 既に届いているコードを拾い、パスワードは送り直さない', async () => {
  const user = 'qa4@example.test';
  const dir = linked(user);
  await withSite(async (wc, site) => {
    const startedAt = Date.now() - 10_000;
    site.issue(user);
    const src = await source(dir, user, () => site.mail, startedAt);
    const r = await runLoginFlow(() => wc, flow(user, src, site), () => false);
    assert.deepEqual(r, { kind: 'done' });
    assert.equal(site.screen, '/home');
  }, '/mfa');
});

test('受信口の設定が変わった・ID がメールアドレスでない・開かせないサイト・http は使わない', async () => {
  const user = 'qa5@example.test';
  const dir = linked(user);
  const changed = await mailCodeSourceFor({ dir, root: dir, inboxes: [{ ...PIT, url: 'http://evil.example:8025' }], origin: ORIGIN, user });
  assert.ok(changed && 'reason' in changed && changed.reason === 'changed');
  assert.equal(mailCodeAllowed(ORIGIN, 'qa-user'), false);
  assert.equal(mailCodeAllowed('http://app.example.test', user), false);
  assert.equal(mailCodeAllowed('http://localhost:3000', user), true);
});

test('同じサイト × ID のログインは順番に流れる', async () => {
  const order: string[] = [];
  const one = (name: string, ms: number) =>
    withMailCodeLock(ORIGIN, 'QA@example.test', async () => {
      order.push(`${name}:start`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`${name}:end`);
    });
  await Promise.all([one('a', 60), one('b', 10), withMailCodeLock(ORIGIN, 'other@example.test', async () => void order.push('other'))]);
  assert.deepEqual(order.filter((x) => x !== 'other'), ['a:start', 'a:end', 'b:start', 'b:end']);
  assert.ok(order.indexOf('other') < order.indexOf('a:end'));
});

test('echo-mail は、人がこの端末で接続してそのサイトを許可したときだけコードに使う', () => {
  useMemoryKeyring();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-mail-code-'));
  const inbox = { id: 'echo', kind: 'echo-mail', workspace: 'org_team' } as const;
  assert.equal(inboxUsableFor(inbox, ORIGIN, root), 'reconnect');
  echoMailGrants.connect(inbox, root, ['https://other.example.test']);
  assert.equal(inboxUsableFor(inbox, ORIGIN, root), 'reconnect');
  echoMailGrants.connect(inbox, root, [ORIGIN]);
  assert.equal(inboxUsableFor(inbox, ORIGIN, root), 'ok');
  // ワークスペースが書き換わったら使わない
  assert.equal(inboxUsableFor({ ...inbox, workspace: 'org_other' }, ORIGIN, root), 'reconnect');
  echoMailGrants.disconnect(inbox, root);
});
