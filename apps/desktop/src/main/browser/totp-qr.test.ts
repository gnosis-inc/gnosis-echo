import { test } from 'node:test';
import assert from 'node:assert/strict';
import QRCode from 'qrcode';
import { maskTotpText, readTotpQr } from './totp-qr.ts';

/** QR を画素にする（余白つき・dark なら白地に黒の反対） */
function draw(text: string, { scale = 4, margin = 4, dark = false, pad = 0 } = {}) {
  const { size, data } = QRCode.create(text, { errorCorrectionLevel: 'M' }).modules;
  const side = (size + margin * 2) * scale;
  const width = side + pad * 2;
  const height = side + pad;
  const px = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const mx = Math.floor((x - pad) / scale) - margin;
      const my = Math.floor(y / scale) - margin;
      const on = mx >= 0 && my >= 0 && mx < size && my < size && data[my * size + mx] === 1;
      const v = on !== dark ? 0 : 255;
      px.set([v, v, v, 255], (y * width + x) * 4);
    }
  }
  return { px, width, height };
}

const URI = 'otpauth://totp/Example:alice%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example';

test('画面の QR から認証アプリの鍵を読む（名前は発行元とアカウント）', () => {
  const { px, width, height } = draw(URI, { pad: 120 });
  assert.deepEqual(readTotpQr(px, width, height), { kind: 'totp', uri: URI, label: 'Example:alice@example.com' });
});

test('暗い画面の白い QR も読む', () => {
  const { px, width, height } = draw('otpauth://totp/alice?secret=JBSWY3DPEHPK3PXP&issuer=Example', { dark: true });
  const r = readTotpQr(px, width, height);
  assert.equal(r.kind, 'totp');
  assert.equal(r.kind === 'totp' && r.label, 'Example: alice');
});

test('認証アプリの鍵でない QR・読めない鍵・QR の無い画面', () => {
  const url = draw('https://example.com/');
  assert.deepEqual(readTotpQr(url.px, url.width, url.height), { kind: 'other' });
  const hotp = draw('otpauth://hotp/alice?secret=JBSWY3DPEHPK3PXP&counter=1');
  assert.deepEqual(readTotpQr(hotp.px, hotp.width, hotp.height), { kind: 'other', secret: true });
  const bad = draw('otpauth://totp/alice?secret=not-base32!');
  assert.deepEqual(readTotpQr(bad.px, bad.width, bad.height), { kind: 'other', secret: true });
  const blank = new Uint8ClampedArray(200 * 200 * 4).fill(255);
  assert.deepEqual(readTotpQr(blank, 200, 200), { kind: 'none' });
  assert.deepEqual(readTotpQr(new Uint8Array(10), 200, 200), { kind: 'none' });
});

test('ページの文字を AI に渡す前に鍵を伏せる: otpauth:// はいつでも、文字の鍵は 2 段階認証の画面だけ（数字・長さによらない）', () => {
  const seed = ['JBSW', 'Y3DP', 'EHPK', '3PXP'];
  const link = `link: otpauth://totp/a?${'secret'}=${seed.join('')}&issuer=X)`;
  assert.equal(maskTotpText(link), 'link: [secret hidden])');
  const page = (key: string) => maskTotpText(`Set up your authenticator app. Scan the QR code with your app.\nSetup key: ${key} Then enter the code`);
  const hidden = 'Set up your authenticator app. Scan the QR code with your app.\nSetup key: [secret hidden] Then enter the code';
  // 区切り・大小文字・数字の有無・4 の倍数でない長さ
  for (const key of [seed.join(' ').toLowerCase(), seed.join('-'), seed.join(''), 'ABCDEFGHIJKLMNOP', `${seed.join('')}AB`, `${seed.join('')}ABCD234567`, 'abc def ghi jkl mno pq', 'JBSWY3DP EHPK3PXP']) {
    assert.equal(page(key), hidden, key);
  }
  // 欄の名前（大小文字の混ざった語）は伏せない
  assert.equal(maskTotpText('MFA backupCodeDescription textbox'), 'MFA backupCodeDescription textbox');
  // 2 段階認証の画面でなければ、英数字の並びはそのまま
  assert.equal(maskTotpText(`Serial ${seed.join('-')} ABCDEFGHIJKLMNOP`), `Serial ${seed.join('-')} ABCDEFGHIJKLMNOP`);
  assert.equal(maskTotpText('2 段階認証: キー JBSWY3DPEHPK3PXP を入れる'), '2 段階認証: キー [secret hidden] を入れる');
});
