import { t } from './i18n';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { deleteInternalSecret, readInternalSecretStrict, resolveInternalSecret, setInternalSecret } from './secrets';
import { rpIdAllowed, type PasskeyInfo } from './passkeys';

/**
 * 保存したログイン（Chrome のパスワードの保存と同じ形）。人がアプリの中のブラウザでログインできたとき、
 * そのとき送ったフォームの「ユーザー名とパスワード」の組を、ログイン画面の origin に結びつけて覚える。
 * 次にその origin のログイン画面に当たったら、echo がフォームを読んで同じ組を入れる（操作の順番は覚えない）。
 *
 * - 覚えるのはパスワード欄と分かった欄（type=password）に入れた値と、ユーザー名の欄と分かった欄の値だけ。
 *   どの欄か分からない入力は覚えない
 * - ファイル（<account>.login.json、この PC だけ）は origin と印だけ。ユーザー名・パスワード・認証アプリの鍵は OS キーチェーンにだけ置く
 * - 入れるときはページの origin が覚えた origin と同じときだけ（転送先・偽のログイン画面に渡さない）
 * - 2 段階認証の認証アプリのコードは、中央の置き場（authenticators.ts）の鍵でその場で作る。無ければそこで人に渡す
 */

export type SavedLogin = {
  v: 2;
  /** ログインのフォームを送ったページの origin（ここに当たったら入れる） */
  origin: string;
  loginUrl: string;
  /** 自動でログインするか（テスト先のアカウントの設定で切れる。切っても保存は続ける） */
  auto: boolean;
  savedAt: string;
  /** ユーザー名も保存してあるか（パスワードの画面だけのサイトもある） */
  user: boolean;
  /** 前の版で、この中に認証アプリの鍵を置いたか（中央の置き場へ移す前の印。移したら false） */
  totp: boolean;
};

/** キーチェーンに置く中身。totp・totpOrigin は前の版の認証アプリの鍵（今は authenticators.ts に置く。移すまで引き継ぐ） */
export type LoginSecrets = { username?: string; password?: string; totp?: string; totpOrigin?: string };

/** 保存する組（ページが送ったフォームから main が組み立てる） */
export type LoginCredential = { origin: string; loginUrl: string; username?: string; password: string };

/** 値の置き場（テストでは偽物を渡す。本物のキーチェーンを汚さないため）。strict は読めないときに throw する */
export type LoginSecretStore = {
  get: (name: string) => string | null;
  strict?: (name: string) => string | null;
  set: (name: string, value: string) => void;
  remove: (name: string) => void;
};

export const loginKeychain: LoginSecretStore = {
  get: (name) => resolveInternalSecret(name)?.value ?? null,
  strict: readInternalSecretStrict,
  set: setInternalSecret,
  remove: (name) => void deleteInternalSecret(name),
};

export function savedLoginPath(storagePath: string): string {
  return storagePath.replace(/\.json$/, '') + '.login.json';
}

/** キーチェーンの名前。保存ファイルのパス（プロジェクト × アカウント）から作る。テスト資産の文字列は入らない */
function keychainName(storagePath: string): string {
  return 'GNOSIS_ECHO_LOGIN_' + crypto.createHash('sha256').update(path.resolve(storagePath)).digest('hex').slice(0, 24);
}

const originOf = (url: string): string | null => {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.origin : null;
  } catch {
    return null;
  }
};

/** 保存したログイン。無い・前の版（操作の手順を覚えていた v1）なら null */
export function readSavedLogin(storagePath: string): SavedLogin | null {
  try {
    const v = JSON.parse(fs.readFileSync(savedLoginPath(storagePath), 'utf8')) as SavedLogin;
    return v && v.v === 2 && typeof v.origin === 'string' && originOf(v.origin) === v.origin ? v : null;
  } catch {
    return null;
  }
}

export function readLoginSecrets(storagePath: string, store: LoginSecretStore = loginKeychain): LoginSecrets | null {
  return parseSecrets(store.get(keychainName(storagePath)));
}

/**
 * 「保存した」の印（ファイル）はあるのに、パスワードの値がどこにも無いか（前の版の値を捨てたあと #1362・別の PC から印だけ写したとき）。
 * 人が一度ログインすれば保存し直せる。キーチェーンの拒否・ロックで読めないだけのときは false（無いとは言えない）
 */
export function loginValueLost(storagePath: string, store: LoginSecretStore = loginKeychain): boolean {
  if (!readSavedLogin(storagePath)) return false;
  try {
    return !secretsBeforeWrite(storagePath, store)?.password;
  } catch {
    return false;
  }
}

/** 書き直す前に今の値を読む。読めない（拒否・ロック）ときは throw。引き継ぐ鍵や値を空で上書きして失わないため */
function secretsBeforeWrite(storagePath: string, store: LoginSecretStore): LoginSecrets | null {
  const name = keychainName(storagePath);
  return parseSecrets(store.strict ? store.strict(name) : store.get(name));
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

function parseSecrets(raw: string | null): LoginSecrets | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (!v || typeof v !== 'object') return null;
    // 前の版の手順の値（values）は読まない。認証アプリの鍵だけは引き継ぐ
    const out: LoginSecrets = {};
    for (const k of ['username', 'password', 'totp', 'totpOrigin'] as const) {
      const x = str(v[k]);
      if (x) out[k] = x;
    }
    return out;
  } catch {
    return null;
  }
}

function writeLoginFile(storagePath: string, login: SavedLogin): void {
  const f = savedLoginPath(storagePath);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(login, null, 2), 'utf8');
}

const keepTotp = (s: LoginSecrets | null): Pick<LoginSecrets, 'totp' | 'totpOrigin'> => (s?.totp ? { totp: s.totp, ...(s.totpOrigin ? { totpOrigin: s.totpOrigin } : {}) } : {});

/**
 * ログインの組を保存する（前の組は置き換え）。自動の入切と認証アプリの鍵は前のものを引き継ぐ。
 * 前と同じ origin・ユーザー名・パスワードなら書かないで false（毎回のログインでキーチェーンを書き直さない）
 */
export function saveLogin(storagePath: string, cred: LoginCredential, store: LoginSecretStore = loginKeychain, now = new Date()): boolean {
  if (!cred.password || originOf(cred.origin) !== cred.origin) return false;
  const prev = readSavedLogin(storagePath);
  const prevSecrets = secretsBeforeWrite(storagePath, store);
  if (prev && prev.origin === cred.origin && prevSecrets?.password === cred.password && (prevSecrets.username ?? '') === (cred.username ?? '')) return false;
  const secrets: LoginSecrets = { ...(cred.username ? { username: cred.username } : {}), password: cred.password, ...keepTotp(prevSecrets) };
  store.set(keychainName(storagePath), JSON.stringify(secrets));
  writeLoginFile(storagePath, { v: 2, origin: cred.origin, loginUrl: cred.loginUrl, auto: loginAutoOf(storagePath), savedAt: now.toISOString(), user: Boolean(cred.username), totp: Boolean(secrets.totp) });
  return true;
}

/**
 * ユーザー名の無い保存したログインに、ユーザー名を足す（パスワード・自動の入切・認証アプリの鍵はそのまま）。
 * ユーザー名の画面で人が送ったユーザー名と、保存したパスワードでログインできたときに使う。
 * origin が違う・パスワードが無い・もうユーザー名があるときは書かないで false
 */
export function addLoginUsername(storagePath: string, origin: string, username: string, store: LoginSecretStore = loginKeychain, now = new Date()): boolean {
  const prev = readSavedLogin(storagePath);
  if (!prev || prev.origin !== origin || !username) return false;
  const cur = secretsBeforeWrite(storagePath, store);
  if (!cur?.password || cur.username) return false;
  return saveLogin(storagePath, { origin, loginUrl: prev.loginUrl, username, password: cur.password }, store, now);
}

/** 保存しているものと同じ組か（共通のセッションで「保存しますか」を出すか決める）。読めなければ false */
export function sameAsSaved(storagePath: string, cred: LoginCredential, store: LoginSecretStore = loginKeychain): boolean {
  const prev = readSavedLogin(storagePath);
  if (!prev || prev.origin !== cred.origin) return false;
  const s = readLoginSecrets(storagePath, store);
  return Boolean(s && s.password === cred.password && (s.username ?? '') === (cred.username ?? ''));
}

/** 保存したログインと値を、別の保存の隣へそのまま書く（新しいアカウントを名前付きのアカウントにしたとき） */
export function copySavedLogin(storagePath: string, login: SavedLogin, secrets: LoginSecrets, store: LoginSecretStore = loginKeychain): void {
  store.set(keychainName(storagePath), JSON.stringify(secrets));
  writeLoginFile(storagePath, { ...login, totp: Boolean(secrets.totp) });
}

/**
 * 保存したログインを必ず使えなくする（ログイン状態を別の人のものに置き換えるとき）。キーチェーンの値を消せなくてもファイルは消す
 * （値だけ残っても入れる先が無いので、前の人で自動ログインしない）。値を消せなかったら false
 */
export function dropSavedLogin(storagePath: string, store: LoginSecretStore = loginKeychain): boolean {
  if (!fs.existsSync(savedLoginPath(storagePath))) return true;
  try {
    forgetSavedLogin(storagePath, store);
    return true;
  } catch {
    fs.rmSync(savedLoginPath(storagePath), { force: true });
    return false;
  }
}

/** 組・鍵を全部忘れる（アカウントを消したとき・設定の「忘れる」） */
export function forgetSavedLogin(storagePath: string, store: LoginSecretStore = loginKeychain): void {
  store.remove(keychainName(storagePath)); // 値を消せなければファイルを残し、やり直せるようにする
  fs.rmSync(savedLoginPath(storagePath), { force: true });
}

/** 自動ログインの入切の置き場（パスワードを保存していない、パスキーだけのアカウントでも切れるように別に持つ） */
export function loginAutoPath(storagePath: string): string {
  return storagePath.replace(/\.json$/, '') + '.autologin.json';
}

/** 自動ログインするか。入切を書いていなければ保存したログインの印、それも無ければ入（既定） */
export function loginAutoOf(storagePath: string): boolean {
  try {
    const v = JSON.parse(fs.readFileSync(loginAutoPath(storagePath), 'utf8')) as { auto?: unknown };
    if (typeof v?.auto === 'boolean') return v.auto;
  } catch {
    // 書いていない
  }
  return readSavedLogin(storagePath)?.auto ?? true;
}

export function setLoginAuto(storagePath: string, auto: boolean): void {
  fs.mkdirSync(path.dirname(storagePath), { recursive: true });
  fs.writeFileSync(loginAutoPath(storagePath), JSON.stringify({ auto }), 'utf8');
  const r = readSavedLogin(storagePath);
  if (r) writeLoginFile(storagePath, { ...r, auto });
}

/**
 * 前の版で保存したログインの中に置いた認証アプリの鍵（中央の置き場 authenticators.ts へ移すため）。
 * origins = 前の版でコードを打てた先（QR から読んだページと、保存したログインの origin。両方あれば両方）。読めない（拒否・ロック）ときは throw
 */
export function legacyTotpOf(storagePath: string, store: LoginSecretStore = loginKeychain): { totp: string; origins: string[]; username?: string } | null {
  const cur = secretsBeforeWrite(storagePath, store);
  if (!cur?.totp) return null;
  const origins = [...new Set([originOf(cur.totpOrigin ?? ''), originOf(readSavedLogin(storagePath)?.origin ?? '')].filter((o): o is string => Boolean(o)))];
  return { totp: cur.totp, origins, ...(cur.username ? { username: cur.username } : {}) };
}

/** 移し終えた鍵を前の置き場から外す（ユーザー名・パスワードは残す） */
export function dropLegacyTotp(storagePath: string, store: LoginSecretStore = loginKeychain): void {
  const { totp: _t, totpOrigin: _o, ...cur } = secretsBeforeWrite(storagePath, store) ?? {};
  if (_t) store.set(keychainName(storagePath), JSON.stringify(cur));
  const r = readSavedLogin(storagePath);
  if (r?.totp) writeLoginFile(storagePath, { ...r, totp: false });
}

/** 設定に出す要約（値は返さない）。印を見るだけでキーチェーンは読まない */
export type SavedLoginInfo = { saved: boolean; auto: boolean; user: boolean; totp: boolean; savedAt?: string };

export function savedLoginInfo(storagePath: string): SavedLoginInfo {
  const r = readSavedLogin(storagePath);
  if (!r) return { saved: false, auto: loginAutoOf(storagePath), user: false, totp: false };
  return { saved: true, auto: loginAutoOf(storagePath), user: r.user, totp: r.totp, savedAt: r.savedAt };
}

/** 2 段階認証のコードを作るときに、次の区切りまで残しておく時間（入れて送る間に区切りをまたがない） */
const OTP_MIN_LEFT_MS = 6_000;

// 鍵ごとに、最後にコードを入れた区切りの番号（鍵の sha256 → 番号）。同じ区切りのコードは一度使うと通らないサイトがある
// （ログアウトしてすぐログインし直す・別のタブで同時にログインすると、同じコードを入れて「正しくありません」になる）。覚えるのはこのプロセスの間だけ
const usedTotpSteps = new Map<string, number>();
const totpKeyId = (p: TotpParams) => crypto.createHash('sha256').update(p.algorithm).update(p.secret).digest('hex');

/**
 * コードを作る前に待つ時間（ms）。0 なら今すぐ作ってよい。区切りの間際（入れて送る間に変わる）か、
 * 同じ鍵でこの区切りのコードをもう入れた（同じコードは通らない）ときは、次の区切りまで待つ
 */
export function totpWaitMs(p: TotpParams, now = Date.now()): number {
  const ms = p.period * 1000;
  const step = Math.floor(now / ms);
  const left = ms - (now % ms);
  const used = usedTotpSteps.get(totpKeyId(p));
  if (used !== undefined && used >= step) return (used - step) * ms + left + 200;
  // 区切りが短い鍵でも待ち続けないよう、余裕は区切りの 1/5 まで
  return left < Math.min(OTP_MIN_LEFT_MS, ms / 5) ? left + 200 : 0;
}

/** 入れるコードを作り、その区切りを使ったと覚える。release で取り消す（欄に入れられなかったとき） */
export function takeTotpCode(p: TotpParams, now = Date.now()): { code: string; release: () => void } {
  return takeStep(p, Math.floor(now / (p.period * 1000)));
}

function takeStep(p: TotpParams, step: number): { code: string; release: () => void } {
  const id = totpKeyId(p);
  const before = usedTotpSteps.get(id);
  usedTotpSteps.set(id, Math.max(before ?? step, step));
  return {
    code: totpCode(p, step * p.period * 1000),
    release: () => {
      if (usedTotpSteps.get(id) !== step) return;
      if (before === undefined) usedTotpSteps.delete(id);
      else usedTotpSteps.set(id, before);
    },
  };
}

// 「新しいコード」（人が押す）は、今の区切りのコードを使ってもすぐ入れられるよう、次の区切りのコードを先に作る。
// サイトは端末の時計のずれを見込んで前後の区切りのコードも受け付けることが多い（RFC 6238 5.2）ので、1 つ先までは待たずに入れる。
// 2 つ先は受け付けないサイトが多いので、そこは区切りが替わるまで待つ
const TOTP_AHEAD = 1;

/** まだ入れていない区切り（今の区切りより先で、最後に入れた区切りの次） */
function freshStep(p: TotpParams, now: number): number {
  const step = Math.floor(now / (p.period * 1000));
  const used = usedTotpSteps.get(totpKeyId(p));
  return Math.max(step + 1, used === undefined ? step + 1 : used + 1);
}

/** 新しいコードを入れるまでに待つ時間（ms）。0 なら今すぐ。1 つ先の区切りまでは待たない */
export function freshTotpWaitMs(p: TotpParams, now = Date.now()): number {
  const ready = (freshStep(p, now) - TOTP_AHEAD) * p.period * 1000;
  return now >= ready ? 0 : ready - now + 200;
}

/** 新しいコード（今の区切りとも、前に入れたものとも違う先の区切りのコード）を作り、使ったと覚える */
export function takeFreshTotpCode(p: TotpParams, now = Date.now()): { code: string; release: () => void } {
  return takeStep(p, freshStep(p, now));
}

/**
 * 入れるときに使う値。p = 認証アプリの鍵（中央の置き場から選んだもの）。code は鍵があれば、入れる直前に呼んでコードを作る（wait の分待ってから）。
 * 欄に入れられなかったら release で使ったことを取り消す。鍵が無ければ code は無い
 */
export type LoginFill = { username?: string; password?: string; code?: { wait: () => number; make: () => { code: string; release: () => void } } };

export function loginFillOf(secrets: LoginSecrets, p?: TotpParams | null): LoginFill {
  return {
    ...(secrets.username ? { username: secrets.username } : {}),
    ...(secrets.password ? { password: secrets.password } : {}),
    ...(p
      ? {
          code: {
            wait: () => totpWaitMs(p),
            make: () => takeTotpCode(p),
          },
        }
      : {}),
  };
}

// ---- 共通のセッションのログイン（サイトごと）----
// 共通のセッションには色々なサイトのログインが入るので、アカウントでなくサイト（ログイン画面の origin）ごとに持つ。
// 置き場は共通のセッションの保存ファイルの隣の logins/。上の関数には `logins/<サイト>.json` を保存パスの代わりに渡す

/** 共通のセッションのログインの置き場（commonSession = 共通のセッションの保存ファイル） */
export function commonLoginsDir(commonSession: string): string {
  return path.join(path.dirname(commonSession), 'logins');
}

/** そのサイトに使う保存パスの代わり（ファイルは作らない。保存は <これ>.login.json） */
export function commonLoginPath(dir: string, origin: string): string | null {
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  const name = (u.protocol === 'http:' ? 'http_' : '') + u.host.replace(/[^a-zA-Z0-9.-]/g, '_');
  return path.join(dir, `${name}.json`);
}

/** 共通のセッションのログインを、そのサイトの分として保存する。保存したら origin（同じ組で書かなかったときも origin） */
export function saveCommonLogin(dir: string, cred: LoginCredential, store: LoginSecretStore = loginKeychain, now = new Date()): string | null {
  const sp = commonLoginPath(dir, cred.origin);
  if (!sp) return null;
  saveLogin(sp, cred, store, now);
  return readSavedLogin(sp) ? cred.origin : null;
}

/** サイトごとの保存したログイン。saved = パスワードを保存している。passkeys = そのサイトで使える echo のパスキー */
export type CommonLoginInfo = SavedLoginInfo & { origin: string; passkeys: PasskeyInfo[] };

/** 共通のセッションで保存したログインの一覧（設定に出す。値は返さない） */
export function listCommonLogins(dir: string): CommonLoginInfo[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.login.json'));
  } catch {
    return [];
  }
  const out: CommonLoginInfo[] = [];
  for (const n of names) {
    const sp = path.join(dir, n.replace(/\.login\.json$/, '.json'));
    const r = readSavedLogin(sp);
    // ファイル名と中の origin が合わないもの（手で置いた等）は出さない
    if (!r || commonLoginPath(dir, r.origin) !== sp) continue;
    out.push({ origin: r.origin, ...savedLoginInfo(sp), passkeys: [] });
  }
  return out.sort((a, b) => a.origin.localeCompare(b.origin));
}

/**
 * パスワードの一覧にパスキーを足す（Chrome と同じく、サイトごとに 1 つの行）。パスキーはそのサイトのホストで使える rpId の行に入れ、
 * 合う行が無いパスキーは rpId ごとの行（パスワード無し）にする
 */
export function withPasskeys(logins: CommonLoginInfo[], keys: PasskeyInfo[]): CommonLoginInfo[] {
  const rows = logins.map((l) => ({ ...l, passkeys: [...l.passkeys] }));
  const rest = new Map<string, PasskeyInfo[]>();
  for (const k of keys) {
    const row = rows.find((l) => {
      try {
        return rpIdAllowed(k.rpId, new URL(l.origin).hostname);
      } catch {
        return false;
      }
    });
    if (row) row.passkeys.push(k);
    else rest.set(k.rpId, [...(rest.get(k.rpId) ?? []), k]);
  }
  for (const [rpId, passkeys] of rest) rows.push({ origin: `https://${rpId}`, saved: false, auto: false, user: false, totp: false, passkeys });
  return rows.sort((a, b) => new URL(a.origin).hostname.localeCompare(new URL(b.origin).hostname));
}

// ---- 同じアカウントの端末どうしで運ぶ（desktop の vault がサーバーに読めない形で運ぶ）----

/** 運ぶ形: 保存したログイン（この PC だけの印 totp は除く）とユーザー名・パスワード。認証アプリの鍵は authenticators.ts の置き場ごと別に運ぶ */
export type SharedLogin = { login: Omit<SavedLogin, 'totp'>; username?: string; password: string };

/** 手元のログイン。無ければ null。値を読めない（拒否・ロック）ときは throw（無いものとして送らない） */
export function readSharedLogin(storagePath: string, store: LoginSecretStore = loginKeychain): SharedLogin | null {
  const r = readSavedLogin(storagePath);
  if (!r) return null;
  const s = secretsBeforeWrite(storagePath, store);
  if (!s?.password) return null;
  const { totp: _t, ...login } = r;
  return { login, ...(s.username ? { username: s.username } : {}), password: s.password };
}

/** 届いたログインを置く。この PC の認証アプリの鍵はそのまま残す */
export function writeSharedLogin(storagePath: string, shared: SharedLogin, store: LoginSecretStore = loginKeychain): void {
  const cur = secretsBeforeWrite(storagePath, store);
  const secrets: LoginSecrets = { ...(shared.username ? { username: shared.username } : {}), password: shared.password, ...keepTotp(cur) };
  store.set(keychainName(storagePath), JSON.stringify(secrets));
  writeLoginFile(storagePath, { ...shared.login, user: Boolean(shared.username), totp: Boolean(cur?.totp) });
}

// ---- 認証アプリ型のワンタイムコード（TOTP, RFC 6238）----

export type TotpParams = { secret: Buffer; digits: number; period: number; algorithm: 'sha1' | 'sha256' | 'sha512' };

function base32(text: string): Buffer | null {
  const s = text.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
  if (!s || !/^[A-Z2-7]+$/.test(s)) return null;
  const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let acc = 0;
  const out: number[] = [];
  for (const ch of s) {
    acc = (acc << 5) | ALPHA.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((acc >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return out.length > 0 ? Buffer.from(out) : null;
}

/** otpauth://totp/...?secret=... か、鍵の文字列そのものを読む */
export function parseTotp(text: string): TotpParams | null {
  const t = text.trim();
  if (/^otpauth:/i.test(t)) {
    let u: URL;
    try {
      u = new URL(t);
    } catch {
      return null;
    }
    if (u.host.toLowerCase() !== 'totp') return null;
    const secret = base32(u.searchParams.get('secret') ?? '');
    if (!secret) return null;
    const digits = Number(u.searchParams.get('digits') ?? 6);
    const period = Number(u.searchParams.get('period') ?? 30);
    const alg = (u.searchParams.get('algorithm') ?? 'SHA1').toLowerCase();
    if (![6, 7, 8].includes(digits) || !(period > 0) || !['sha1', 'sha256', 'sha512'].includes(alg)) return null;
    return { secret, digits, period, algorithm: alg as TotpParams['algorithm'] };
  }
  const secret = base32(t);
  return secret ? { secret, digits: 6, period: 30, algorithm: 'sha1' } : null;
}

export function totpCode(p: TotpParams, now = Date.now()): string {
  const counter = Math.floor(now / 1000 / p.period);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac(p.algorithm, p.secret).update(msg).digest();
  const off = h[h.length - 1] & 0x0f;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** p.digits).padStart(p.digits, '0');
}

