// 窓の拡大率（setZoomFactor）を変えたアプリのスクショ。縮めても余白が付かず、広げても端が切れないこと。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import { appKeychainArgs } from '@gnosis-echo/core';
import { shootAppPage } from '../dist/drivers/app-views.js';
import { resolveElectronBin } from '../dist/drivers/electron.js';

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), 'electron-app');

const skip = (() => {
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return '画面が無い';
  try {
    resolveElectronBin(app, app);
    return false;
  } catch {
    return 'Electron の本体が無い';
  }
})();

test('拡大率を変えた窓のスクショは、どの拡大率でも窓と同じ大きさ', { skip }, async () => {
  const electron = await _electron.launch({ executablePath: resolveElectronBin(app, app), args: [app, ...appKeychainArgs(process.platform), ...(process.platform === 'linux' ? ['--no-sandbox'] : [])] });
  try {
    const page = await electron.firstWindow();
    const size = async () => {
      const shot = await shootAppPage(page);
      assert.ok(shot, '撮れた');
      return electron.evaluate(({ nativeImage }, b) => nativeImage.createFromBuffer(Buffer.from(b, 'base64')).getSize(), shot);
    };
    const usual = await size();
    for (const zoom of [0.75, 1.5]) {
      const before = await page.evaluate(() => window.innerWidth);
      await electron.evaluate(({ BrowserWindow }, z) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(z), zoom);
      await page.waitForFunction((w) => window.innerWidth !== w, before);
      assert.deepEqual(await size(), usual, `${zoom} 倍`);
    }
  } finally {
    await electron.close();
  }
});
