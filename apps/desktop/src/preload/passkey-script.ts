import { contextBridge, ipcRenderer } from 'electron';

/**
 * パスキーを作る・使う頼み（navigator.credentials.create / get）を echo に通す。
 *
 * Electron の Chromium は Mac のパスキーにもスマホにもつながらないので、ページの世界の create / get を包み、main に頼む:
 * - echo の鍵で（main が Touch ID / Mac のパスワードで確認してから、そのタブの仮想の認証器を押された状態にする）→
 *   包みが本物の create / get を呼び、終わったら知らせる。使うときに allowCredentials が空なら、echo が持つその rpId の
 *   鍵の id を入れる（Electron には鍵を選ぶ画面が無く、空のままだと断られる）
 * - スマホで（main が枠に QR を出し、スマホとつないで頼む）→ 返事（WebAuthn の JSON）を PublicKeyCredential の形にして返す
 * 断られた・やめたときは DOMException。main を呼ぶ関数は包みの中にだけあり、ページからは見えない。
 * 入力欄の候補に出す頼み（mediation: 'conditional'）: Electron に候補の画面が無いので、main に「このサイトのパスキーを出せる」と
 * 知らせて待つ（保存したログインと同じ扱い。テスト先は自動ログイン、共通のセッションは枠の「ログインする」で選ばれたら、
 * 人に確認してから echo の鍵で返す）。ページが取り消したら知らせを消す。
 */
type BeginResult =
  | { mode: 'echo'; ids: string[] }
  | { mode: 'phone'; credential: CredentialJSON }
  | { mode: 'error'; error: string; message: string };
type CredentialJSON = {
  id: string;
  rawId: string;
  type: string;
  authenticatorAttachment: string;
  clientExtensionResults: Record<string, unknown>;
  response: Record<string, unknown> & { clientDataJSON: string; authenticatorData: string; attestationObject?: string; transports?: string[]; publicKey?: string | null; publicKeyAlgorithm?: number; signature?: string; userHandle?: string | null };
};
type Begin = (kind: 'create' | 'get' | 'offer', rpId: string, allow: string[], options: unknown) => Promise<BeginResult>;

export function installPasskeyGuard(): void {
  contextBridge.executeInMainWorld({
    func: (begin: Begin, end: () => void, cancel: () => void) => {
      const container = navigator.credentials;
      if (!container || typeof PublicKeyCredential === 'undefined') return;
      const create = container.create.bind(container);
      const get = container.get.bind(container);
      const bytes = (b: BufferSource) => (b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength));
      const toB64 = (b: BufferSource) => {
        let s = '';
        for (const ch of bytes(b)) s += String.fromCharCode(ch);
        return btoa(s);
      };
      const toB64u = (b: BufferSource) => toB64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const fromB64 = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
      const fromB64u = (s: string) => fromB64(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)).buffer as ArrayBuffer;
      const fail = (name: string, message?: string) => new DOMException(message || 'The operation either timed out or was not allowed.', name);
      const descriptors = (list: readonly PublicKeyCredentialDescriptor[] | undefined) =>
        (list ?? []).map((c) => ({ type: c.type, id: toB64u(c.id), ...(c.transports ? { transports: [...c.transports] } : {}) }));
      // 拡張は JSON で表せるものだけ渡す（バイト列を持つものは落とす）
      const extensions = (ext: unknown) => {
        try {
          return ext ? (JSON.parse(JSON.stringify(ext)) as Record<string, unknown>) : undefined;
        } catch {
          return undefined;
        }
      };
      const creationJSON = (pk: PublicKeyCredentialCreationOptions) => ({
        challenge: toB64u(pk.challenge),
        rp: { id: pk.rp.id, name: pk.rp.name },
        user: { id: toB64u(pk.user.id), name: pk.user.name, displayName: pk.user.displayName },
        pubKeyCredParams: pk.pubKeyCredParams.map((p) => ({ type: p.type, alg: p.alg })),
        excludeCredentials: descriptors(pk.excludeCredentials),
        authenticatorSelection: pk.authenticatorSelection ? { ...pk.authenticatorSelection } : undefined,
        attestation: pk.attestation,
        extensions: extensions(pk.extensions),
      });
      const requestJSON = (pk: PublicKeyCredentialRequestOptions) => ({
        challenge: toB64u(pk.challenge),
        rpId: pk.rpId,
        allowCredentials: descriptors(pk.allowCredentials),
        userVerification: pk.userVerification,
        extensions: extensions(pk.extensions),
      });
      // スマホの返事を PublicKeyCredential の形に（プロトタイプは本物、値は自分の持ち物として載せる）
      const own = (o: object, props: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(props)) Object.defineProperty(o, k, { value: v, enumerable: typeof v !== 'function', configurable: true });
        return o;
      };
      const credentialOf = (j: CredentialJSON): Credential => {
        const r = j.response;
        const response = r.attestationObject
          ? own(Object.create(AuthenticatorAttestationResponse.prototype), {
              clientDataJSON: fromB64u(r.clientDataJSON),
              attestationObject: fromB64u(r.attestationObject),
              getTransports: () => [...(r.transports ?? [])],
              getAuthenticatorData: () => fromB64u(r.authenticatorData),
              getPublicKey: () => (r.publicKey ? fromB64u(r.publicKey) : null),
              getPublicKeyAlgorithm: () => r.publicKeyAlgorithm ?? -7,
            })
          : own(Object.create(AuthenticatorAssertionResponse.prototype), {
              clientDataJSON: fromB64u(r.clientDataJSON),
              authenticatorData: fromB64u(r.authenticatorData),
              signature: fromB64u(r.signature ?? ''),
              userHandle: r.userHandle ? fromB64u(r.userHandle) : null,
            });
        return own(Object.create(PublicKeyCredential.prototype), {
          id: j.id,
          rawId: fromB64u(j.rawId),
          type: 'public-key',
          authenticatorAttachment: j.authenticatorAttachment,
          response,
          getClientExtensionResults: () => JSON.parse(JSON.stringify(j.clientExtensionResults)) as AuthenticationExtensionsClientOutputs,
          toJSON: () => JSON.parse(JSON.stringify(j)) as unknown,
        }) as Credential;
      };
      // ページが取り消したら（AbortSignal）echo の QR も閉じる
      const ask = async (kind: 'create' | 'get' | 'offer', rpId: string, allow: string[], json: unknown, signal: AbortSignal | undefined) => {
        if (signal?.aborted) throw signal.reason ?? fail('AbortError', 'The operation was aborted.');
        const onAbort = () => cancel();
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
          const r = await begin(kind, rpId, allow, json);
          if (signal?.aborted) throw signal.reason ?? fail('AbortError', 'The operation was aborted.');
          return r;
        } finally {
          signal?.removeEventListener('abort', onAbort);
        }
      };
      container.create = async (options?: CredentialCreationOptions) => {
        const pk = options?.publicKey;
        if (!pk) return create(options);
        const r = await ask('create', pk.rp?.id || location.hostname, [], creationJSON(pk), options?.signal);
        if (r.mode === 'error') throw fail(r.error, r.message);
        if (r.mode === 'phone') return credentialOf(r.credential);
        try {
          return await create(options);
        } finally {
          end();
        }
      };
      container.get = async (options?: CredentialRequestOptions) => {
        const pk = options?.publicKey;
        if (!pk) return get(options);
        const allow = (pk.allowCredentials ?? []).map((c) => toB64(c.id));
        if (options?.mediation === 'conditional') {
          // 選ばれるまで待つ（選ばれたら確認済みで、echo の鍵の id が返る）。選ばれたら候補の画面の無い、ふつうの頼みで echo の鍵に署名させる
          const r = await ask('offer', pk.rpId || location.hostname, allow, null, options.signal);
          if (r.mode === 'error') throw fail(r.error, r.message);
          if (r.mode === 'phone') return credentialOf(r.credential);
          const { mediation: _m, ...rest } = options;
          const next = { ...rest, publicKey: { ...pk, allowCredentials: allow.length > 0 ? pk.allowCredentials : r.ids.map((id) => ({ type: 'public-key' as const, id: fromB64(id) })) } };
          try {
            return await get(next);
          } finally {
            end();
          }
        }
        const r = await ask('get', pk.rpId || location.hostname, allow, requestJSON(pk), options?.signal);
        if (r.mode === 'error') throw fail(r.error, r.message);
        if (r.mode === 'phone') return credentialOf(r.credential);
        const next = allow.length > 0 ? options : { ...options, publicKey: { ...pk, allowCredentials: r.ids.map((id) => ({ type: 'public-key' as const, id: fromB64(id) })) } };
        try {
          return await get(next);
        } finally {
          end();
        }
      };
    },
    args: [
      ((kind, rpId, allow, options) => ipcRenderer.invoke('browser:passkeyBegin', kind, String(rpId), allow, options)) as Begin,
      () => ipcRenderer.send('browser:passkeyEnd'),
      () => ipcRenderer.send('browser:passkeyCancel'),
    ],
  });
}
