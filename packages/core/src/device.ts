/**
 * 端末 = 「どの画面で開くか」。PC（project.yaml の viewport の大きさ）と、スマホ・タブレット。
 * プロジェクトは使える端末を並べ（project.yaml の devices。先頭が主の端末）、テストは流す端末（テストの devices。無ければ主の端末）ごとに走る。
 * テストの節は on で端末を決められる（PC で投稿 → スマホで見る、のように端末をまたぐ）。
 * スマホ・タブレットは Playwright の端末定義（devices）から、画面の大きさ・名乗り（userAgent）・
 * タッチの有無を写したもの。core は Playwright に依らないので、使う機種だけここに持つ。
 *
 * 画面の密度（deviceScaleFactor）は持たない。密度は使う側が決める（実行の録画・スクショは 1、
 * 人に映す画面は高密度）。レイアウト（CSS px の大きさ）は密度で変わらないので、見え方は同じ。
 */
export const DEVICES = {
  'iPhone 15': {
    platform: 'iOS',
    viewport: { width: 393, height: 659 },
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  },
  'iPhone 15 Pro Max': {
    platform: 'iOS',
    viewport: { width: 430, height: 739 },
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  },
  'iPhone SE': {
    platform: 'iOS',
    viewport: { width: 375, height: 667 },
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  },
  'Pixel 7': {
    platform: 'Android',
    viewport: { width: 412, height: 839 },
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  },
  'Galaxy S24': {
    platform: 'Android',
    viewport: { width: 360, height: 780 },
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; SM-S921U) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  },
  'iPad Mini': {
    platform: 'iOS',
    viewport: { width: 768, height: 1024 },
    userAgent:
      'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  },
} as const satisfies Record<string, { viewport: { width: number; height: number }; userAgent: string; platform: 'iOS' | 'Android' }>;

export type DeviceName = keyof typeof DEVICES;
export const DEVICE_NAMES = Object.keys(DEVICES) as [DeviceName, ...DeviceName[]];

/** 端末の名前。pc = PC（project.yaml の viewport の大きさ） */
export type Device = 'pc' | DeviceName;
export const DEVICE_IDS = ['pc', ...DEVICE_NAMES] as [Device, ...Device[]];
export const PC: Device = 'pc';

export function isDeviceName(name: unknown): name is DeviceName {
  return typeof name === 'string' && Object.hasOwn(DEVICES, name);
}

export function isDevice(name: unknown): name is Device {
  return name === PC || isDeviceName(name);
}

/** 画面に出す端末の名前 */
export function deviceLabel(device: Device): string {
  return device === PC ? 'PC' : device;
}

/**
 * 実行の 1 件（テスト × 端末）の名前。結果の置き場・記録・画面の行の鍵になる。
 * PC と、端末に依らないテスト（全部の節が on で端末を決めている）はテストの id のまま（端末を入れる前の結果と続く）
 */
export function runItemKey(test: string, device: Device | undefined): string {
  return device && device !== PC ? `${test}@${device}` : test;
}

/** runItemKey の逆。@ の後ろが端末の名前でなければ、全体をテストの id とみなす */
export function parseRunItemKey(key: string): { test: string; device?: Device } {
  const at = key.indexOf('@');
  if (at < 0) return { test: key };
  const device = key.slice(at + 1);
  return isDeviceName(device) ? { test: key.slice(0, at), device } : { test: key };
}

/** ブラウザを開くときの画面の設定。device は開く端末（無ければ PC） */
type ScreenConfig = {
  browser: 'chromium' | 'firefox' | 'webkit';
  viewport: { width: number; height: number };
  device?: Device;
};

/** この設定で開く画面の大きさ。端末があればその大きさ、PC なら viewport */
export function screenSize(config: ScreenConfig): { width: number; height: number } {
  return isDeviceName(config.device) ? { ...DEVICES[config.device].viewport } : config.viewport;
}

/**
 * ブラウザのコンテキストに渡す画面の指定（大きさ・名乗り・スマホ扱い・タッチ）。
 * firefox はスマホ扱い（isMobile）を受け付けないので、大きさと名乗りとタッチだけにする。
 */
export function contextScreen(config: ScreenConfig): {
  viewport: { width: number; height: number };
  userAgent?: string;
  isMobile?: boolean;
  hasTouch?: boolean;
} {
  if (!isDeviceName(config.device)) return { viewport: config.viewport };
  const d = DEVICES[config.device];
  return {
    viewport: { ...d.viewport },
    userAgent: d.userAgent,
    ...(config.browser === 'firefox' ? {} : { isMobile: true }),
    hasTouch: true,
  };
}
