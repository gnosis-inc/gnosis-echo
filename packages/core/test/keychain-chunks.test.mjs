// 1 件に収まらない値を分けて置く。本物のキーチェーンには触らず、上限つきの代役で試す（Windows の CI だけ本物も試す）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deleteInternalSecret, readInternalSecretStrict, setInternalSecret } from '../dist/index.js';
import { KeychainRemoveFailed, KeychainValueBroken, readKeychainValue, removeKeychainValue, splitForKeychain, writeKeychainValue } from '../dist/keychain-chunks.js';

const LIMIT = 60; // 目印（40 文字）より長く

function fakeKeychain(limit = LIMIT) {
  const items = new Map();
  const key = (s, a) => `${s}|${a}`;
  return {
    items,
    failSetAfter: Infinity,
    get: (s, a) => items.get(key(s, a)) ?? null,
    set(s, a, v) {
      if (this.failSetAfter-- <= 0) throw new Error('set failed');
      if (v.length > limit) throw new Error('longer than the platform limit');
      items.set(key(s, a), v);
    },
    remove: (s, a) => items.delete(key(s, a)),
  };
}
const write = (k, v, limit = LIMIT) => writeKeychainValue(k, 'svc', 'NAME', v, limit);
const read = (k, limit = LIMIT) => readKeychainValue(k, 'svc', 'NAME', limit);
const LONG = 'x'.repeat(150);

test('上限を超えない値は今までどおり 1 件に置く', () => {
  const k = fakeKeychain();
  write(k, 'a'.repeat(LIMIT));
  assert.equal(k.items.size, 1);
  assert.equal(k.items.get('svc|NAME'), 'a'.repeat(LIMIT));
  assert.equal(read(k), 'a'.repeat(LIMIT));
});

test('上限を超える値は分けて置き、読み戻せる。どの項目も上限内', () => {
  const k = fakeKeychain();
  write(k, LONG);
  assert.equal(k.items.size, 4); // 目印 + 中身 3 件
  assert.equal(read(k), LONG);
  assert.ok(!k.items.get('svc|NAME').includes('x'), '元の名前の項目に値を置かない');
});

test('Windows の上限で 2400 文字のキーを保存して読み戻せる', () => {
  const k = fakeKeychain(1280);
  const key = JSON.stringify({ private_key: 'k'.repeat(2400) });
  write(k, key, 1280);
  assert.equal(read(k, 1280), key);
});

test('文字をサロゲートペアの間で切らない', () => {
  const value = '😀'.repeat(20);
  const parts = splitForKeychain(value, 5);
  assert.ok(parts.every((p) => p.length <= 5 && p.isWellFormed()));
  assert.equal(parts.join(''), value);
});

test('上書き: 長い → 長い・長い → 短い で古い中身が残らない', () => {
  const k = fakeKeychain();
  write(k, LONG);
  write(k, 'y'.repeat(150));
  assert.equal(read(k), 'y'.repeat(150));
  assert.equal(k.items.size, 4);
  write(k, 'short');
  assert.equal(read(k), 'short');
  assert.equal(k.items.size, 1);
});

test('途中で書けなくても前の値が残り、書きかけも残らない', () => {
  const k = fakeKeychain();
  write(k, LONG);
  const before = new Map(k.items);
  for (const failAfter of [0, 1, 3]) {
    k.failSetAfter = failAfter;
    assert.throws(() => write(k, 'z'.repeat(150)), /set failed/);
    k.failSetAfter = Infinity;
    assert.deepEqual(k.items, before);
    assert.equal(read(k), LONG);
  }
});

test('中身が欠けていたら、欠けた値を返さず throw する（「無い」と分かる言葉を含めない）', () => {
  const k = fakeKeychain();
  write(k, LONG);
  const piece = [...k.items.keys()].find((x) => x !== 'svc|NAME');
  k.items.delete(piece);
  assert.throws(() => read(k), (e) => e instanceof KeychainValueBroken && !/no matching entry|not found/i.test(e.message));
  const notFound = fakeKeychain();
  write(notFound, LONG);
  notFound.get = (s, a) => {
    if (a === 'NAME') return notFound.items.get('svc|NAME');
    throw new Error('No matching entry found');
  };
  assert.throws(() => read(notFound), (e) => e instanceof KeychainValueBroken && !/no matching entry|not found/i.test(e.message));
});

test('目印と同じ形で始まる値も、そのまま読み戻せる', () => {
  const k = fakeKeychain(100);
  for (const value of ['gnosis-echo-chunks:v1:a:1:0123456789abcdef', 'gnosis-echo-chunks:other']) {
    write(k, value, 100);
    assert.equal(read(k, 100), value);
  }
});

test('消すと中身も残らない。前に落ちた書き込みの残骸も消える', () => {
  const k = fakeKeychain();
  write(k, LONG);
  k.items.set('svc-chunks|NAME#b#31', 'leftover');
  assert.equal(removeKeychainValue(k, 'svc', 'NAME', LIMIT), true);
  assert.equal(k.items.size, 0);
  assert.equal(read(k), null);
});

test('中身を消せなければ目印を残して失敗を返す。やり直せば消える', () => {
  const k = fakeKeychain();
  write(k, LONG);
  const remove = k.remove;
  k.remove = () => {
    throw new Error('access denied');
  };
  assert.throws(() => removeKeychainValue(k, 'svc', 'NAME', LIMIT));
  assert.ok(k.items.has('svc|NAME'));
  k.remove = remove;
  assert.equal(removeKeychainValue(k, 'svc', 'NAME', LIMIT), true);
  assert.equal(k.items.size, 0);
});

test('無い項目を消すと throw する実装でも、消せた扱いにする', () => {
  const k = fakeKeychain();
  write(k, LONG);
  const remove = k.remove;
  k.remove = (s, a) => {
    if (!k.items.has(`${s}|${a}`)) throw new Error('No matching entry found in secure storage');
    return remove(s, a);
  };
  assert.equal(removeKeychainValue(k, 'svc', 'NAME', LIMIT), true);
  assert.equal(k.items.size, 0);
});

test('長すぎる値は項目を 1 つも作らずに断る（値を文面に出さない）', () => {
  const k = fakeKeychain();
  assert.throws(() => write(k, 's'.repeat(LIMIT * 32 + 1)), (e) => !e.message.includes('sss'));
  assert.equal(k.items.size, 0);
  write(k, 's'.repeat(LIMIT * 32));
  assert.equal(read(k).length, LIMIT * 32);
});

test('目印を読めないときは書かない（今の値の組を壊さない）', () => {
  const k = fakeKeychain();
  write(k, LONG);
  const get = k.get;
  k.get = () => {
    throw new Error('access denied');
  };
  assert.throws(() => write(k, 'y'.repeat(150)), /access denied/);
  k.get = get;
  assert.equal(read(k), LONG);
});

test('読む間に別のプロセスが書き換えても、新しい値を読み直す。組の違う中身は混ぜない', () => {
  const k = fakeKeychain();
  write(k, LONG);
  const get = k.get;
  let first = true;
  k.get = (s, a) => {
    const v = get(s, a);
    if (first && a === 'NAME') {
      first = false;
      k.get = get;
      write(k, 'y'.repeat(150));
      k.get = (s2, a2) => get(s2, a2);
    }
    return v;
  };
  assert.equal(read(k), 'y'.repeat(150));
  // 同じ組に別の値の中身が入っていたら返さない
  const piece = [...k.items.keys()].find((x) => x.endsWith('#0'));
  k.items.set(piece, 'z'.repeat(LIMIT));
  assert.throws(() => read(k), KeychainValueBroken);
});

test('別のプロセスが同時に上書き・削除しても、最後の値を読める（値が壊れない）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-chunks-'));
  const lib = new URL('../dist/keychain-chunks.js', import.meta.url).href;
  // ファイルを項目にした、プロセスをまたげる代役
  const slots = `
    import fs from 'node:fs';
    import path from 'node:path';
    const file = (s, a) => path.join(${JSON.stringify(dir)}, encodeURIComponent(s + '|' + a));
    export const slots = {
      get: (s, a) => { try { return fs.readFileSync(file(s, a), 'utf8'); } catch { return null; } },
      set: (s, a, v) => fs.writeFileSync(file(s, a), v),
      remove: (s, a) => { try { fs.rmSync(file(s, a)); return true; } catch { return false; } },
    };`;
  const slotsFile = path.join(dir, '..', `${path.basename(dir)}-slots.mjs`);
  fs.writeFileSync(slotsFile, slots);
  const worker = (c) => `
    import { writeKeychainValue, removeKeychainValue } from ${JSON.stringify(lib)};
    import { slots } from ${JSON.stringify(new URL(`file://${slotsFile}`).href)};
    for (let i = 0; i < 25; i++) {
      writeKeychainValue(slots, 'svc', 'NAME', '${c}'.repeat(150), 60);
      if (i % 5 === 4) removeKeychainValue(slots, 'svc', 'NAME', 60);
    }
    writeKeychainValue(slots, 'svc', 'NAME', '${c}'.repeat(150), 60);`;
  try {
    const codes = await Promise.all(
      ['p', 'q', 'r', 's'].map(
        (c) =>
          new Promise((resolve) => {
            const child = spawn(process.execPath, ['--input-type=module', '-e', worker(c)], { stdio: 'inherit' });
            child.on('exit', resolve);
          }),
      ),
    );
    assert.deepEqual(codes, [0, 0, 0, 0]);
    const { slots: store } = await import(new URL(`file://${slotsFile}`).href);
    assert.match(readKeychainValue(store, 'svc', 'NAME', 60), /^(p{150}|q{150}|r{150}|s{150})$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(slotsFile, { force: true });
  }
});

test('上書きで古い中身を消せなければ、保存はしたうえで知らせる。保存し直せば消える', () => {
  const k = fakeKeychain();
  write(k, LONG);
  const remove = k.remove;
  k.remove = () => {
    throw new Error('access denied');
  };
  assert.throws(() => write(k, 'short'), KeychainRemoveFailed);
  assert.equal(read(k), 'short');
  k.remove = remove;
  write(k, 'short');
  assert.equal(k.items.size, 1);
});

test('ロックを取れない・目印を消せない削除は、「無かった」でなく失敗として伝える', () => {
  const k = fakeKeychain();
  write(k, LONG);
  const remove = k.remove;
  k.remove = (s, a) => {
    if (a === 'NAME') throw new Error('access denied');
    return remove(s, a);
  };
  assert.throws(() => removeKeychainValue(k, 'svc', 'NAME', LIMIT), KeychainRemoveFailed);
  k.remove = (s, a) => {
    if (a === 'NAME') throw new Error('No matching entry found in secure storage');
    return remove(s, a);
  };
  assert.equal(removeKeychainValue(k, 'svc', 'NAME', LIMIT), false);
});

test('落ちたプロセスのロックが残っていても、待つ時間のうちに取れる', () => {
  const id = createHash('sha256').update('svc|name').digest('hex').slice(0, 32);
  const lock = path.join(os.tmpdir(), `gnosis-echo-keychain-${id}.lock`);
  fs.writeFileSync(lock, '');
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, old, old);
  const k = fakeKeychain();
  write(k, LONG);
  assert.equal(read(k), LONG);
  assert.ok(!fs.existsSync(lock));
});

test('書き込み先の残骸を消せなければ、今の値を保ったまま止める', () => {
  const k = fakeKeychain();
  write(k, LONG);
  const remove = k.remove;
  k.remove = () => {
    throw new Error('access denied');
  };
  assert.throws(() => write(k, 'y'.repeat(150)), KeychainRemoveFailed);
  k.remove = remove;
  assert.equal(read(k), LONG);
});

test('上限の無い OS では分けず、目印も解釈しない', () => {
  const k = fakeKeychain(Infinity);
  const value = 'gnosis-echo-chunks:v1:a:1:0123456789abcdef';
  write(k, value, Infinity);
  assert.equal(k.items.size, 1);
  assert.equal(read(k, Infinity), value);
});

test('Windows の資格情報の上限を超えるキーを本物の保存先で保存・上書き・削除できる', { skip: !(process.platform === 'win32' && process.env.CI) }, async () => {
  // 本物の保存先だが、使い捨ての名前にして本物の接続には触らない
  const name = `GNOSIS_ECHO_TEST_${process.pid}_${Date.now()}`;
  try {
    const key = 'k'.repeat(2400);
    setInternalSecret(name, key);
    assert.ok(readInternalSecretStrict(name) === key);
    setInternalSecret(name, 'short');
    assert.ok(readInternalSecretStrict(name) === 'short');
    setInternalSecret(name, key);
    assert.ok(deleteInternalSecret(name));
    assert.equal(readInternalSecretStrict(name), null);
    // 中身の項目も残っていない（本物の deletePassword の無い項目での振る舞いもここで通る）
    const { Entry } = await import('@napi-rs/keyring');
    for (const piece of [`${name}#a#0`, `${name}#a#1`, `${name}#b#0`, `${name}#b#1`]) {
      let left = null;
      try {
        left = new Entry('gnosis-echo-chunks', piece).getPassword();
      } catch {
        // 無い
      }
      assert.equal(left, null);
    }
  } catch (e) {
    deleteInternalSecret(name);
    throw e;
  }
});
