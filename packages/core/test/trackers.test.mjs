import test from 'node:test';
import assert from 'node:assert/strict';
import { ProjectConfig, chromeUserAgent, electronRequestKind, gaInternalUrl, markUserAgent, playwrightRequestKind, resolveTrackers, trackerOf } from '../dist/index.js';

test('trackerOf: 計測・広告の送信は止める（送り先の名前）', () => {
  assert.equal(trackerOf('https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC', 'beacon'), 'Google アナリティクス');
  assert.equal(trackerOf('https://analytics.google.com/g/collect?v=2&tid=G-ABC', 'beacon'), 'Google アナリティクス');
  assert.equal(trackerOf('https://googleads.g.doubleclick.net/pagead/viewthroughconversion/123/', 'beacon'), 'Google 広告');
  assert.equal(trackerOf('https://www.google.com/pagead/1p-conversion/123/', 'beacon'), 'Google 広告');
  assert.equal(trackerOf('https://www.facebook.com/tr/?id=1&ev=PageView', 'beacon'), 'Meta');
  assert.equal(trackerOf('https://b97.yahoo.co.jp/pagead/conversion/1', 'beacon'), 'Yahoo! 広告');
  assert.equal(trackerOf('https://analytics.tiktok.com/api/v2/pixel', 'beacon'), 'TikTok');
  assert.equal(trackerOf('https://t.co/i/adsct?txn_id=1', 'beacon'), 'X');
  assert.equal(trackerOf('https://tr.line.me/tag.gif', 'beacon'), 'LINE');
  assert.equal(trackerOf('https://bat.bing.com/action/0', 'beacon'), 'Microsoft 広告');
  assert.equal(trackerOf('https://k.clarity.ms/collect', 'beacon'), 'Microsoft Clarity');
});

test('trackerOf: サーバー側 GTM（自前のドメインの /g/collect?tid=G-…）も止める。同じパスでも GA4 でなければ止めない', () => {
  assert.equal(trackerOf('https://sgtm.example.com/g/collect?v=2&tid=G-XYZ&en=page_view', 'beacon'), 'Google アナリティクス');
  assert.equal(trackerOf('https://app.example.com/g/collect?id=1', 'beacon'), null);
});

test('trackerOf: 画面そのものとタグの本体（スクリプト）は止めない', () => {
  assert.equal(trackerOf('https://www.googletagmanager.com/gtag/js?id=G-ABC', 'asset'), null);
  assert.equal(trackerOf('https://connect.facebook.net/en_US/fbevents.js', 'asset'), null);
  assert.equal(trackerOf('https://www.google-analytics.com/analytics.js', 'asset'), null);
  assert.equal(trackerOf('https://www.facebook.com/tr', 'page'), null);
});

test('trackerOf: 同じホストの普通の画面・似た名前のホストは止めない', () => {
  assert.equal(trackerOf('https://www.facebook.com/groups/1', 'beacon'), null);
  assert.equal(trackerOf('https://www.google.com/search?q=x', 'beacon'), null);
  assert.equal(trackerOf('https://notgoogle-analytics.com/collect', 'beacon'), null);
  assert.equal(trackerOf('https://app.example.com/api/chat', 'beacon'), null);
  assert.equal(trackerOf('https://www.googletagmanager.com/gtm.js?id=GTM-1', 'beacon'), null);
  assert.equal(trackerOf('not a url', 'beacon'), null);
});

test('trackerOf: プロジェクトで足した送り先（ホスト・ホスト＋パスの頭）', () => {
  const extra = ['ma.example.jp', 'https://app.example.com/track'];
  assert.equal(trackerOf('https://cdn.ma.example.jp/beacon', 'beacon', extra), 'ma.example.jp');
  assert.equal(trackerOf('https://app.example.com/track/event', 'beacon', extra), 'https://app.example.com/track');
  assert.equal(trackerOf('https://app.example.com/api', 'beacon', extra), null);
});

test('要求の種類: Electron と Playwright', () => {
  assert.equal(electronRequestKind('mainFrame'), 'page');
  assert.equal(electronRequestKind('subFrame'), 'beacon');
  assert.equal(electronRequestKind('script'), 'asset');
  assert.equal(electronRequestKind('ping'), 'beacon');
  assert.equal(playwrightRequestKind('document', true), 'page');
  assert.equal(playwrightRequestKind('document', false), 'beacon');
  assert.equal(playwrightRequestKind('stylesheet', false), 'asset');
  assert.equal(playwrightRequestKind('fetch', false), 'beacon');
});

test('markUserAgent: 末尾に gnosis-echo/<版> を足す（2 度は足さない）', () => {
  const ua = 'Mozilla/5.0 (Macintosh) Chrome/140 Safari/537.36';
  assert.equal(markUserAgent(ua, '0.3.1'), `${ua} gnosis-echo/0.3.1`);
  assert.equal(markUserAgent(ua), `${ua} gnosis-echo/cli`);
  assert.equal(markUserAgent(`${ua} gnosis-echo/0.3.1`, '0.3.2'), `${ua} gnosis-echo/0.3.1`);
  // dev の Electron の既定 UA（gnosis-echo-dev/…）には足す
  assert.equal(markUserAgent(`${ua} gnosis-echo-dev/0.3.1`, '0.3.1'), `${ua} gnosis-echo-dev/0.3.1 gnosis-echo/0.3.1`);
});

test('markUserAgent: Electron の既定の UA は Chrome と同じ形にしてから名乗る（Google が古いログイン画面を出す #459）', () => {
  const chrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.169 Safari/537.36';
  const packaged = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) gnosis-echo/0.0.1 Chrome/152.0.7977.169 Electron/44.9.3 Safari/537.36';
  const dev = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) gnosis-echo-dev/0.0.1 Chrome/152.0.7977.169 Electron/44.10.0 Safari/537.36';
  assert.equal(chromeUserAgent(packaged), chrome);
  assert.equal(chromeUserAgent(dev), chrome.replace('Macintosh; Intel Mac OS X 10_15_7', 'Windows NT 10.0; Win64; x64'));
  assert.equal(markUserAgent(packaged, '0.0.1'), `${chrome} gnosis-echo/0.0.1`);
  assert.equal(markUserAgent(dev, '0.0.1'), `${dev.replace(/ gnosis-echo-dev\/\S+| Electron\/\S+/g, '')} gnosis-echo/0.0.1`);
  // 一度名乗った UA にもう一度かけても変わらない
  assert.equal(markUserAgent(markUserAgent(packaged, '0.0.1'), '0.0.2'), `${chrome} gnosis-echo/0.0.1`);
  // Electron でない UA（Playwright・端末のふり）は触らない
  assert.equal(chromeUserAgent(chrome), chrome);
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
  assert.equal(chromeUserAgent(iphone), iphone);
});

test('project.yaml: trackers.mode は書かなければ無し（ユーザー設定に従う）', () => {
  const c = ProjectConfig.parse({ name: 't', baseUrl: 'https://example.com' });
  assert.deepEqual(c.trackers, { hosts: [] });
  assert.equal(ProjectConfig.parse({ name: 't', baseUrl: 'https://example.com', trackers: { mode: 'send' } }).trackers.mode, 'send');
});

test('resolveTrackers: プロジェクトの mode が勝つ。無ければユーザー設定、どちらも無ければ止める', () => {
  assert.deepEqual(resolveTrackers(undefined), { mode: 'block', hosts: [] });
  assert.deepEqual(resolveTrackers({ hosts: [] }, 'send'), { mode: 'send', hosts: [] });
  assert.deepEqual(resolveTrackers({ hosts: ['a.example'] }, 'block'), { mode: 'block', hosts: ['a.example'] });
  assert.deepEqual(resolveTrackers({ mode: 'block', hosts: [] }, 'send'), { mode: 'block', hosts: [] });
  assert.deepEqual(resolveTrackers({ mode: 'send', hosts: [] }, 'block'), { mode: 'send', hosts: [] });
  assert.deepEqual(resolveTrackers({ hosts: [] }, 'mark'), { mode: 'mark', hosts: [] });
  assert.deepEqual(resolveTrackers({ mode: 'mark', hosts: [] }, 'block'), { mode: 'mark', hosts: [] });
  // 読めない値は止める
  assert.equal(resolveTrackers(undefined, 'yes').mode, 'block');
});

test('gaInternalUrl: GA4 の送信には tt=internal を末尾に足す（元の問い合わせはそのまま）', () => {
  assert.equal(
    gaInternalUrl('https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC&dt=a%20b&en=page_view'),
    'https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC&dt=a%20b&en=page_view&tt=internal',
  );
  // サーバー側 GTM の自前ドメイン
  assert.equal(gaInternalUrl('https://sgtm.example.com/g/collect?v=2&tid=G-XYZ'), 'https://sgtm.example.com/g/collect?v=2&tid=G-XYZ&tt=internal');
});

test('gaInternalUrl: GA4 でない送信・サイトが自分で tt を付けたものは触らない', () => {
  assert.equal(gaInternalUrl('https://www.google-analytics.com/g/collect?v=2&tid=G-ABC&tt=internal'), null);
  assert.equal(gaInternalUrl('https://www.google-analytics.com/g/collect?v=2&tid=G-ABC&tt=developer'), null);
  assert.equal(gaInternalUrl('https://www.facebook.com/tr/?id=1&ev=PageView'), null);
  assert.equal(gaInternalUrl('https://app.example.com/g/collect?id=1'), null);
  assert.equal(gaInternalUrl('https://www.googletagmanager.com/gtag/js?id=G-ABC'), null);
  assert.equal(gaInternalUrl('not a url'), null);
});
