import { t } from '../i18n.ts';

/** 新しいタブを開くブラウザの選び方。isNew = 新しいブラウザ（何も持たない）、fresh = 名前を付けていないブラウザの番号 */
export type BrowserChoice = { account: string; device: string; fresh?: number; common?: boolean; isNew?: boolean };

/** ブラウザを選ぶ行。label はそのブラウザの名前 */
export type BrowserRow = { label: string; browser: BrowserChoice };

/** login = 名前の無いブラウザで、account のログイン情報を選んである */
type Ident = { account: string; device: string; fresh?: number; common?: boolean; login?: boolean };

/**
 * あるテスト先で新しいタブを開けるブラウザ（#1540。まとまりの「＋ タブ」も、テスト先の ⋯ も同じ並び）。まとまりごとに:
 * 新しいブラウザ（端末が複数なら端末ごと）／開いているブラウザ／まだ開いていないアカウントと、残したブラウザ
 */
export function browserRows(opts: {
  accounts: Array<{ id: string; label: string; saved: boolean; implicit?: boolean }>;
  devices: string[];
  /** まだ開いていないアカウントを開く端末（見ているブラウザの端末。無ければ主の端末） */
  device: string;
  /** 開いているブラウザ（このテスト先のものと、出すなら共通のもの） */
  open: Ident[];
  kept: Array<{ fresh: number; device: string }>;
  deviceLabel: (device: string) => string;
}): BrowserRow[][] {
  const many = opts.devices.length > 1;
  const accountName = (id: string) => opts.accounts.find((a) => a.id === id)?.label ?? id;
  const name = (s: Ident): string =>
    `${
      s.common
        ? t('共通のブラウザ')
        : s.fresh
          ? s.login
            ? t('ブラウザ {n}・{account}', { n: s.fresh, account: accountName(s.account) })
            : t('ブラウザ {n}', { n: s.fresh })
          : t('{account}のブラウザ', { account: accountName(s.account) })
    }${many ? t('・{device}', { device: opts.deviceLabel(s.device) }) : ''}`;
  const fresh: BrowserRow[] = many
    ? opts.devices.map((d) => ({ label: t('新しいブラウザ（{device}）', { device: opts.deviceLabel(d) }), browser: { account: '', device: d, isNew: true } }))
    : [{ label: t('新しいブラウザ'), browser: { account: '', device: opts.device, isNew: true } }];
  const open = opts.open.map((s) => ({
    label: name(s),
    browser: { account: s.account, device: s.device, ...(s.fresh ? { fresh: s.fresh } : {}), ...(s.common ? { common: true } : {}) },
  }));
  const rest = opts.accounts
    .filter((a) => !opts.open.some((s) => !s.fresh && !s.common && s.account === a.id && s.device === opts.device))
    .map((a) => ({
      label: a.saved || a.implicit ? t('{account}のブラウザ', { account: a.label }) : t('{account}のブラウザ（未ログイン）', { account: a.label }),
      browser: { account: a.id, device: opts.device },
    }));
  const kept = opts.kept
    .filter((k) => !opts.open.some((s) => s.fresh === k.fresh && s.device === k.device))
    .map((k) => ({ label: name({ account: '', ...k }), browser: { account: '', device: k.device, fresh: k.fresh } }));
  return [fresh, open, [...rest, ...kept]].filter((g) => g.length > 0);
}

/** メニューの行を押したときの menu-action。browser があればそのブラウザで開く */
type TabAction = { type: 'open-target-tab'; dir: string; browser?: BrowserChoice };

type Target = { path: string; name: string; current: boolean };

/**
 * テスト先のまとまりの下の「＋ タブ」を押したときの一覧（#1540）: そのテスト先のブラウザ（まとまりごとに線で分ける）と、
 * まだ開いていなければ共通のブラウザ、いつも「新しいテスト先…」。
 * 選べるブラウザが無ければ空（一覧を出さずに、そのままテスト先のタブを開く）
 */
export function newTabRows(dir: string, browsers: BrowserRow[][], common: BrowserChoice | null): TargetContextRow[] {
  if (browsers.length === 0) return [];
  return [
    ...browsers.flatMap((g): TargetContextRow[] => [...tabActions(dir, g), { separator: true }]),
    ...(common ? tabActions(dir, [{ label: t('共通のブラウザ'), browser: common }]) : []),
    { label: t('新しいテスト先…'), action: { type: 'new-project', dir } },
  ];
}

const tabActions = (dir: string, rows: BrowserRow[]): Array<{ label: string; action: TabAction }> =>
  rows.map((r) => ({ label: r.label, action: { type: 'open-target-tab', dir, browser: r.browser } }));

/** テスト先のメニューの「テスト先を切り替える」の中身: タブを増やさずに別のテスト先へ（いま開いているテスト先のメニューにだけ） */
export function switchTargetRows(tree: Target[], isCurrent: boolean): Array<{ label: string; action: { type: 'open-recent'; dir: string } }> {
  if (!isCurrent) return [];
  return tree.filter((x) => !x.current).map((x) => ({ label: x.name, action: { type: 'open-recent' as const, dir: x.path } }));
}

/** テスト先の右クリックのメニューの 1 行。action は menu-action、open は既定のブラウザで開く URL */
export type TargetContextRow =
  | { separator: true }
  | { label: string; action: TabAction }
  | { label: string; action: { type: 'new-project' | 'open-settings' | 'attach-repo' | 'remove-target' | 'open-target-tab'; dir: string } }
  | { label: string; newTab: true }
  | { label: string; open: string }
  | { label: string; submenu: Array<{ label: string; action: { type: 'open-recent'; dir: string } | TabAction }> };

/**
 * テスト先の右クリック・⋯ のメニュー: 新しいタブ・設定・リポジトリ・既定のブラウザで開く・テスト先を切り替える・一覧から外す。
 * 新しいタブは一番上（#1412。テスト先のまとまりの中から開く入口が無く、作れないように見えた）。
 * いま開いているテスト先ならそのブラウザに 1 枚足す（newTab）、ほかのテスト先は切り替えて 1 枚。
 * 「ブラウザを選んで新しいタブ」は、アカウントを分けたブラウザから選んで開く（#1540。browsers が空なら出さない）。
 * アプリのテスト先（Electron）はタブを持たないので出さない。
 * リポジトリは、まだ無ければ「紐付ける」、あれば「付け替える」（設定や git の欄まで探さずに済むように）。
 * ブランチを選ぶ行は置かない（echo は追うブランチ 1 本で動く。マージ前のブランチは「PR の確認」で）
 */
export function targetContextRows(dir: string, opts: { isCurrent: boolean; baseUrl: string; tree: Target[]; app?: boolean; noRepo?: boolean; browsers?: BrowserRow[][] }): TargetContextRow[] {
  const rows: TargetContextRow[] = [];
  if (!opts.app) {
    rows.push(opts.isCurrent ? { label: t('新しいタブ'), newTab: true } : { label: t('新しいタブ'), action: { type: 'open-target-tab', dir } });
    const browsers = tabActions(dir, (opts.browsers ?? []).flat());
    if (browsers.length > 0) rows.push({ label: t('ブラウザを選んで新しいタブ'), submenu: browsers });
    rows.push({ separator: true });
  }
  rows.push(
    // 開いていないテスト先は開いてから（いまの仕事から切り替わるので名前で分かるように）
    { label: opts.isCurrent ? t('設定…') : t('開いて設定…'), action: { type: 'open-settings', dir } },
    { label: opts.noRepo ? t('リポジトリを紐付ける…') : t('リポジトリを付け替える…'), action: { type: 'attach-repo', dir } },
    { separator: true },
  );
  if (opts.isCurrent && /^https?:\/\//i.test(opts.baseUrl)) rows.push({ label: t('既定のブラウザで開く'), open: opts.baseUrl }, { separator: true });
  // タブを増やさずに別のテスト先へ戻る入口（左端の帯をやめた代わり。開くと前のタブの並びが戻る）
  const switches = switchTargetRows(opts.tree, opts.isCurrent);
  if (switches.length > 0) rows.push({ label: t('テスト先を切り替える'), submenu: switches }, { separator: true });
  rows.push({ label: t('一覧から外す'), action: { type: 'remove-target', dir } });
  return rows;
}
