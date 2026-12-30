/**
 * 秘密（パスワード・APIキー等）の保管と解決。
 *
 * 方針: **テスト資産(YAML)には値を書かず、参照名だけを書く。**
 *   - YAML = 共有してよい「テスト計画」。エクスポートしても秘密が漏れない
 *   - 値 = 端末の OS キーチェーン（Windows 資格情報マネージャー / macOS キーチェーン /
 *     Linux Secret Service）に入れる。ディスク上に平文を置かない
 *   - 実行結果（steps.jsonl・イベント）にも値を出さない。`fill` は valueFrom を使えば
 *     ステップ自体が値を持たないので、証跡に混ざる余地が構造的に無くなる
 *
 * キーチェーンが使えない環境（CI・コンテナ・ネイティブモジュール未配置）では
 * 環境変数（GNOSIS_ECHO_SECRET_<名前>）にフォールバックする。CLI からの一時利用や CI はこちらで足りる。
 *
 * **テスト資産は信頼できない入力として扱う。** プロジェクトフォルダは人から受け取る
 * ものなので、valueFrom に何が書かれていても、この PC の「テスト用に登録した秘密」
 * 以外には届かないようにする:
 *   - `GNOSIS_ECHO_` で始まる名前は予約（接続トークン等のツール自身の秘密）。valueFrom では引けない
 *   - 環境変数は同名ではなく `GNOSIS_ECHO_SECRET_<名前>` だけを見る。同名を許すと
 *     `valueFrom: AWS_SECRET_ACCESS_KEY` で任意の環境変数を外部サイトへ入力させられる
 *   - 秘密ごとに「使えるページ」（origin の並び）を持ち、それ以外のページには入れない。
 *     置き場は値と同じ側（キーチェーン / 環境変数 `GNOSIS_ECHO_ORIGINS_<名前>`）。プロジェクトフォルダには置かない
 *     （受け取ったプロジェクトが自分のページを足せてしまうため）。使えるページが無い秘密はどこにも入れない
 */
import { createRequire } from 'node:module';
import { editionService } from './edition';
import { t } from './i18n';
import { isNoEntryError, KeychainRemoveFailed, KeychainValueBroken, readKeychainValue, removeKeychainValue, WINDOWS_CREDENTIAL_CHARS, writeKeychainValue, type KeychainSlots } from './keychain-chunks';
import { VAULT_EXEMPT, vaultGet, vaultKey, vaultRemove, vaultSet } from './secret-vault';


const SERVICE = 'gnosis-echo';
/** 秘密ごとの使えるページ（JSON の origin の並び）を置くキーチェーンのサービス名。アカウント名は秘密の名前 */
const ORIGINS_SERVICE = 'gnosis-echo-origins';
/** 環境変数で渡す秘密の使えるページ。`GNOSIS_ECHO_ORIGINS_<名前>=https://a.example.com,https://b.example.com` */
export const ORIGINS_ENV_PREFIX = 'GNOSIS_ECHO_ORIGINS_';

/** ツール自身の秘密（接続トークン等）の名前空間。テスト資産からは参照できない。 */
const RESERVED_PREFIX = 'GNOSIS_ECHO_';
/** テスト用の秘密を環境変数で渡すときの接頭辞。`GNOSIS_ECHO_SECRET_<名前>`。 */
export const SECRET_ENV_PREFIX = 'GNOSIS_ECHO_SECRET_';

export { KeychainValueBroken };

export type SecretSource = 'keyring' | 'env';

export interface ResolvedSecret {
  name: string;
  value: string;
  source: SecretSource;
}

let keyringFrom: string | null = null;

/**
 * ふつうの require で見つからないときに、このファイルの隣から探す。
 * 配布版のアプリ本体は app.asar に node_modules を持たず、部品はランナーの隣（Resources/runner/node_modules）にある
 */
export function setKeyringFrom(file: string): void {
  keyringFrom = file;
}

let memoryKeyring: { Entry: new (service: string, account: string) => KeyringEntry } | null = null;
/** メモリの置き場でも 1 つのファイルの置き場を使うか（試験で前の版からの移し替えを試すときだけ true） */
let memoryWithVault = false;

/**
 * キーチェーンの代わりにこのプロセスのメモリを使う。終われば消える。
 * echo で echo を試すとき（echo-test/desktop）に、開発者の PC のキーチェーンへ試験の秘密を書かないため。
 * 開発起動の起動引数からだけ呼ぶ（配布版は呼ばない。アプリ本体の main が isPackaged を見て決める）
 */
export function useMemoryKeyring(withVault = false): void {
  memoryWithVault = withVault;
  const store = new Map<string, string>();
  memoryKeyring = {
    Entry: class implements KeyringEntry {
      private readonly key: string;
      constructor(service: string, account: string) {
        this.key = `${service}\u0000${account}`;
      }
      setPassword(password: string): void {
        store.set(this.key, password);
      }
      getPassword(): string | null {
        return store.get(this.key) ?? null;
      }
      deletePassword(): boolean {
        return store.delete(this.key);
      }
    },
  };
}

/** ネイティブモジュールは遅延ロードする。無い環境でも env で動かすため。 */
function loadKeyring(): { Entry: new (service: string, account: string) => KeyringEntry } | null {
  if (memoryKeyring) return memoryKeyring;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('@napi-rs/keyring');
  } catch {
    if (!keyringFrom) return null;
    try {
      return createRequire(keyringFrom)('@napi-rs/keyring');
    } catch {
      return null;
    }
  }
}

interface KeyringEntry {
  setPassword(password: string): void;
  getPassword(): string | null;
  deletePassword(): boolean;
}

/** キーチェーンの 1 件に入る文字数。Windows の資格情報にだけ上限がある */
const entryLimit = (): number => (process.platform === 'win32' ? WINDOWS_CREDENTIAL_CHARS : Infinity);

function slotsOf(mod: NonNullable<ReturnType<typeof loadKeyring>>): KeychainSlots {
  return {
    get: (service, account) => new mod.Entry(editionService(service), account).getPassword(),
    set: (service, account, value) => new mod.Entry(editionService(service), account).setPassword(value),
    remove: (service, account) => new mod.Entry(editionService(service), account).deletePassword(),
  };
}

export function keyringAvailable(): boolean {
  return loadKeyring() !== null;
}

/**
 * テスト用の秘密の名前として使えるか。使えなければ理由を返す。
 * 大文字小文字を無視して予約を判定する（Windows は環境変数も資格情報名も区別しない）。
 */
export function secretNameProblem(name: string): string | null {
  if (!/^[A-Za-z0-9_.-]+$/.test(name)) {
    return t('秘密の名前 "{name}" は使えません（英数字と _ . - のみ）', { name });
  }
  if (name.toUpperCase().startsWith(RESERVED_PREFIX)) {
    return t('"{prefix}" で始まる名前はツール自身の秘密（接続トークン等）の予約です。テストからは参照できません: {name}', { prefix: RESERVED_PREFIX, name });
  }
  return null;
}

function assertSecretName(name: string): void {
  const problem = secretNameProblem(name);
  if (problem) throw new Error(problem);
}

/** 保存したログイン（saved-login.ts）の名前。前の版のキーチェーンの項目は読まずに捨てる（#1362。ログインし直せば保存し直せる） */
const LOGIN_PREFIX = 'GNOSIS_ECHO_LOGIN_';

/**
 * 1 つのファイルにまとめた置き場（secret-vault.ts）の鍵。使わないときは null で、前の版どおり 1 件ずつキーチェーンに置く。
 * 使わないのは: 鍵が無いとき・試験用のメモリの置き場のとき・置き場の鍵そのもの
 */
function vaultKeyFor(name: string): Buffer | null {
  if ((memoryKeyring && !memoryWithVault) || name === VAULT_EXEMPT) return null;
  return vaultKey();
}

/**
 * 値を読む。無ければ null。読めない（キーチェーンの拒否・ロック、置き場が開けない）ときは throw。
 * 置き場を使うときは、そこに無い値だけ前の版のキーチェーンの項目を見て、あれば置き場へ移して項目を消す（確認は移すときの 1 回だけ）
 */
function readSlot(name: string, service: string): string | null {
  const key = vaultKeyFor(name);
  const mod = loadKeyring();
  if (!key) return mod ? readKeychainValue(slotsOf(mod), service, name, entryLimit()) || null : null;
  const stored = vaultGet(key, service, name);
  if (stored !== undefined) return stored || null;
  if (!mod || name.startsWith(LOGIN_PREFIX)) return null;
  let old: string | null;
  try {
    old = readKeychainValue(slotsOf(mod), service, name, entryLimit());
  } catch (e) {
    if (isNoEntryError(e)) return null;
    throw e;
  }
  if (!old) return null;
  vaultSet(key, service, name, old);
  try {
    removeKeychainValue(slotsOf(mod), service, name, entryLimit());
  } catch {
    // 移したので残っても使わない
  }
  return old;
}

function readKeyring(name: string, service = SERVICE): string | null {
  try {
    return readSlot(name, service);
  } catch (e) {
    if (e instanceof KeychainValueBroken) throw e; // 分けた値が読めないのは「無い」とは別。環境変数などへ黙って切り替えない
    return null; // キーチェーンに無い
  }
}

function writeKeyring(name: string, value: string, envName: string, service = SERVICE): void {
  const key = vaultKeyFor(name);
  if (key) {
    vaultSet(key, service, name, value);
    return;
  }
  const mod = loadKeyring();
  if (!mod) {
    throw new Error(
      t('OS キーチェーンが使えません（@napi-rs/keyring が読み込めない）。環境変数 {env} で渡してください', { env: envName }),
    );
  }
  writeKeychainValue(slotsOf(mod), service, name, value, entryLimit());
}

function removeKeyring(name: string, service = SERVICE): boolean {
  const key = vaultKeyFor(name);
  let removed = false;
  if (key) {
    removed = vaultRemove(key, service, name);
    // 前の版のログインの項目は読まないので、消すのにも触らない（確認を出さない）
    if (name.startsWith(LOGIN_PREFIX)) return removed;
  }
  const mod = loadKeyring();
  if (!mod) return removed;
  try {
    return removeKeychainValue(slotsOf(mod), service, name, entryLimit()) || removed;
  } catch (e) {
    if (e instanceof KeychainRemoveFailed) throw e; // 残っているのに「無かった」と伝えない
    return removed;
  }
}

// ---- テスト用の秘密（valueFrom / `secret` コマンド）----

/** OS キーチェーンに保存する。値はここ以外のどこにも書かない。 */
export function setSecret(name: string, value: string): void {
  assertSecretName(name);
  writeKeyring(name, value, SECRET_ENV_PREFIX + name);
}

export function deleteSecret(name: string): boolean {
  assertSecretName(name);
  const removed = removeKeyring(name); // 値を消せないうちは、使えるページも残す
  removeKeyring(name, ORIGINS_SERVICE);
  return removed;
}

// ---- 使えるページ（origin）----

/**
 * URL か origin の文字列を origin にする。http / https 以外・読めないものは null。
 * 受信口のメールサーバーは imap://<ホスト>:<ポート>（ポートが無ければ 993）の形で同じ並びに入れる
 */
export function toOrigin(text: string): string | null {
  try {
    const u = new URL(text.trim());
    if (/^https?:$/.test(u.protocol)) return u.origin;
    return u.protocol === 'imap:' && u.hostname ? imapOrigin(u.hostname, u.port ? Number(u.port) : undefined) : null;
  } catch {
    return null;
  }
}

/** IMAP のメールサーバーの宛先（使えるページの並びに入れる形） */
export const imapOrigin = (host: string, port?: number): string => `imap://${host.toLowerCase()}:${port ?? 993}`;

function originList(raw: unknown): string[] {
  const items = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,]+/) : [];
  const out: string[] = [];
  for (const x of items) {
    const o = typeof x === 'string' ? toOrigin(x) : null;
    if (o && !out.includes(o)) out.push(o);
  }
  return out;
}

/** 秘密の使えるページ。値と同じ側から読む（キーチェーンの値ならキーチェーン、環境変数の値なら環境変数） */
export function secretOrigins(name: string, source: SecretSource): string[] {
  assertSecretName(name);
  if (source === 'env') return originList(process.env[ORIGINS_ENV_PREFIX + name] ?? '');
  const raw = readKeyring(name, ORIGINS_SERVICE);
  if (!raw) return [];
  try {
    return originList(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** キーチェーンの秘密の使えるページを置き換える。空なら消す（どこにも入れられなくなる） */
export function setSecretOrigins(name: string, origins: string[]): void {
  assertSecretName(name);
  const list = originList(origins);
  if (list.length === 0) {
    removeKeyring(name, ORIGINS_SERVICE);
    return;
  }
  writeKeyring(name, JSON.stringify(list), ORIGINS_ENV_PREFIX + name, ORIGINS_SERVICE);
}

/**
 * origin のページに入れる値を解決する。使えるページに無ければ throw（値は返さない）。
 * 見つからなければ null（呼び出し側が「未登録」の案内を出す）。
 * **戻り値をログ・イベント・ファイルに出してはいけない。**
 */
export function resolveSecretFor(name: string, pageOrigin: string): ResolvedSecret | null {
  const secret = resolveSecret(name);
  if (!secret) return null;
  const allowed = secretOrigins(name, secret.source);
  if (allowed.includes(pageOrigin)) return secret;
  const how =
    secret.source === 'env'
      ? t('環境変数 {env} に足してください', { env: `${ORIGINS_ENV_PREFIX}${name}` })
      : t('右タブ「テストの材料」か `gnosis-echo secret allow {name} {origin}` で足してください', { name, origin: pageOrigin });
  throw new Error(
    allowed.length === 0
      ? t('秘密 "{name}" は使えるページが決まっていないので入れません（このページ: {origin}）。{how}', { name, origin: pageOrigin, how })
      : t('秘密 "{name}" はこのページ（{origin}）では使えません。使えるページ: {allowed}。{how}', { name, origin: pageOrigin, allowed: allowed.join(', '), how }),
  );
}

/**
 * valueFrom の参照名から値を解決する。キーチェーン → 環境変数 `GNOSIS_ECHO_SECRET_<名前>` の順。
 * 予約名・不正な名前は throw する（テスト資産が接続トークン等を引こうとした場合）。
 * **戻り値をログ・イベント・ファイルに出してはいけない。**
 */
export function resolveSecret(name: string): ResolvedSecret | null {
  assertSecretName(name);
  const stored = readKeyring(name);
  if (stored) return { name, value: stored, source: 'keyring' };
  const fromEnv = process.env[SECRET_ENV_PREFIX + name];
  if (fromEnv) return { name, value: fromEnv, source: 'env' };
  return null;
}

/** 保存されているか（値は返さない）。一覧表示用なので、使えない名前は未登録として返す。 */
export function hasSecret(name: string): SecretSource | null {
  if (secretNameProblem(name)) return null;
  try {
    return resolveSecret(name)?.source ?? null;
  } catch (e) {
    if (e instanceof KeychainValueBroken) return 'keyring'; // 項目はあるので、消す・入れ直すができるように出す
    throw e;
  }
}

// ---- ツール自身の秘密（接続トークン）----
// 名前はコード内の定数（connections.ts）だけが渡す。テスト資産由来の文字列を渡してはいけない。

function assertInternalName(name: string): void {
  if (!name.startsWith(RESERVED_PREFIX)) {
    throw new Error(t('内部の秘密は "{prefix}" で始まる名前にしてください: {name}', { prefix: RESERVED_PREFIX, name }));
  }
}

export function setInternalSecret(name: string, value: string): void {
  assertInternalName(name);
  writeKeyring(name, value, name);
}

export function deleteInternalSecret(name: string): boolean {
  assertInternalName(name);
  return removeKeyring(name);
}

/** キーチェーンの値。無ければ null、読めなければ（拒否・ロック）throw。無いのか読めないのかで動きを変えるとき用 */
export function readInternalSecretStrict(name: string): string | null {
  assertInternalName(name);
  return readSlot(name, SERVICE);
}

/**
 * ツール自身の秘密をキーチェーンだけから読む。無い（none）と、あるのに読めない（unreadable。別のアプリが作った項目で
 * 許可されなかった等）を分けて返す。読めないものを「無い」と取り違えて作り直す（上書きする）と、それで暗号化した物が開けなくなるため
 */
export function probeInternalSecret(name: string): SecretProbe {
  assertInternalName(name);
  if (!loadKeyring() && !vaultKeyFor(name)) return { state: 'unavailable' };
  return classifyKeychainRead(() => readSlot(name, SERVICE));
}

export type SecretProbe = { state: 'ok'; value: string } | { state: 'none' | 'unreadable' | 'unavailable' };

/** キーチェーンを読んだ結果の分類。「無い」と分かるときだけ none にし、それ以外の失敗は読めない扱い（作り直さない側に倒す） */
export function classifyKeychainRead(read: () => string | null): SecretProbe {
  try {
    const value = read();
    return value ? { state: 'ok', value } : { state: 'none' };
  } catch (e) {
    return isNoEntryError(e) ? { state: 'none' } : { state: 'unreadable' };
  }
}

/** キーチェーン → 同名の環境変数の順。 */
export function resolveInternalSecret(name: string): ResolvedSecret | null {
  assertInternalName(name);
  const stored = readKeyring(name);
  if (stored) return { name, value: stored, source: 'keyring' };
  const fromEnv = process.env[name];
  if (fromEnv) return { name, value: fromEnv, source: 'env' };
  return null;
}
