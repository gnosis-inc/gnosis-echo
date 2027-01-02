import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSetupPage, linkFromPage, setupScript } from './setup-page.ts';

test('isSetupPage: 自社のサイトの /start/ だけ（日英）', () => {
  for (const u of ['https://gnosis-echo.com/start/', 'https://gnosis-echo.com/en/start/?x=1#a']) assert.equal(isSetupPage(u), true, u);
  for (const u of ['https://gnosis-echo.com/', 'https://gnosis-echo.com/try/', 'http://gnosis-echo.com/start/', 'https://gnosis-echo.com.example.com/start/', 'https://example.com/start/', 'about:blank', '']) assert.equal(isSetupPage(u), false, u);
});

test('setupScript: 知らせるのは真偽 3 つだけ', () => {
  const got: unknown[] = [];
  class CustomEvent {
    type: string;
    detail: unknown;
    constructor(type: string, init: { detail: unknown }) {
      this.type = type;
      this.detail = init.detail;
    }
  }
  const window = { dispatchEvent: (e: CustomEvent) => got.push([e.type, e.detail]) };
  const status = { repo: true, ai: false, account: 'a@example.com' as unknown as boolean, token: 'x' };
  new Function('window', 'CustomEvent', setupScript(status))(window, CustomEvent);
  assert.deepEqual(got, [['echo:setup', { repo: true, ai: false, account: false }]]);
});

test('linkFromPage: 自社のページのリンクだけを、この echo で受ける', () => {
  assert.equal(linkFromPage('https://gnosis-echo.com/start/', 'gnosis-echo://setup/ai'), 'setup/ai');
  assert.equal(linkFromPage('https://gnosis-echo.com/joined/', 'gnosis-echo://workspaces'), 'workspaces');
  assert.equal(linkFromPage('https://example.com/start/', 'gnosis-echo://setup/ai'), null);
  assert.equal(linkFromPage('https://gnosis-echo.com/start/', 'gnosis-echo://auth/callback?code=c'), null);
  assert.equal(linkFromPage('https://gnosis-echo.com/start/', 'https://example.com/'), null);
  assert.equal(linkFromPage('', 'gnosis-echo://setup/ai'), null);
});
