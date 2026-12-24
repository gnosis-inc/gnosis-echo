const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const algorithms = { SHA1: 'SHA-1', SHA256: 'SHA-256', SHA512: 'SHA-512' };

export function parse(input) {
  const uri = /^otpauth:/i.test(input) ? new URL(input) : null;
  if (uri && uri.host.toLowerCase() !== 'totp') throw Error();
  const param = name => uri?.searchParams.get(name);
  const secret = (uri ? param('secret') : input).replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
  const digits = Number(param('digits') ?? 6);
  const period = Number(param('period') ?? 30);
  const algorithm = algorithms[(param('algorithm') ?? 'SHA1').toUpperCase()];
  if (!algorithm || ![6, 7, 8].includes(digits) || !Number.isSafeInteger(period) || period <= 0) throw Error();
  if (!/^[A-Z2-7]+$/.test(secret) || [1, 3, 6].includes(secret.length % 8)) throw Error();
  const label = decodeURIComponent(uri?.pathname.slice(1) ?? '');
  const split = label.indexOf(':');
  const site = param('issuer') || (split < 0 ? '' : label.slice(0, split));
  return { site, user: label.slice(split + 1).trim(), secret, digits, period, algorithm };
}

export async function code({ secret, algorithm, period, digits }, now) {
  const bytes = [];
  let bits = 0, buffer = 0;
  for (const letter of secret) {
    buffer = (buffer << 5) | alphabet.indexOf(letter);
    bits += 5;
    if (bits >= 8) bytes.push((buffer >>> (bits -= 8)) & 255);
  }
  const counter = new DataView(new ArrayBuffer(8));
  counter.setBigUint64(0, BigInt(Math.floor(now / 1000 / period)));
  const key = await crypto.subtle.importKey('raw', new Uint8Array(bytes), { name: 'HMAC', hash: algorithm }, false, ['sign']);
  const hash = new DataView(await crypto.subtle.sign('HMAC', key, counter));
  const offset = hash.getUint8(hash.byteLength - 1) & 15;
  return String((hash.getUint32(offset) & 0x7fffffff) % 10 ** digits).padStart(digits, '0');
}
