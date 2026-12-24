/**
 * 自動更新の判断だけを集めた純粋関数。electron に依存しないので `node --test` で直接試せる
 * （update-policy.test.ts）。副作用（通信・インストール）は updater.ts が持つ。
 */

/** 画面に出す更新の状態。main → renderer に 'update:status' で送る。 */
export type UpdateStatus = {
  state:
    | 'disabled' // 配信先が未設定のビルド・開発起動。更新確認をしない
    | 'idle'
    | 'checking'
    | 'available'
    | 'not-available'
    | 'downloading'
    | 'downloaded'
    | 'error';
  currentVersion: string;
  mode: InstallMode;
  /** 起動時・定期の自動確認をするか（アプリの設定。メニューから切り替え） */
  autoCheck: boolean;
  /** 見つかった新しい版 */
  version?: string;
  percent?: number;
  message?: string;
  /** メニューから手動で確認した結果か。自動確認の「最新です」「失敗」は画面に出さない */
  userInitiated?: boolean;
  // ---- ここから下は mode: 'source'（ソースから更新。source-updater.ts）だけが使う ----
  /** 今の版のビルド元コミット（短縮形）。source では version も新しいコミットの短縮形 */
  currentCommit?: string;
  /** main に入った変更の見出し（新しい順・先頭の数件） */
  changes?: string[];
  /** main が今の版より何コミット進んでいるか */
  behind?: number;
  /** 今の版に main に無い変更が入っている（更新すると main の内容に置き換わる） */
  localOnly?: boolean;
  /** ビルド中の工程名 */
  step?: string;
  /** ビルドのログがあるか（失敗したときに開けるようにする） */
  hasLog?: boolean;
};

/**
 * 更新の当て方。auto = アプリ内でダウンロード→再起動で適用 / manual = 配布ページを開いて入れ直してもらう /
 * source = ビルド元リポジトリの main をこの PC でビルドして入れ替える（手元でビルドした版。source-policy.ts）。
 */
export type InstallMode = 'auto' | 'manual' | 'source';

/** 更新の実装（配信先から受け取る updater.ts / ソースから作る source-updater.ts）が共通で持つ操作。 */
export interface AppUpdater {
  readonly snapshot: UpdateStatus;
  start(): void;
  /** ウィンドウが前面に来たときなどに呼ぶ。前回の確認から間隔が空いていれば確認する */
  poke(): void;
  setAutoCheck(on: boolean): void;
  check(userInitiated: boolean): Promise<void>;
  download(): Promise<void>;
  /** 進行中のダウンロード・ビルドをやめる */
  cancel(): void;
  install(): void;
  openLog(): void;
}

/** ソースから更新の確認間隔。マージしてからアプリに戻ったときに気づけるよう短くする（通信は git fetch だけ）。 */
export const SOURCE_CHECK_INTERVAL_MS = 5 * 60 * 1000;

export type InstallEnv = {
  platform: NodeJS.Platform;
  /** macOS: Developer ID で署名されているか。Squirrel.Mac は未署名アプリを更新できない。 */
  macSigned: boolean;
  /** Windows: portable 版（単体 exe）か。electron-updater は NSIS 版しか更新できない。 */
  winPortable: boolean;
  /** Linux: AppImage として起動しているか。それ以外の Linux 配布物は更新対象外。 */
  linuxAppImage: boolean;
};

export function installMode(env: InstallEnv): Exclude<InstallMode, 'source'> {
  switch (env.platform) {
    case 'darwin':
      return env.macSigned ? 'auto' : 'manual';
    case 'win32':
      return env.winPortable ? 'manual' : 'auto';
    case 'linux':
      return env.linuxAppImage ? 'auto' : 'manual';
    default:
      return 'manual';
  }
}

/**
 * 受け取る更新の種類。latest = 正式版（latest*.yml）/ rc = 先行版（rc-mac.yml / rc.yml。毎日の版出しが main から作り、
 * 寝かせてから同じ配布物を正式に上げる。docs/release.md「毎日の版出し」）/ dev = 開発版（dev-mac.yml / dev.yml。
 * 毎晩の Dev Build が main の先頭から署名して作る）。設定はこの PC だけ（同期しない）
 */
export type UpdateChannel = 'latest' | 'rc' | 'dev';

/** 開発版の版（0.2.6-dev.20261216）。Dev Build が差し込む */
export const isDevVersion = (version: string | undefined): boolean => /-dev\./.test(version ?? '');

/** 選んだ種類。まだ選んでいなければ、開発版を入れた PC は開発版を追い、それ以外は正式版 */
export function updateChannel(setting: unknown, appVersion?: string): UpdateChannel {
  if (setting === 'latest' || setting === 'rc' || setting === 'dev') return setting;
  return isDevVersion(appVersion) ? 'dev' : 'latest';
}

/**
 * OS のメニューバー（mac は gnosis-echo メニュー）の「受け取る版」の並び（正式版・先行版・開発版の順）。
 * 印が付くのは、いま見ている種類（updateChannel の結果）ちょうど 1 つ
 */
export function channelMenuChoices(setting: unknown, appVersion?: string): { channel: UpdateChannel; checked: boolean }[] {
  const current = updateChannel(setting, appVersion);
  return (['latest', 'rc', 'dev'] as const).map((channel) => ({ channel, checked: channel === current }));
}

/** 先行版・開発版のフィードがまだ無い（一度も出していない配信先）。そのときは正式版を見る */
export function isChannelFileMissing(e: unknown): boolean {
  return (e as { code?: unknown } | null)?.code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND';
}

/** 定期確認の間隔。Orca と同じく数時間おき。起動直後はウィンドウの表示を優先して少し待つ。 */
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const FIRST_CHECK_DELAY_MS = 15 * 1000;

/** 前回の確認から十分に時間が経っているか（起動を繰り返しても確認が連発しないように）。 */
export function isCheckDue(lastCheckAt: number | undefined, now: number, intervalMs = CHECK_INTERVAL_MS): boolean {
  if (lastCheckAt === undefined || !Number.isFinite(lastCheckAt)) return true;
  // 時計が巻き戻った（lastCheckAt が未来）ときは確認してよい扱いにする
  if (lastCheckAt > now) return true;
  return now - lastCheckAt >= intervalMs;
}

/**
 * electron-builder が Resources/ に書く app-update.yml から配信先 URL を読む。
 * このファイルはビルド時に ECHO_UPDATE_URL があったときだけ作られるので、
 * 無い・読めない = 「配信先が未設定のビルド」（更新確認をしない）。
 */
export function feedUrlFromAppUpdateYml(text: string): string | null {
  const provider = /^provider:\s*['"]?([\w-]+)/m.exec(text)?.[1];
  if (provider !== 'generic') return null;
  const url = /^url:\s*['"]?([^'"\s#]+)/m.exec(text)?.[1];
  return url && /^https?:\/\//.test(url) ? url : null;
}

/**
 * manual モードで開く「ダウンロードページ」。
 * GitHub Releases の `.../releases/latest/download` をフィードにしている場合は
 * 人が見る Releases ページ（`.../releases/latest`）に変える。それ以外はフィードの置き場をそのまま開く。
 */
export function downloadPageUrl(feedUrl: string): string {
  const gh = /^(https:\/\/github\.com\/[^/]+\/[^/]+\/releases)\/(?:latest\/)?download\/?$/.exec(feedUrl);
  if (gh) return `${gh[1]}/latest`;
  return feedUrl.endsWith('/') ? feedUrl : `${feedUrl}/`;
}
