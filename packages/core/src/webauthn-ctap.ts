import { t } from './i18n';
import crypto from 'node:crypto';
import { cborDecode, cborEncode, cborMap, type CborValue } from './cbor';

/**
 * ページの頼み（WebAuthn の create / get）と、スマホへの頼み（CTAP2 の makeCredential / getAssertion）の詰め替え。
 * スマホのパスキーを使うとき、ブラウザの役（clientDataJSON を作る・返事を WebAuthn の形にする）は echo がする。
 *
 * ページとのやりとりは WebAuthn の JSON の形（バイト列は base64url。PublicKeyCredentialCreationOptionsJSON /
 * RegistrationResponseJSON など）。origin はページが言うものでなく、main が送り主のページから決めたものを使う。
 */
export type CredentialDescriptorJSON = { type: string; id: string; transports?: string[] };

export type CreateOptionsJSON = {
  challenge: string;
  rp: { id?: string; name: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: Array<{ type: string; alg: number }>;
  excludeCredentials?: CredentialDescriptorJSON[];
  authenticatorSelection?: { residentKey?: string; requireResidentKey?: boolean; userVerification?: string; authenticatorAttachment?: string };
  attestation?: string;
  extensions?: Record<string, unknown>;
};

export type GetOptionsJSON = {
  challenge: string;
  rpId?: string;
  allowCredentials?: CredentialDescriptorJSON[];
  userVerification?: string;
  extensions?: Record<string, unknown>;
};

export type CredentialJSON = {
  id: string;
  rawId: string;
  type: 'public-key';
  authenticatorAttachment: 'cross-platform';
  clientExtensionResults: Record<string, unknown>;
  response: {
    clientDataJSON: string;
    authenticatorData: string;
    /** 作ったとき */
    attestationObject?: string;
    transports?: string[];
    publicKey?: string | null;
    publicKeyAlgorithm?: number;
    /** 使ったとき */
    signature?: string;
    userHandle?: string | null;
  };
};

/** ページに返す失敗（DOMException の名前） */
export class PasskeyRequestError extends Error {
  constructor(
    readonly domName: 'NotAllowedError' | 'InvalidStateError' | 'NotSupportedError' | 'AbortError' | 'SecurityError',
    message: string,
  ) {
    super(message);
  }
}

const b64u = (b: Buffer) => b.toString('base64url');
const fromB64u = (s: string) => Buffer.from(s, 'base64url');

export function clientDataJson(kind: 'create' | 'get', challenge: string, origin: string): Buffer {
  return Buffer.from(JSON.stringify({ type: kind === 'create' ? 'webauthn.create' : 'webauthn.get', challenge, origin, crossOrigin: false }), 'utf8');
}

const descriptors = (list: CredentialDescriptorJSON[] | undefined): CborValue[] =>
  (list ?? []).filter((c) => c.type === 'public-key').map((c) => new Map<CborValue, CborValue>([['id', fromB64u(c.id)], ['type', 'public-key']]));

/** CTAP2 の authenticatorMakeCredential（コマンドの 1 バイト＋CBOR） */
export function ctapMakeCredential(o: CreateOptionsJSON, rpId: string, clientDataHash: Buffer): Buffer {
  const req = new Map<CborValue, CborValue>([
    [1, clientDataHash],
    [2, new Map<CborValue, CborValue>([['id', rpId], ['name', o.rp.name || rpId]])],
    [3, new Map<CborValue, CborValue>([['id', fromB64u(o.user.id)], ['name', o.user.name], ['displayName', o.user.displayName || o.user.name]])],
    [4, o.pubKeyCredParams.filter((p) => p.type === 'public-key').map((p) => new Map<CborValue, CborValue>([['alg', p.alg], ['type', 'public-key']]))],
    // スマホのパスキーはいつも見つけられる鍵（resident）
    [7, new Map<CborValue, CborValue>([['rk', true]])],
  ]);
  const exclude = descriptors(o.excludeCredentials);
  if (exclude.length > 0) req.set(5, exclude);
  return Buffer.concat([Buffer.from([0x01]), cborEncode(req)]);
}

/** CTAP2 の authenticatorGetAssertion */
export function ctapGetAssertion(o: GetOptionsJSON, rpId: string, clientDataHash: Buffer): Buffer {
  const req = new Map<CborValue, CborValue>([
    [1, rpId],
    [2, clientDataHash],
  ]);
  const allow = descriptors(o.allowCredentials);
  if (allow.length > 0) req.set(3, allow);
  return Buffer.concat([Buffer.from([0x02]), cborEncode(req)]);
}

function statusError(status: number, kind: 'create' | 'get'): PasskeyRequestError {
  // 0x19 = CREDENTIAL_EXCLUDED（もう登録してある）
  if (status === 0x19 && kind === 'create') return new PasskeyRequestError('InvalidStateError', t('このスマホのパスキーはもう登録されています'));
  if (status === 0x26) return new PasskeyRequestError('NotSupportedError', t('スマホが使えない鍵の種類です'));
  return new PasskeyRequestError('NotAllowedError', t('スマホで断られました（0x{code}）', { code: status.toString(16) }));
}

type AuthData = { rpIdHash: Buffer; flags: number; credentialId: Buffer | null; coseKey: Map<CborValue, CborValue> | null; aaguidAt: number };

function parseAuthData(a: Buffer): AuthData {
  if (a.length < 37) throw new PasskeyRequestError('NotAllowedError', t('スマホの返事が読めません'));
  const flags = a[32];
  if (!(flags & 0x40)) return { rpIdHash: a.subarray(0, 32), flags, credentialId: null, coseKey: null, aaguidAt: -1 };
  const len = a.readUInt16BE(53);
  const credentialId = a.subarray(55, 55 + len);
  const coseKey = cborMap(cborDecode(a.subarray(55 + len)).value);
  return { rpIdHash: a.subarray(0, 32), flags, credentialId, coseKey, aaguidAt: 37 };
}

/** COSE の公開鍵を SPKI（DER）に。知らない形なら null（ページの getPublicKey() も null を返す） */
export function coseToSpki(cose: Map<CborValue, CborValue>): Buffer | null {
  const kty = cose.get(1);
  const b = (k: number) => {
    const v = cose.get(k);
    return Buffer.isBuffer(v) ? b64u(v) : undefined;
  };
  let jwk: crypto.JsonWebKey | null = null;
  if (kty === 2 && cose.get(-1) === 1) jwk = { kty: 'EC', crv: 'P-256', x: b(-2), y: b(-3) };
  else if (kty === 1 && cose.get(-1) === 6) jwk = { kty: 'OKP', crv: 'Ed25519', x: b(-2) };
  else if (kty === 3) jwk = { kty: 'RSA', n: b(-1), e: b(-2) };
  if (!jwk) return null;
  try {
    return crypto.createPublicKey({ key: jwk, format: 'jwk' }).export({ type: 'spki', format: 'der' });
  } catch {
    return null;
  }
}

function checkCtap(payload: Buffer, kind: 'create' | 'get'): Map<CborValue, CborValue> {
  if (payload.length === 0) throw new PasskeyRequestError('NotAllowedError', t('スマホの返事が空です'));
  if (payload[0] !== 0) throw statusError(payload[0], kind);
  const m = cborMap(cborDecode(payload.subarray(1)).value);
  if (!m) throw new PasskeyRequestError('NotAllowedError', t('スマホの返事が読めません'));
  return m;
}

const sha256 = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest();

/** makeCredential の返事（状態の 1 バイト＋CBOR）を、ページに返す RegistrationResponseJSON に */
export function registrationFromCtap(payload: Buffer, ctx: { clientDataJSON: Buffer; rpId: string; options: CreateOptionsJSON }): CredentialJSON {
  const m = checkCtap(payload, 'create');
  let fmt = m.get(1);
  let authData = m.get(2);
  let attStmt = m.get(3);
  if (typeof fmt !== 'string' || !Buffer.isBuffer(authData)) throw new PasskeyRequestError('NotAllowedError', t('スマホの返事が読めません'));
  const ad = parseAuthData(authData);
  if (!ad.rpIdHash.equals(sha256(ctx.rpId))) throw new PasskeyRequestError('NotAllowedError', t('スマホが別のサイトの鍵を返しました'));
  if (!ad.credentialId || !ad.coseKey) throw new PasskeyRequestError('NotAllowedError', t('スマホが鍵を返しませんでした'));
  const attestation = ctx.options.attestation ?? 'none';
  if (fmt !== 'none' && attestation !== 'direct' && attestation !== 'enterprise') {
    // ページが証明を求めていなければ、ブラウザと同じく「証明なし」にして機種（AAGUID）も伏せる
    fmt = 'none';
    attStmt = new Map();
    authData = Buffer.from(authData);
    authData.fill(0, ad.aaguidAt, ad.aaguidAt + 16);
  }
  const attestationObject = cborEncode(new Map<CborValue, CborValue>([['fmt', fmt], ['attStmt', attStmt instanceof Map ? attStmt : new Map()], ['authData', authData]]));
  const alg = ad.coseKey.get(3);
  const spki = coseToSpki(ad.coseKey);
  const ext: Record<string, unknown> = {};
  if (ctx.options.extensions && 'credProps' in ctx.options.extensions) ext.credProps = { rk: true };
  return {
    id: b64u(ad.credentialId),
    rawId: b64u(ad.credentialId),
    type: 'public-key',
    authenticatorAttachment: 'cross-platform',
    clientExtensionResults: ext,
    response: {
      clientDataJSON: b64u(ctx.clientDataJSON),
      authenticatorData: b64u(authData),
      attestationObject: b64u(attestationObject),
      transports: ['hybrid', 'internal'],
      publicKey: spki ? b64u(spki) : null,
      publicKeyAlgorithm: typeof alg === 'number' ? alg : -7,
    },
  };
}

/** getAssertion の返事を、ページに返す AuthenticationResponseJSON に */
export function assertionFromCtap(payload: Buffer, ctx: { clientDataJSON: Buffer; rpId: string; options: GetOptionsJSON }): CredentialJSON {
  const m = checkCtap(payload, 'get');
  const authData = m.get(2);
  const signature = m.get(3);
  if (!Buffer.isBuffer(authData) || !Buffer.isBuffer(signature)) throw new PasskeyRequestError('NotAllowedError', t('スマホの返事が読めません'));
  if (!parseAuthData(authData).rpIdHash.equals(sha256(ctx.rpId))) throw new PasskeyRequestError('NotAllowedError', t('スマホが別のサイトの鍵を返しました'));
  // 指名が 1 つだけのとき、スマホは鍵の id を省いてよい
  const cred = cborMap(m.get(1));
  const credId = cred && Buffer.isBuffer(cred.get('id')) ? (cred.get('id') as Buffer) : ctx.options.allowCredentials?.length === 1 ? fromB64u(ctx.options.allowCredentials[0].id) : null;
  if (!credId) throw new PasskeyRequestError('NotAllowedError', t('スマホが鍵の id を返しませんでした'));
  const user = cborMap(m.get(4));
  const userId = user?.get('id');
  return {
    id: b64u(credId),
    rawId: b64u(credId),
    type: 'public-key',
    authenticatorAttachment: 'cross-platform',
    clientExtensionResults: {},
    response: {
      clientDataJSON: b64u(ctx.clientDataJSON),
      authenticatorData: b64u(authData),
      signature: b64u(signature),
      userHandle: Buffer.isBuffer(userId) ? b64u(userId) : null,
    },
  };
}
