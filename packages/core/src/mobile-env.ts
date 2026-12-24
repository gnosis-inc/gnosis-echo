/**
 * この PC で Android のアプリを試せるかの確認（#1005 段 1）。足りないものは名前と入れ方を返すだけで、何も入れない。
 * ファイルの有無とコマンドの実行は呼び手から受け取る（テストで差し替える。CLI の mobile doctor とアプリの「アプリ」の画面で同じ判定を使う）。
 */
import path from 'node:path';
import { t } from './i18n';

export type MobileEnvDeps = {
  env: Record<string, string | undefined>;
  home: string;
  platform: NodeJS.Platform;
  /** PC の node の版（`node --version`。無ければ空）。Appium を入れて動かす node */
  nodeVersion: string;
  exists: (file: string) => boolean;
  /** コマンドを流して標準出力を返す。動かなければ null */
  run: (file: string, args: string[]) => string | null;
};

export type MobileEnvItem = {
  id: 'node' | 'sdk' | 'adb' | 'emulator' | 'avd' | 'device';
  ok: boolean;
  /** 見つかったもの（場所はホームを ~ にする） */
  detail: string;
  /** 足りないときの入れ方 */
  fix?: string;
  /** 無くても試せる（つないだ端末は、エミュレータを起動すれば要らない） */
  optional?: boolean;
};

export type MobileEnvReport = {
  /** 欠かせないものが全部そろった */
  ready: boolean;
  /** 見つけた SDK の場所（無ければ省く） */
  sdk?: string;
  /** 作ってある仮想の端末の名前 */
  avds: string[];
  /** つながっている端末（起動中のエミュレータを含む）の名前 */
  devices: string[];
  items: MobileEnvItem[];
};

/** Appium 3 が動く node の版（^20.19.0 || ^22.12.0 || >=24.0.0） */
export function appiumNodeOk(version: string): boolean {
  const [major, minor] = version.replace(/^v/, '').split('.').map((x) => Number.parseInt(x, 10));
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return false;
  if (major >= 24) return true;
  if (major === 22) return minor >= 12;
  if (major === 20) return minor >= 19;
  return false;
}

/** SDK を探す場所の順。ANDROID_HOME → ANDROID_SDK_ROOT（古い名前）→ Android Studio が入れる既定の場所 */
export function androidSdkCandidates(deps: Pick<MobileEnvDeps, 'env' | 'home' | 'platform'>): string[] {
  const out = [deps.env.ANDROID_HOME, deps.env.ANDROID_SDK_ROOT].filter((x): x is string => Boolean(x && x.trim()));
  if (deps.platform === 'darwin') out.push(path.posix.join(deps.home, 'Library', 'Android', 'sdk'));
  else if (deps.platform === 'win32') out.push(path.win32.join(deps.env.LOCALAPPDATA || path.win32.join(deps.home, 'AppData', 'Local'), 'Android', 'Sdk'));
  else out.push(path.posix.join(deps.home, 'Android', 'Sdk'));
  return [...new Set(out)];
}

/** 対象の OS のパスの組み立て（Windows の区切りは \\。実行中の OS ではなく渡された platform で決める） */
function paths(platform: NodeJS.Platform): path.PlatformPath {
  return platform === 'win32' ? path.win32 : path.posix;
}

function exe(platform: NodeJS.Platform, name: string): string {
  return platform === 'win32' ? `${name}.exe` : name;
}

/** 画面や CLI に出す場所（ホームを ~ にする。絶対パスをそのまま見せない） */
function shown(file: string, home: string): string {
  return home && (file === home || file.startsWith(home + '/') || file.startsWith(home + '\\')) ? `~${file.slice(home.length)}` : file;
}

/** `adb devices` の出力から、使える端末の名前（device の行だけ。unauthorized・offline は数えない） */
export function parseAdbDevices(out: string): string[] {
  return out
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter((cols) => cols.length >= 2 && cols[1] === 'device')
    .map((cols) => cols[0]);
}

/** `emulator -list-avds` の出力から仮想の端末の名前（INFO などの行は落とす） */
export function parseAvdList(out: string): string[] {
  return out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^[\w.-]+$/.test(l));
}

export function checkMobileEnv(deps: MobileEnvDeps): MobileEnvReport {
  const p = paths(deps.platform);
  const items: MobileEnvItem[] = [];
  const nodeOk = appiumNodeOk(deps.nodeVersion);
  const hasNode = Boolean(deps.nodeVersion.trim());
  items.push({
    id: 'node',
    ok: nodeOk,
    detail: hasNode ? `Node.js ${deps.nodeVersion}` : t('見つかりません'),
    ...(nodeOk ? {} : { fix: hasNode ? t('Node.js 20.19 以上・22.12 以上・24 以上のどれかにする') : t('Node.js（20.19 以上・22.12 以上・24 以上）を入れる。Appium を入れて動かすのに使う') }),
  });

  const adbName = exe(deps.platform, 'adb');
  const candidates = androidSdkCandidates(deps);
  // adb の入った SDK を先に選ぶ。どれにも無ければ、在る SDK のフォルダ（adb だけ足りない）を選ぶ
  const sdk = candidates.find((dir) => deps.exists(p.join(dir, 'platform-tools', adbName))) ?? candidates.find((dir) => deps.exists(dir));
  items.push({
    id: 'sdk',
    ok: Boolean(sdk),
    detail: sdk ? shown(sdk, deps.home) : t('見つかりません'),
    ...(sdk ? {} : { fix: t('Android Studio を入れる（SDK が入る）。別の場所に入れたなら ANDROID_HOME にその場所を入れる') }),
  });
  if (!sdk) return { ready: false, avds: [], devices: [], items };

  const adb = p.join(sdk, 'platform-tools', adbName);
  const adbOut = deps.exists(adb) ? deps.run(adb, ['version']) : null;
  const adbVersion = /Android Debug Bridge version ([\d.]+)/.exec(adbOut ?? '')?.[1];
  items.push({
    id: 'adb',
    ok: adbOut !== null,
    detail: adbOut === null ? t('動きませんでした') : `adb ${adbVersion ?? ''}`.trim(),
    ...(adbOut === null ? { fix: t('Android Studio の SDK Manager で「Android SDK Platform-Tools」を入れ直す') } : {}),
  });

  const emulator = p.join(sdk, 'emulator', exe(deps.platform, 'emulator'));
  const hasEmulator = deps.exists(emulator);
  items.push({
    id: 'emulator',
    ok: hasEmulator,
    detail: hasEmulator ? t('入っています') : t('見つかりません'),
    ...(hasEmulator ? {} : { fix: t('Android Studio の SDK Manager で「Android Emulator」を入れる') }),
  });

  const avds = hasEmulator ? parseAvdList(deps.run(emulator, ['-list-avds']) ?? '') : [];
  items.push({
    id: 'avd',
    ok: avds.length > 0,
    detail: avds.length ? avds.join(', ') : t('ありません'),
    ...(avds.length ? {} : { fix: t('Android Studio の Device Manager で仮想の端末を作る') }),
  });

  // 端末の一覧が取れなかった（adb のサーバーが動かない等）のと、取れて空だったのは分ける。取れなければ試せない
  const devicesOut = adbOut === null ? null : deps.run(adb, ['devices']);
  const devices = devicesOut === null ? [] : parseAdbDevices(devicesOut);
  if (adbOut !== null && devicesOut === null) {
    items.push({ id: 'device', ok: false, detail: t('確かめられませんでした'), fix: t('adb kill-server を流してから、もう一度確かめる') });
  } else {
    items.push({ id: 'device', ok: devices.length > 0, optional: true, detail: devices.length ? devices.join(', ') : t('つながっていません') });
  }

  // つないだ端末があれば、エミュレータと仮想の端末は無くてよい（入れ方を出して不要な準備に誘わない）
  if (devices.length > 0) {
    for (const i of items) {
      if (i.id === 'emulator' || i.id === 'avd') {
        i.optional = true;
        delete i.fix;
      }
    }
  }
  const ready = items.every((i) => i.ok || i.optional);
  return { ready, sdk, avds, devices, items };
}

/** adb と emulator の場所（adb の入った SDK が無ければ null。emulator が入っていなければ emulator だけ null）。アプリが端末を映すときに使う */
export function androidTools(deps: Pick<MobileEnvDeps, 'env' | 'home' | 'platform' | 'exists'>): { adb: string; emulator: string | null } | null {
  const p = paths(deps.platform);
  const sdk = androidSdkCandidates(deps).find((dir) => deps.exists(p.join(dir, 'platform-tools', exe(deps.platform, 'adb'))));
  if (!sdk) return null;
  const emulator = p.join(sdk, 'emulator', exe(deps.platform, 'emulator'));
  return { adb: p.join(sdk, 'platform-tools', exe(deps.platform, 'adb')), emulator: deps.exists(emulator) ? emulator : null };
}
