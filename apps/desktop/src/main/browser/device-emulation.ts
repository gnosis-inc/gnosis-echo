import type { WebContents } from 'electron';
import { DEVICES, type DeviceName } from '@gnosis-echo/core';

type Tab = Pick<WebContents, 'isDestroyed'> & {
  debugger: Pick<WebContents['debugger'], 'sendCommand'>;
};
const touchTabs = new WeakSet<Tab>();
const TOUCH = { enabled: true, maxTouchPoints: 1 };

/** 言語を変える・解除するときも端末の名乗りを残す。PC の解除は Chromium の既定に戻す。 */
export function deviceUserAgent(userAgent: string, device?: DeviceName, locale?: string) {
  const base = locale?.split('-')[0];
  return {
    userAgent: device || locale ? userAgent : '',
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
    } : {}),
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
