// プロジェクトのシークレット: 打った値の取り込み（同じ値なら同じ名前）・一覧・名前を変えたときの参照の書き換え。
// 値の置き場は偽物（本物のキーチェーンを汚さない）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {
  Project,
  captureSecret,
  forgetSecret,
  listSecrets,
  readTestGraph,
  registerSecret,
  renameSecret,
  secretBaseName,
  setSecretPages,
  writeTestGraph,
} from '../dist/index.js';

function memoryStore() {
  const m = new Map();
  const o = new Map();
  return {
    m,
    o,
    get: (n) => m.get(n) ?? null,
    set: (n, v) => void m.set(n, v),
    remove: (n) => {
      m.delete(n);
      o.delete(n);
    },
    source: (n) => (m.has(n) ? 'keyring' : null),
    origins: (n) => o.get(n) ?? [],
    setOrigins: (n, list) => (list.length ? void o.set(n, list) : void o.delete(n)),
  };
}

function makeProject() {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-secrets-`));
  p.writeConfig({ name: 'サンプル', baseUrl: 'http://127.0.0.1:4599', accounts: [{ id: 'admin', label: '管理者' }] });
  writeTestGraph(p, {
    id: 't-key',
    title: 'API キーを設定する',
    purpose: 'キーを入れると連携が有効になる',
    features: ['連携'],
    nodes: [
      { id: 'a', steps: [{ action: 'fill', role: 'textbox', name: 'API キー', valueFrom: 'api-key', describe: '「API キー」に入力する' }] },
      { id: 'b', after: ['a'], check: { confirms: '連携', steps: [{ action: 'expectVisible', text: '有効', describe: '有効と出ている' }] } },
    ],
  });
  return p;
}

test('取り込み: 同じ値なら同じ名前、違う値なら番号を付けた名前でキーチェーンに入る', () => {
  const p = makeProject();
  const store = memoryStore();
  assert.equal(captureSecret(p, 'example.com-password', 's3cret', 'https://example.com/login', store), 'example.com-password');
  assert.equal(captureSecret(p, 'example.com-password', 's3cret', 'https://example.com/login', store), 'example.com-password');
  assert.equal(captureSecret(p, 'example.com-password', 'other', 'https://example.com/login', store), 'example.com-password-2');
  assert.equal(store.m.get('example.com-password-2'), 'other');
});

test('取り込み: 打ったページが使えるページになる。同じ値を別のページで打てば足される', () => {
  const p = makeProject();
  const store = memoryStore();
  captureSecret(p, 'pw', 's3cret', 'https://app.example.com/settings?x=1', store);
  assert.deepEqual(store.o.get('pw'), ['https://app.example.com']);
  captureSecret(p, 'pw', 's3cret', 'https://admin.example.com/', store);
  captureSecret(p, 'pw', 's3cret', 'https://app.example.com/other', store);
  assert.deepEqual(store.o.get('pw'), ['https://app.example.com', 'https://admin.example.com']);
  assert.deepEqual(listSecrets(p, store).find((r) => r.name === 'pw').origins, ['https://app.example.com', 'https://admin.example.com']);
});

test('使えるページ: URL を origin にそろえ、http / https 以外は捨てる。キーチェーンに無い名前には付けない', () => {
  const p = makeProject();
  const store = memoryStore();
  registerSecret(p, 'api-key', 'k-1', store);
  assert.deepEqual(listSecrets(p, store).find((r) => r.name === 'api-key').origins, []);
  assert.deepEqual(setSecretPages('api-key', ['https://a.example.com/x', 'https://a.example.com:443/y', 'javascript:alert(1)', 'file:///etc/passwd', 'http://localhost:3000'], store), [
    'https://a.example.com',
    'http://localhost:3000',
  ]);
  assert.throws(() => setSecretPages('nothing', ['https://a.example.com'], store), /キーチェーンに無い/);
});

test('一覧: 手が使っているのに値が無い名前は未登録として出る。登録すると覚える', () => {
  const p = makeProject();
  const store = memoryStore();
  assert.deepEqual(listSecrets(p, store).map((r) => [r.name, r.source, r.uses.map((u) => u.id)]), [['api-key', null, ['t-key']]]);
  registerSecret(p, 'api-key', 'k-1', store);
  registerSecret(p, 'unused', 'x', store);
  assert.deepEqual(listSecrets(p, store).map((r) => [r.name, r.source]), [['api-key', 'keyring'], ['unused', 'keyring']]);
  forgetSecret(p, 'unused', store);
  assert.deepEqual(listSecrets(p, store).map((r) => r.name), ['api-key']);
});

test('名前を変えると値が移り、テストの valueFrom も新しい名前になる', () => {
  const p = makeProject();
  const store = memoryStore();
  registerSecret(p, 'api-key', 'k-1', store);
  setSecretPages('api-key', ['https://partner.example.com'], store);
  renameSecret(p, 'api-key', 'partner-api-key', store);
  assert.equal(store.m.get('partner-api-key'), 'k-1');
  assert.deepEqual(store.o.get('partner-api-key'), ['https://partner.example.com']);
  assert.ok(!store.o.has('api-key'));
  assert.ok(!store.m.has('api-key'));
  assert.equal(readTestGraph(p, 't-key').nodes[0].steps[0].valueFrom, 'partner-api-key');
  assert.throws(() => renameSecret(p, 'partner-api-key', '日本語', store), /使えません/);
});

test('値を消せないときは、消す・名前を変えるのどちらも名前を残して失敗を伝える', () => {
  const denied = (store) => {
    store.remove = () => {
      throw new Error('消せない');
    };
    return store;
  };
  const p = makeProject();
  const store = denied(memoryStore());
  registerSecret(p, 'api-key', 'k-1', store);
  assert.throws(() => forgetSecret(p, 'api-key', store), /消せない/);
  assert.ok(listSecrets(p, store).some((r) => r.name === 'api-key'));
  assert.throws(() => renameSecret(p, 'api-key', 'new-key', store), /消せない/);
  const names = listSecrets(p, store).map((r) => r.name);
  assert.ok(names.includes('api-key') && names.includes('new-key'));
});

test('読めない秘密が 1 件あっても、一覧と取り込みは止まらない', () => {
  const p = makeProject();
  const store = memoryStore();
  registerSecret(p, 'broken-one', 'k-1', store);
  const { get, origins } = store;
  store.get = (n) => {
    if (n === 'broken-one') throw new Error('読めない');
    return get(n);
  };
  store.origins = (n) => {
    if (n === 'broken-one') throw new Error('読めない');
    return origins(n);
  };
  assert.deepEqual(listSecrets(p, store).find((r) => r.name === 'broken-one')?.origins, []);
  assert.equal(captureSecret(p, 'fresh', 'k-2', 'https://a.example.com/login', store), 'fresh');
  assert.throws(() => renameSecret(p, 'broken-one', 'renamed', store), /読めない/);
});

test('参照名の元: 使えない文字は - に、予約名・空は secret に', () => {
  assert.equal(secretBaseName('app.example.com-password'), 'app.example.com-password');
  assert.equal(secretBaseName('127.0.0.1:8775 password'), '127.0.0.1-8775-password');
  assert.equal(secretBaseName('パスワード'), 'secret');
  assert.equal(secretBaseName('GNOSIS_ECHO_X'), 'secret');
});

test('一覧: 受信口が送ろうとしている宛先のうち、使えるページに無いものを wants に出す（自動では足さない）', () => {
  const p = makeProject();
  const store = memoryStore();
  p.writeConfig({
    ...p.readConfig(),
    inboxes: [{ id: 'mail', kind: 'imap', host: 'imap.example.com', user: 'me@example.com', passwordFrom: 'mail-pw' }],
  });
  registerSecret(p, 'mail-pw', 'x', store);
  assert.deepEqual(listSecrets(p, store).find((r) => r.name === 'mail-pw').wants, ['imap://imap.example.com:993']);
  assert.deepEqual(store.o.get('mail-pw'), undefined);
  setSecretPages('mail-pw', ['imap://imap.example.com'], store);
  assert.deepEqual(listSecrets(p, store).find((r) => r.name === 'mail-pw').wants, []);
});

test('request の headers の valueFrom も、一覧に出て、名前を変えると書き換わる', () => {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-secrets-req-`));
  p.writeConfig({ name: 'サンプル', baseUrl: 'http://127.0.0.1:4599', accounts: [{ id: 'admin', label: '管理者' }] });
  writeTestGraph(p, {
    id: 't-req',
    title: 'API で作る',
    purpose: 'API で作ったものが画面に出る',
    features: ['連携'],
    nodes: [
      {
        id: 'a',
        steps: [{ action: 'request', method: 'POST', url: 'https://api.example.com/x', headers: { authorization: { valueFrom: 'api-token', prefix: 'Bearer ' }, accept: 'application/json' }, describe: 'API で作る' }],
      },
      { id: 'b', after: ['a'], check: { confirms: '連携', steps: [{ action: 'expectVisible', text: '有効', describe: '有効と出ている' }] } },
    ],
  });
  const store = memoryStore();
  assert.deepEqual(listSecrets(p, store).map((r) => [r.name, r.uses.map((u) => u.id)]), [['api-token', ['t-req']]]);
  registerSecret(p, 'api-token', 'tok', store);
  renameSecret(p, 'api-token', 'partner-token', store);
  assert.equal(readTestGraph(p, 't-req').nodes[0].steps[0].headers.authorization.valueFrom, 'partner-token');
});

test('CI の鍵の箱に入れる名前は、この PC で登録したものだけ（テストに書かれた参照名は入らない）', async () => {
  const { registeredSecretNames, registerSecret, Project, writeTestGraph } = await import('../dist/index.js');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-registered-`));
  p.writeConfig({ name: 'x', baseUrl: 'https://app.test' });
  writeTestGraph(p, { id: 't', title: 'T', purpose: 'p', features: ['f'], nodes: [{ id: 'a', steps: [{ action: 'fill', describe: 'd', role: 'textbox', name: 'n', valueFrom: 'SOMEONE_ELSES_PASSWORD' }] }] });
  const mem = new Map();
  const store = { get: (n) => mem.get(n) ?? null, set: (n, v) => mem.set(n, v), remove: (n) => mem.delete(n), source: (n) => (mem.has(n) ? 'keyring' : null), origins: () => [], setOrigins: () => {} };
  registerSecret(p, 'MY_PW', 'v', store);
  assert.deepEqual(registeredSecretNames(p), ['MY_PW']);
});
