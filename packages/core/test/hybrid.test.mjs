// スマホのパスキー（hybrid）のパソコン側: QR・合図・握手・やりとりの形と、WebAuthn ⇄ CTAP2 の詰め替えのテスト。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  assertionFromCtap,
  bytesToDigits,
  cborDecode,
  cborEncode,
  clientDataJson,
  ctapGetAssertion,
  ctapMakeCredential,
  decodeTunnelDomain,
  hybridConnectUrl,
  hybridFrame,
  makeHybridQr,
  openHybridAdvert,
  readHybridFrame,
  readHybridHello,
  registrationFromCtap,
  respondHybridHandshakeForTest,
  sealHybridAdvertForTest,
  startHybridHandshake,
} from '../dist/index.js';

test('Chromium の試験と同じ値: 数字の列・中継サーバーの名前', () => {
  assert.equal(bytesToDigits(Buffer.from([0x61, 0x62, 255])), '16736865');
  assert.equal(decodeTunnelDomain(0), 'cable.ua5v.com');
  assert.equal(decodeTunnelDomain(1), 'cable.auth.com');
  assert.equal(decodeTunnelDomain(2), null);
  assert.equal(decodeTunnelDomain(266), 'cable.wufkweyy3uaxb.com');
});

test('QR: FIDO:/ と数字、中身は身元の鍵・秘密・頼みの種類', () => {
  const qr = makeHybridQr('get', 1_800_000_000_000);
  assert.match(qr.text, /^FIDO:\/\d+$/);
  const digits = qr.text.slice(6);
  const bytes = [];
  for (let i = 0; i < digits.length; i += 17) {
    let v = BigInt(digits.slice(i, i + 17));
    const n = { 3: 1, 5: 2, 8: 3, 10: 4, 13: 5, 15: 6, 17: 7 }[digits.slice(i, i + 17).length];
    for (let j = 0; j < n; j++) { bytes.push(Number(v & 255n)); v >>= 8n; }
  }
  const m = cborDecode(Buffer.from(bytes)).value;
  assert.equal(m.get(0).length, 33);
  assert.ok(m.get(1).equals(qr.secret));
  assert.equal(m.get(3), 1_800_000_000);
  assert.equal(m.get(5), 'ga');
});

test('合図を開き、握手して、暗号化したやりとりが往復できる', () => {
  const qr = makeHybridQr('create');
  const sealed = sealHybridAdvertForTest(qr, Buffer.from([0xab, 0xcd, 0xef]), 1);
  const advert = openHybridAdvert(sealed, qr);
  assert.equal(advert.domain, 'cable.auth.com');
  assert.match(hybridConnectUrl(advert, qr), /^wss:\/\/cable\.auth\.com\/cable\/connect\/ABCDEF\/[0-9A-F]{32}$/);
  // 別の QR 宛て・改ざんは開けない
  assert.equal(openHybridAdvert(sealed, makeHybridQr('create')), null);
  const broken = Buffer.from(sealed); broken[19] ^= 1;
  assert.equal(openHybridAdvert(broken, qr), null);
  const hs = startHybridHandshake(qr, advert);
  const phone = respondHybridHandshakeForTest(qr.identity.getPublicKey(), qr.secret, advert, hs.first);
  const mine = hs.finish(phone.resp);
  const hello = cborEncode(new Map([[1, Buffer.from([0xa0])], [3, ['ctap', 'dc']]]));
  assert.deepEqual(readHybridHello(mine.decrypt(phone.crypter.encrypt(hello))), { features: ['ctap', 'dc'], getInfo: Buffer.from([0xa0]) });
  const out = phone.crypter.decrypt(mine.encrypt(hybridFrame('ctap', Buffer.from([1, 2]))));
  assert.deepEqual(readHybridFrame(out), { type: 'ctap', payload: Buffer.from([1, 2]) });
  // 違う鍵の返事は握手で弾く
  assert.throws(() => respondHybridHandshakeForTest(makeHybridQr('get').identity.getPublicKey(), qr.secret, advert, startHybridHandshake(qr, advert).first));
  const hs2 = startHybridHandshake(qr, advert);
  const other = respondHybridHandshakeForTest(qr.identity.getPublicKey(), qr.secret, advert, startHybridHandshake(qr, advert).first);
  assert.throws(() => hs2.finish(other.resp));
});

// スマホ役: P-256 の鍵で authData と署名を作る
function phoneKey() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const cose = cborEncode(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
  return { publicKey, privateKey, cose };
}
const rpId = 'accounts.example.test';
const rpHash = crypto.createHash('sha256').update(rpId).digest();

test('作る: CTAP の頼みの形と、返事を RegistrationResponseJSON に（証明は伏せる）', () => {
  const opts = { challenge: Buffer.from('chal').toString('base64url'), rp: { name: '例' }, user: { id: Buffer.from('u1').toString('base64url'), name: 'a@example.test', displayName: 'A' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }], excludeCredentials: [{ type: 'public-key', id: 'AQID' }], extensions: { credProps: true } };
  const cdj = clientDataJson('create', opts.challenge, `https://${rpId}`);
  assert.deepEqual(JSON.parse(cdj), { type: 'webauthn.create', challenge: opts.challenge, origin: `https://${rpId}`, crossOrigin: false });
  const req = ctapMakeCredential(opts, rpId, crypto.createHash('sha256').update(cdj).digest());
  assert.equal(req[0], 1);
  const m = cborDecode(req.subarray(1)).value;
  assert.equal(m.get(2).get('id'), rpId);
  assert.ok(m.get(3).get('id').equals(Buffer.from('u1')));
  assert.ok(m.get(5)[0].get('id').equals(Buffer.from([1, 2, 3])));
  assert.equal(m.get(7).get('rk'), true);

  const k = phoneKey();
  const credId = crypto.randomBytes(20);
  const len = Buffer.alloc(2); len.writeUInt16BE(credId.length);
  const aaguid = Buffer.alloc(16, 7);
  const authData = Buffer.concat([rpHash, Buffer.from([0x5d]), Buffer.alloc(4), aaguid, len, credId, k.cose]);
  const resp = Buffer.concat([Buffer.from([0]), cborEncode(new Map([[1, 'packed'], [2, authData], [3, new Map([['alg', -7], ['sig', Buffer.from('s')]])]]))]);
  const j = registrationFromCtap(resp, { clientDataJSON: cdj, rpId, options: opts });
  assert.equal(j.id, credId.toString('base64url'));
  assert.deepEqual(j.clientExtensionResults, { credProps: { rk: true } });
  const att = cborDecode(Buffer.from(j.response.attestationObject, 'base64url')).value;
  assert.deepEqual([...att.keys()], ['fmt', 'attStmt', 'authData']);
  assert.equal(att.get('fmt'), 'none');
  assert.ok(att.get('authData').subarray(37, 53).equals(Buffer.alloc(16)));
  const spki = crypto.createPublicKey({ key: Buffer.from(j.response.publicKey, 'base64url'), format: 'der', type: 'spki' });
  assert.ok(spki.equals(k.publicKey));
  assert.equal(j.response.publicKeyAlgorithm, -7);
  // 別のサイトの鍵・もう登録してある・断られた
  const wrong = Buffer.concat([Buffer.from([0]), cborEncode(new Map([[1, 'none'], [2, Buffer.concat([crypto.randomBytes(32), authData.subarray(32)])], [3, new Map()]]))]);
  assert.throws(() => registrationFromCtap(wrong, { clientDataJSON: cdj, rpId, options: opts }), { domName: 'NotAllowedError' });
  assert.throws(() => registrationFromCtap(Buffer.from([0x19]), { clientDataJSON: cdj, rpId, options: opts }), { domName: 'InvalidStateError' });
  assert.throws(() => registrationFromCtap(Buffer.from([0x27]), { clientDataJSON: cdj, rpId, options: opts }), { domName: 'NotAllowedError' });
});

test('使う: CTAP の頼みの形と、返事を AuthenticationResponseJSON に（署名はそのサイトの鍵で検証できる）', () => {
  const k = phoneKey();
  const credId = crypto.randomBytes(16);
  const opts = { challenge: 'Y2hhbA', allowCredentials: [{ type: 'public-key', id: credId.toString('base64url') }] };
  const cdj = clientDataJson('get', opts.challenge, `https://${rpId}`);
  const hash = crypto.createHash('sha256').update(cdj).digest();
  const req = cborDecode(ctapGetAssertion(opts, rpId, hash).subarray(1)).value;
  assert.equal(req.get(1), rpId);
  assert.ok(req.get(3)[0].get('id').equals(credId));
  const authData = Buffer.concat([rpHash, Buffer.from([0x05]), Buffer.from([0, 0, 0, 1])]);
  const sig = crypto.sign('sha256', Buffer.concat([authData, hash]), k.privateKey);
  // 指名が 1 つなので、スマホは id を省いている
  const resp = Buffer.concat([Buffer.from([0]), cborEncode(new Map([[2, authData], [3, sig], [4, new Map([['id', Buffer.from('u1')]])]]))]);
  const j = assertionFromCtap(resp, { clientDataJSON: cdj, rpId, options: opts });
  assert.equal(j.id, credId.toString('base64url'));
  assert.equal(j.response.userHandle, Buffer.from('u1').toString('base64url'));
  const signed = Buffer.concat([Buffer.from(j.response.authenticatorData, 'base64url'), crypto.createHash('sha256').update(Buffer.from(j.response.clientDataJSON, 'base64url')).digest()]);
  assert.ok(crypto.verify('sha256', signed, k.publicKey, Buffer.from(j.response.signature, 'base64url')));
  assert.throws(() => assertionFromCtap(Buffer.from([0x2e]), { clientDataJSON: cdj, rpId, options: { challenge: 'x' } }), { domName: 'NotAllowedError' });
});
