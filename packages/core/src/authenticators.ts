import { t } from './i18n';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dropLegacyTotp, legacyTotpOf, loginKeychain, parseTotp, type LoginSecretStore, type TotpParams } from './saved-login';

/**
 * 認証アプリの鍵の置き場（どのブラウザからでも使う 1 か所）。鍵は「サイト（origin）× ログイン ID」に結びつける。
 * echo のアカウント（= ブラウザ）には結びつけない: 同じ人として別のブラウザでログインしても同じ鍵でコードを打てるように。
 *
 * - ファイル（userData/authenticators.json、この PC だけ）はサイト・ID・名前・登録日だけ。鍵はキーチェーンにだけ置く
 * - コードを打ってよいのは、鍵と一緒にキーチェーンに置いた origin のページだけ（ファイルを書き換えても打つ先は増えない）
 * - 同じサイトに鍵が複数あれば人が選ぶ。名前付きアカウントと共通のセッションは、人が選んだ鍵を覚え、以後の自動ログインも同じ鍵を使う
 *   （新しいセッションは覚えない。毎回選ぶ）
 */

export type Authenticator = {
  id: string;
  /** コードを打ってよいページの origin */
  origin: string;
  /** ログイン ID（メールなど）。QR の名前・保存したログインから。分からなければ無し */
  user?: string;
  /** QR に書いてあった名前（発行元:ID） */
  label?: string;
  addedAt: string;
};

/** キーチェーンに置く中身。origin は打つ先の確かめに使う（ファイル側の origin と合わなければ使わない） */
type AuthenticatorSecret = { totp: string; origin: string };

const ID_RE = /^[0-9a-f]{24}$/;

export function authenticatorsFile(dir: string): string {
  return path.join(dir, 'authenticators.json');
}

const keychainName = (id: string): string => `GNOSIS_ECHO_TOTP_${id}`;

const originOf = (url: string | undefined): string | null => {
  if (!url) return null;
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.origin : null;
  } catch {
    return null;
  }
};

const sameUser = (a?: string, b?: string): boolean => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

function okEntry(v: unknown): v is Authenticator {
  if (!v || typeof v !== 'object') return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.id === 'string' &&
    ID_RE.test(e.id) &&
    typeof e.origin === 'string' &&
    originOf(e.origin) === e.origin &&
    typeof e.addedAt === 'string' &&
    (e.user === undefined || typeof e.user === 'string') &&
    (e.label === undefined || typeof e.label === 'string')
  );
}

/** 登録した鍵の一覧（値は返さない。キーチェーンは読まない） */
export function listAuthenticators(dir: string): Authenticator[] {
  try {
    const v = JSON.parse(fs.readFileSync(authenticatorsFile(dir), 'utf8')) as { items?: unknown };
    return Array.isArray(v?.items) ? v.items.filter(okEntry) : [];
  } catch {
    return [];
  }
}

function writeList(dir: string, items: Authenticator[]): void {
  fs.mkdirSync(dir, { recursive: true });
  const sorted = [...items].sort((a, b) => a.origin.localeCompare(b.origin) || (a.user ?? '').localeCompare(b.user ?? '') || a.addedAt.localeCompare(b.addedAt));
  fs.writeFileSync(authenticatorsFile(dir), JSON.stringify({ v: 1, items: sorted }, null, 2), 'utf8');
}

/** そのページで使える鍵（origin が同じもの） */
export function authenticatorsFor(dir: string, pageOrigin: string): Authenticator[] {
  const o = originOf(pageOrigin);
  return o ? listAuthenticators(dir).filter((a) => a.origin === o) : [];
}

/** 同じサイト・同じ ID の鍵（置き換えるかを人に確かめるため）。ID が分からないもの同士も同じとみなす */
export function sameIdentity(dir: string, origin: string, user?: string): Authenticator | undefined {
  const o = originOf(origin);
  return o ? listAuthenticators(dir).find((a) => a.origin === o && sameUser(a.user, user)) : undefined;
}

/** otpauth://totp/発行元:ID の ID（無ければ無し） */
export function totpUserOf(text: string): string | undefined {
  if (!/^otpauth:/i.test(text.trim())) return undefined;
  try {
    const name = decodeURIComponent(new URL(text.trim()).pathname.replace(/^\/+/, ''));
    const user = (name.includes(':') ? name.slice(name.indexOf(':') + 1) : name).trim();
    return user || undefined;
  } catch {
    return undefined;
  }
}

function totpLabelOf(text: string): string | undefined {
  if (!/^otpauth:/i.test(text.trim())) return undefined;
  try {
    return decodeURIComponent(new URL(text.trim()).pathname.replace(/^\/+/, '')).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** 鍵の中身を比べる（同じ鍵を二重に登録しない・置き換えを確かめるため）。桁数・間隔・計算方式が違えば別の鍵 */
export function sameTotpKey(a: string, b: string): boolean {
  const x = parseTotp(a);
  const y = parseTotp(b);
  return Boolean(x && y && x.secret.equals(y.secret) && x.digits === y.digits && x.period === y.period && x.algorithm === y.algorithm);
}

/**
 * 鍵を登録する。replace = 同じサイト・同じ ID の鍵を置き換える（前の鍵は戻せないので、置き換えるかは呼ぶ側で人に確かめる）。
 * 置き換えないときは別の鍵として足す（人が選ぶ）。読めない鍵・origin でないものは throw
 */
export function addAuthenticator(
  dir: string,
  input: { origin: string; totp: string; user?: string; replace?: boolean },
  store: LoginSecretStore = loginKeychain,
  now = new Date(),
): Authenticator {
  const origin = originOf(input.origin);
  if (!origin) throw new Error(t('サイトが読めません'));
  const totp = input.totp.trim();
  if (!parseTotp(totp)) throw new Error(t('認証アプリの鍵として読めません（otpauth:// で始まる URI か、英字と 2〜7 の数字の鍵）'));
  const user = (input.user ?? totpUserOf(totp))?.trim() || undefined;
  const label = totpLabelOf(totp);
  const items = listAuthenticators(dir);
  const prev = items.find((a) => a.origin === origin && sameUser(a.user, user));
  const id = input.replace && prev ? prev.id : crypto.randomBytes(12).toString('hex');
  store.set(keychainName(id), JSON.stringify({ totp, origin } satisfies AuthenticatorSecret));
  const entry: Authenticator = { id, origin, ...(user ? { user } : {}), ...(label ? { label } : {}), addedAt: now.toISOString() };
  writeList(dir, [...items.filter((a) => a.id !== id), entry]);
  return entry;
}

/** 鍵を消す（キーチェーンの値も）。値を消せなければ throw して一覧に残す（やり直せるように） */
export function removeAuthenticator(dir: string, id: string, store: LoginSecretStore = loginKeychain): void {
  const items = listAuthenticators(dir);
  if (!items.some((a) => a.id === id)) return;
  store.remove(keychainName(id));
  writeList(dir, items.filter((a) => a.id !== id));
}

/**
 * コードを作る鍵。キーチェーンの origin が一覧と合わない・読めないときは null。
 * strict = キーチェーンを読めない（拒否・ロック）ときは throw（端末間の共有で「無い」と取り違えて消さないため）
 */
export function readAuthenticator(dir: string, id: string, store: LoginSecretStore = loginKeychain, strict = false): { entry: Authenticator; params: TotpParams; totp: string } | null {
  const entry = listAuthenticators(dir).find((a) => a.id === id);
  if (!entry) return null;
  const raw = strict && store.strict ? store.strict(keychainName(id)) : store.get(keychainName(id));
  let s: Partial<AuthenticatorSecret>;
  try {
    s = JSON.parse(raw ?? 'null') ?? {};
  } catch {
    return null;
  }
  if (typeof s.totp !== 'string' || s.origin !== entry.origin) return null;
  const params = parseTotp(s.totp);
  return params ? { entry, params, totp: s.totp } : null;
}

/**
 * 届いた鍵をそのままの id で置く（同じ echo アカウントの端末から）。中身は呼ぶ側で確かめてから。
 * 同じサイト・同じ ID・同じ鍵が別の id で手元にあれば（端末ごとに前の版から移したもの）、どの端末でも同じ側が残るよう
 * id の小さい方だけを残す（届いた方が大きければ置かない。互いに相手の分を消し合って 0 件にならない）。消した id を返す
 */
export function putAuthenticator(dir: string, entry: Authenticator, totp: string, store: LoginSecretStore = loginKeychain): string[] {
  if (!okEntry(entry) || !parseTotp(totp)) return [];
  const same = listAuthenticators(dir).filter((a) => {
    if (a.id === entry.id || a.origin !== entry.origin || !sameUser(a.user, entry.user)) return false;
    const r = readAuthenticator(dir, a.id, store);
    return r !== null && sameTotpKey(r.totp, totp);
  });
  if (same.some((a) => a.id < entry.id)) return [];
  const dup = same;
  for (const d of dup) store.remove(keychainName(d.id));
  store.set(keychainName(entry.id), JSON.stringify({ totp, origin: entry.origin } satisfies AuthenticatorSecret));
  writeList(dir, [...listAuthenticators(dir).filter((a) => a.id !== entry.id && !dup.some((d) => d.id === a.id)), entry]);
  return dup.map((d) => d.id);
}

// ---- ブラウザ（名前付きアカウント）ごとに選んだ鍵 ----

function chosenPath(storagePath: string): string {
  return storagePath.replace(/\.json$/, '') + '.authenticators.json';
}

function readChosen(storagePath: string): Record<string, string> {
  try {
    const v = JSON.parse(fs.readFileSync(chosenPath(storagePath), 'utf8')) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, id] of Object.entries(v ?? {})) if (originOf(k) === k && typeof id === 'string' && ID_RE.test(id)) out[k] = id;
    return out;
  } catch {
    return {};
  }
}

/** このブラウザでそのサイトに使うと選んだ鍵 */
export function chosenAuthenticator(storagePath: string, origin: string): string | undefined {
  const o = originOf(origin);
  return o ? readChosen(storagePath)[o] : undefined;
}

/** このブラウザでそのサイトに使う鍵を覚える（新しいセッションでは呼ばない） */
export function chooseAuthenticator(storagePath: string, origin: string, id: string): void {
  const o = originOf(origin);
  if (!o || !ID_RE.test(id)) return;
  const cur = readChosen(storagePath);
  if (cur[o] === id) return;
  fs.mkdirSync(path.dirname(storagePath), { recursive: true });
  fs.writeFileSync(chosenPath(storagePath), JSON.stringify({ ...cur, [o]: id }, null, 2), 'utf8');
}

export type AuthenticatorPick = { kind: 'one'; entry: Authenticator } | { kind: 'choose'; entries: Authenticator[] } | { kind: 'none' };

/** そのページで使う鍵を決める: 覚えた鍵 → 1 つだけならそれ → 複数なら人が選ぶ */
export function pickAuthenticator(dir: string, pageOrigin: string, chosen?: string): AuthenticatorPick {
  const entries = authenticatorsFor(dir, pageOrigin);
  if (entries.length === 0) return { kind: 'none' };
  const hit = chosen ? entries.find((a) => a.id === chosen) : undefined;
  if (hit) return { kind: 'one', entry: hit };
  if (entries.length === 1) return { kind: 'one', entry: entries[0] };
  return { kind: 'choose', entries };
}

/** ログイン ID が同じ人か（大文字小文字・前後の空白は見ない）。どちらかが分からなければ同じとは言えない */
export function sameLoginUser(a: string | undefined, b: string | undefined): boolean {
  return Boolean(a?.trim() && b?.trim()) && sameUser(a, b);
}

/** その鍵が、ログインする人とは別の人のものと分かるか（どちらかの ID が無ければ分からない） */
export function isOthersKey(a: Authenticator, user: string | undefined): boolean {
  return Boolean(a.user?.trim() && user?.trim()) && !sameUser(a.user, user);
}

/**
 * 人が選ばなくても自動で使ってよい鍵。鍵は全ブラウザで共通なので、ログインする人の鍵だと分かるときだけ使う
 * （同じテスト先の別のブラウザで別の人がログインしているところに、前の人のコードを打たない #1561）:
 * - ログインする人の ID（user）が分かる: 同じ ID の鍵。無ければ、このブラウザで人が選んだ ID の無い鍵
 * - 分からない: このブラウザで人が選んだ鍵だけ（サイトに 1 つだけの鍵でも、誰のものか確かめられないので使わない）
 */
export function autoAuthenticator(entries: Authenticator[], opts: { chosen?: string; user?: string } = {}): Authenticator | null {
  const chosen = opts.chosen ? entries.find((a) => a.id === opts.chosen) : undefined;
  if (!opts.user?.trim()) return chosen ?? null;
  const mine = entries.filter((a) => sameLoginUser(a.user, opts.user));
  if (mine.length === 0) return chosen && !isOthersKey(chosen, opts.user) ? chosen : null;
  if (chosen && mine.includes(chosen)) return chosen;
  return mine.length === 1 ? mine[0] : null;
}

/**
 * コードの画面でログインしている人。typed = このブラウザで今送ったログイン（送っていなければ null。ID を読めなければ username 無し）、
 * saved = 保存したログインの ID。送ったのに ID を読めなければ「分からない」とし、保存した ID で代用しない。
 * ignoreChosen = このブラウザで選んだ鍵も当てにしない（ID を読めない・保存した人とは別の人が送った）
 */
export function codeLoginUser(typed: { username?: string } | null, saved?: string): { user?: string; ignoreChosen: boolean } {
  if (!typed) return { user: saved, ignoreChosen: false };
  const user = typed.username?.trim() || undefined;
  return { user, ignoreChosen: !user || Boolean(saved && !sameLoginUser(user, saved)) };
}

/**
 * 自動ログインで使う認証アプリの鍵（決め方は autoAuthenticator）。bind = 選んだ鍵を覚えているブラウザ（名前付きアカウントの保存ファイル）、
 * user = ログインする人の ID。origins = 打ってよい先（この鍵のサイトと、同じ ID・同じ鍵を置いたほかのサイト）
 */
export function totpKeyFor(dir: string, origin: string, opts: { bind?: string | null; user?: string } = {}, store: LoginSecretStore = loginKeychain): { params: TotpParams; origins: string[] } | null {
  if (!originOf(origin)) return null;
  const chosen = opts.bind ? chosenAuthenticator(opts.bind, origin) : undefined;
  const entry = autoAuthenticator(authenticatorsFor(dir, origin), { chosen, user: opts.user });
  if (!entry) return null;
  const key = readAuthenticator(dir, entry.id, store);
  if (!key) return null;
  // 前の版で QR のサイトとログインのサイトの両方に打てた鍵を移したものは、両方のサイトに置いてある
  const origins = new Set([key.entry.origin]);
  for (const a of listAuthenticators(dir)) {
    if (a.id === key.entry.id || origins.has(a.origin) || !sameUser(a.user, key.entry.user)) continue;
    const r = readAuthenticator(dir, a.id, store);
    if (r && sameTotpKey(r.totp, key.totp)) origins.add(a.origin);
  }
  return { params: key.params, origins: [...origins] };
}

/** 画面に出す名前（ID → QR の名前 → サイト） */
export function authenticatorName(a: Authenticator): string {
  return a.user ?? a.label ?? t('ID なし（{site}）', { site: new URL(a.origin).host });
}

// ---- 前の置き場（保存したログインの中）からの引っ越し ----

/**
 * 保存したログイン（アカウント・共通のセッションのサイト）の中にある鍵を中央の置き場へ移す。bind = 名前付きアカウントのブラウザ（移した鍵を選んだことにする）。
 * どのサイトの鍵か分からない鍵（前からコードを打てなかったもの）は動かさない。読めない（拒否・ロック）ときは throw（鍵を失わない）
 */
export function migrateLoginTotp(dir: string, storagePath: string, bind: boolean, store: LoginSecretStore = loginKeychain, now = new Date()): Authenticator[] {
  const cur = legacyTotpOf(storagePath, store);
  if (!cur || cur.origins.length === 0 || !parseTotp(cur.totp)) return [];
  const { totp } = cur;
  const user = totpUserOf(totp) ?? cur.username;
  // 前の版で打てた先（QR のサイトとログインのサイト）ごとに 1 件。同じ鍵が置いてあれば足さない（別のブラウザから同じ鍵を移したとき）
  const out = cur.origins.map((origin) => {
    const same = authenticatorsFor(dir, origin).find((a) => {
      const r = readAuthenticator(dir, a.id, store);
      return r !== null && sameTotpKey(r.totp, totp);
    });
    const entry = same ?? addAuthenticator(dir, { origin, totp, user }, store, now);
    if (bind) chooseAuthenticator(storagePath, origin, entry.id);
    return entry;
  });
  dropLegacyTotp(storagePath, store);
  return out;
}
