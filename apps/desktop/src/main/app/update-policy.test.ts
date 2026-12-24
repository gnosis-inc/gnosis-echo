// `npm test -w @gnosis-echo/desktop`（Node の型ストリップで .ts をそのまま実行する）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHECK_INTERVAL_MS,
  downloadPageUrl,
  feedUrlFromAppUpdateYml,
  installMode,
  isChannelFileMissing,
  isCheckDue,
  updateChannel,
  channelMenuChoices,
} from './update-policy.ts';

const base = { macSigned: false, winPortable: false, linuxAppImage: false };

test('installMode: 未署名の mac はアプリ内更新できないので manual', () => {
  assert.equal(installMode({ ...base, platform: 'darwin' }), 'manual');
  assert.equal(installMode({ ...base, platform: 'darwin', macSigned: true }), 'auto');
});

test('installMode: Windows はインストーラ版だけ auto、portable は manual', () => {
  assert.equal(installMode({ ...base, platform: 'win32' }), 'auto');
  assert.equal(installMode({ ...base, platform: 'win32', winPortable: true }), 'manual');
});

test('installMode: Linux は AppImage だけ auto', () => {
  assert.equal(installMode({ ...base, platform: 'linux' }), 'manual');
  assert.equal(installMode({ ...base, platform: 'linux', linuxAppImage: true }), 'auto');
});

test('isCheckDue: 未確認・間隔経過・時計の巻き戻りは確認する', () => {
  const now = 1_000_000_000_000;
  assert.equal(isCheckDue(undefined, now), true);
  assert.equal(isCheckDue(now - CHECK_INTERVAL_MS, now), true);
  assert.equal(isCheckDue(now - CHECK_INTERVAL_MS + 1, now), false);
  assert.equal(isCheckDue(now + 60_000, now), true);
  assert.equal(isCheckDue(Number.NaN, now), true);
});

test('feedUrlFromAppUpdateYml: generic の url だけを拾う', () => {
  const yml = [
    'provider: generic',
    'url: https://github.com/gnosis-inc/gnosis-echo-releases/releases/latest/download',
    'updaterCacheDirName: gnosis-echo-updater',
  ].join('\n');
  assert.equal(
    feedUrlFromAppUpdateYml(yml),
    'https://github.com/gnosis-inc/gnosis-echo-releases/releases/latest/download',
  );
  assert.equal(feedUrlFromAppUpdateYml("provider: 'generic'\nurl: 'https://example.com/echo'\n"), 'https://example.com/echo');
  // GitHub provider（private repo だとトークン同梱が要る）や壊れた値は「未設定」扱い
  assert.equal(feedUrlFromAppUpdateYml('provider: github\nowner: x\nrepo: y\n'), null);
  assert.equal(feedUrlFromAppUpdateYml('provider: generic\nurl: file:///tmp\n'), null);
  assert.equal(feedUrlFromAppUpdateYml(''), null);
});

test('downloadPageUrl: GitHub のダウンロード URL は Releases ページに変える', () => {
  assert.equal(
    downloadPageUrl('https://github.com/gnosis-inc/gnosis-echo-releases/releases/latest/download'),
    'https://github.com/gnosis-inc/gnosis-echo-releases/releases/latest',
  );
  assert.equal(downloadPageUrl('https://updates.example.com/echo'), 'https://updates.example.com/echo/');
});

test('先行版は設定が rc のときだけ。フィードが無いエラーを見分ける', () => {
  assert.equal(updateChannel('rc'), 'rc');
  assert.equal(updateChannel(undefined), 'latest');
  assert.equal(updateChannel('beta'), 'latest');
  assert.equal(updateChannel('dev'), 'dev');
  // まだ選んでいなければ、開発版を入れた PC は開発版を追う。選んだものはそのまま
  assert.equal(updateChannel(undefined, '0.2.6-dev.20261216'), 'dev');
  assert.equal(updateChannel(undefined, '0.2.5'), 'latest');
  assert.equal(updateChannel('rc', '0.2.6-dev.20261216'), 'rc');
  assert.equal(updateChannel('latest', '0.2.6-dev.20261216'), 'latest');
  // メニューの「受け取る版」: 3 つの並びで、いま見ている種類にだけ印
  assert.deepEqual(
    channelMenuChoices(undefined, '0.2.5').map((c) => [c.channel, c.checked]),
    [
      ['latest', true],
      ['rc', false],
      ['dev', false],
    ],
  );
  assert.deepEqual(channelMenuChoices(undefined, '0.2.6-dev.20261216').filter((c) => c.checked).map((c) => c.channel), ['dev']);
  assert.deepEqual(channelMenuChoices('rc', '0.2.6-dev.20261216').filter((c) => c.checked).map((c) => c.channel), ['rc']);
  assert.equal(isChannelFileMissing(Object.assign(new Error('x'), { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' })), true);
  assert.equal(isChannelFileMissing(new Error('net::ERR_INTERNET_DISCONNECTED')), false);
  assert.equal(isChannelFileMissing(null), false);
});
