import type { WebContents } from 'electron';
import { DEVICES, type DeviceName } from '@gnosis-echo/core';

type Tab = Pick<WebContents, 'isDestroyed'> & {
  debugger: Pick<WebContents['debugger'], 'sendCommand'>;
};
const touchTabs = new WeakSet<Tab>();
const TOUCH = { enabled: true, maxTouchPoints: 1 };

/** PC の名乗りに添える情報（sec-ch-ua など）。渡さないと navigator.userAgentData.brands が空になる。brands は省くと Chromium の既定が入る */
export function desktopMetadata(platform: string = process.platform, arch: string = process.arch) {
  return {
    mobile: false,
    platform: platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : 'Linux',
    platformVersion: '',
    architecture: arch.startsWith('arm') ? 'arm' : 'x86',
    model: '',
  };
}

/**
 * 言語を変える・解除するときも端末の名乗りを残す。PC の解除は Chromium の既定に戻す。
 * popup = ページが開いた別窓。移動を始めるのが Chromium なので setUserAgent の名乗りが使われず、既定に戻すと
 * `Electron/` 入りの UA で要求が出る（Google が古いログイン画面を出す）。別窓ではいつも名乗りを渡す
 */
export function deviceUserAgent(userAgent: string, device?: DeviceName, locale?: string, popup = false) {
  const base = locale?.split('-')[0];
  return {
    userAgent: device || locale || popup ? userAgent : '',
    ...(locale ? { acceptLanguage: base && base !== locale ? `${locale},${base}` : locale } : {}),
    ...(device ? {
      userAgentMetadata: {
        mobile: true,
        platform: DEVICES[device].platform,
        // ランナーの Playwright と同じ値。navigator.platform は変更しない。
        platformVersion: /(?:Android |(?:iPhone |CPU )OS )(\d+(?:[._]\d+)*)/.exec(userAgent)?.[1] ?? '',
        architecture: 'arm',
        model: '',
      },
    } : popup ? { userAgentMetadata: desktopMetadata() } : {}),
  };
}

export async function emulateTouch(tab: Tab): Promise<void> {
  await tab.debugger.sendCommand('Emulation.setTouchEmulationEnabled', TOUCH);
  touchTabs.add(tab);
}

/** Chromium は領域の撮影で maxTouchPoints を 0 に戻す。返事の前に設定を戻す（Playwright と同じ）。 */
export async function deviceCommand(tab: Tab, method: string, params: Record<string, unknown>, sessionId?: string): Promise<unknown> {
  try {
    return await tab.debugger.sendCommand(method, params, sessionId);
  } finally {
    if (method === 'Page.captureScreenshot' && touchTabs.has(tab) && !tab.isDestroyed()) {
      await tab.debugger.sendCommand('Emulation.setTouchEmulationEnabled', TOUCH);
    }
  }
}
