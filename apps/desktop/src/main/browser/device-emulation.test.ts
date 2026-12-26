import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEVICES, DEVICE_NAMES } from '@gnosis-echo/core';
import { desktopMetadata, deviceCommand, deviceUserAgent, emulateTouch } from './device-emulation.ts';

function tab() {
  const calls: Array<[string, Record<string, unknown> | undefined, string | undefined]> = [];
  let destroyed = false;
  let fail = false;
  return {
    calls,
    destroy: () => { destroyed = true; },
    failShot: () => { fail = true; },
    isDestroyed: () => destroyed,
    debugger: {
      sendCommand: async (method: string, params?: Record<string, unknown>, sessionId?: string) => {
        calls.push([method, params, sessionId]);
        if (fail && method === 'Page.captureScreenshot') throw new Error('shot failed');
        return { data: 'image' };
      },
    },
  };
}

test('全端末でランナーと同じ mobile・platform を返し、navigator.platform は上書きしない', () => {
  for (const name of DEVICE_NAMES) {
    const params = deviceUserAgent(DEVICES[name].userAgent, name);
    assert.equal(params.userAgent, DEVICES[name].userAgent);
    assert.deepEqual(params.userAgentMetadata, {
      mobile: true, platform: name.startsWith('iP') ? 'iOS' : 'Android',
      platformVersion: name.startsWith('iP') ? '17_5' : '14', architecture: 'arm', model: '',
    });
    assert.equal('platform' in params, false);
  }
});

test('言語の変更・解除でも端末情報を失わず、PC の解除は既定に戻す', () => {
  const ua = `${DEVICES['iPhone 15'].userAgent} gnosis-echo/0.0.1`;
  const initial = deviceUserAgent(ua, 'iPhone 15');
  const changed = deviceUserAgent(ua, 'iPhone 15', 'ja-JP');
  assert.equal(changed.acceptLanguage, 'ja-JP,ja');
  assert.equal(changed.userAgent, ua);
  assert.deepEqual(changed.userAgentMetadata, initial.userAgentMetadata);
  assert.deepEqual(deviceUserAgent(ua, 'iPhone 15', undefined), initial);
  assert.deepEqual(deviceUserAgent('desktop', undefined, 'en'), { userAgent: 'desktop', acceptLanguage: 'en' });
  assert.deepEqual(deviceUserAgent('desktop'), { userAgent: '' });
});

test('別窓では、条件を解除しても既定（Electron の名乗り）に戻さない', () => {
  assert.deepEqual(deviceUserAgent('desktop', undefined, undefined, true), { userAgent: 'desktop', userAgentMetadata: desktopMetadata() });
  const ua = DEVICES['iPhone 15'].userAgent;
  assert.deepEqual(deviceUserAgent(ua, 'iPhone 15', undefined, true), deviceUserAgent(ua, 'iPhone 15'));
  assert.equal(desktopMetadata('darwin', 'arm64').platform, 'macOS');
  assert.equal(desktopMetadata('win32', 'x64').architecture, 'x86');
});

test('端末の撮影は子セッションにも届き、返事より先に持ち主からタッチを戻す', async () => {
  const wc = tab();
  await emulateTouch(wc);
  wc.calls.length = 0;
  assert.deepEqual(await deviceCommand(wc, 'Page.captureScreenshot', { clip: { x: 0, y: 0, width: 100, height: 100, scale: 1 } }, 'child'), { data: 'image' });
  assert.equal(wc.calls[0][2], 'child');
  assert.deepEqual(wc.calls[1], ['Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 }, undefined]);
  wc.failShot();
  await assert.rejects(deviceCommand(wc, 'Page.captureScreenshot', {}), /shot failed/);
  assert.equal(wc.calls.at(-1)?.[0], 'Emulation.setTouchEmulationEnabled');
});

test('PC・撮影以外の命令・閉じた端末にはタッチ設定を足さない', async () => {
  const pc = tab();
  await deviceCommand(pc, 'Page.captureScreenshot', {});
  assert.equal(pc.calls.length, 1);
  const wc = tab();
  await emulateTouch(wc);
  wc.calls.length = 0;
  await deviceCommand(wc, 'Runtime.evaluate', {});
  assert.equal(wc.calls.length, 1);
  wc.destroy();
  await deviceCommand(wc, 'Page.captureScreenshot', {});
  assert.equal(wc.calls.length, 2);
});
