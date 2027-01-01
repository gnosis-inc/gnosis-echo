import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { isRunning, listBackups, oldSecretCount, placesOf, resetProblem, restore, setAside, switchProblem, zipOfFeed } from './edition.mjs';

// 置き場は mac の形（作るのも空にするのも mac だけ）
const skip = process.platform === 'win32' ? 'mac だけの道具' : false;

function setup(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-edition-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const at = { home, applications: path.join(home, 'Applications') };
  return { home, dev: placesOf('dev', at), release: placesOf('release', at) };
}
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

test('2 つの版は、アプリ・データ・秘密・鍵のどれも重ならない', { skip }, (t) => {
  const { dev, release } = setup(t);
  const all = (p) => [p.id, p.app, p.userData, p.vault, p.refAllowed, ...p.system, ...p.keys.map(String)];
  assert.deepEqual(all(dev).filter((x) => all(release).includes(x)), []);
});

test('空にしても消えず、戻すと元どおり。戻す前のデータも残る', { skip }, (t) => {
  const { dev, release } = setup(t);
  write(path.join(release.userData, 'settings.json'), 'old');
  write(release.vault, 'sealed');
  write(path.join(dev.userData, 'settings.json'), 'dev');
  write(path.join(path.dirname(release.vault), 'apps', '1.json'), 'live');

  const kept = setAside(release, { now: new Date(1) });
  assert.equal(fs.existsSync(release.userData), false);
  assert.equal(fs.existsSync(release.vault), false);
  assert.ok(fs.existsSync(path.join(path.dirname(release.vault), 'apps', '1.json')), '動いているアプリの口は触らない');
  assert.equal(fs.readFileSync(path.join(dev.userData, 'settings.json'), 'utf8'), 'dev');
  assert.deepEqual(listBackups(release), [kept]);
  assert.deepEqual(listBackups(dev), []);

  write(path.join(release.userData, 'settings.json'), 'first run');
  const replaced = restore(release, kept, { now: new Date(2) });
  assert.equal(fs.readFileSync(path.join(release.userData, 'settings.json'), 'utf8'), 'old');
  assert.equal(fs.readFileSync(release.vault, 'utf8'), 'sealed');
  assert.deepEqual(listBackups(release), [replaced]);
  assert.equal(setAside(placesOf('dev', { home: path.join(release.support, 'none') })), null);
});

test('鍵が変わる操作では、前の鍵もデータと一緒に残して戻す', { skip }, (t) => {
  const { dev } = setup(t);
  const store = new Map();
  const keyring = {
    copy: (from, to) => from.forEach((k, i) => store.has(String(k)) && store.set(String(to[i]), store.get(String(k)))),
    remove: (keys) => keys.forEach((k) => store.delete(String(k))),
  };
  const settings = path.join(dev.userData, 'settings.json');
  const session = String(dev.keys[0]);
  store.set(session, 'key A');
  write(settings, 'first');
  const first = setAside(dev, { now: new Date(1) }); // 鍵は変えずによける
  write(settings, 'second');
  const second = setAside(dev, { now: new Date(2), keyring });
  store.set(session, 'key B'); // copy-data --replace が上書きする
  write(settings, 'third');

  const third = restore(dev, first, { now: new Date(3), keyring });
  assert.equal(fs.readFileSync(settings, 'utf8'), 'first');
  assert.equal(store.get(session), 'key A', '鍵を書かずによけたデータも、そのときの鍵で開く');
  restore(dev, third, { now: new Date(4), keyring });
  assert.equal(fs.readFileSync(settings, 'utf8'), 'third');
  assert.equal(store.get(session), 'key B');
  restore(dev, second, { now: new Date(5), keyring });
  assert.equal(store.get(session), 'key A');

  const refused = { copy: () => { throw new Error('拒否'); } };
  assert.throws(() => setAside(dev, { keyring: refused }), /拒否/);
  assert.equal(fs.readFileSync(settings, 'utf8'), 'second', '鍵を残せなければデータも動かさない');
});

test('戻す途中で失敗したら、今のデータと鍵のまま。よけたデータも残る', { skip }, (t) => {
  const { dev } = setup(t);
  const store = new Map();
  let fail = null;
  const keyring = {
    copy(from, to) {
      if (fail && String(to[0]) === String(dev.keys[0])) {
        const how = fail;
        if (how !== 'read-always') fail = null;
        if (how === 'write') store.set(String(to[0]), store.get(String(from[0])));
        throw Object.assign(new Error('拒否'), { keysUntouched: how !== 'write' });
      }
      from.forEach((k, i) => store.has(String(k)) && store.set(String(to[i]), store.get(String(k))));
    },
    remove: (keys) => keys.forEach((k) => store.delete(String(k))),
  };
  const settings = path.join(dev.userData, 'settings.json');
  const session = String(dev.keys[0]);
  store.set(session, 'key A');
  write(settings, 'old');
  const kept = setAside(dev, { now: new Date(1), keyring });
  store.set(session, 'key B');
  write(settings, 'now');
  // 読むところで断られ続けても、書いた途中で止まっても、データと鍵は組のまま
  for (const how of ['read-always', 'write']) {
    fail = how;
    assert.throws(() => restore(dev, kept, { now: new Date(2), keyring }), /拒否/);
    assert.equal(fs.readFileSync(settings, 'utf8'), 'now', how);
    assert.equal(store.get(session), 'key B', how);
    assert.deepEqual(listBackups(dev), [kept], how);
    assert.equal(store.size, 2, '残した鍵は、よけたデータの分だけ');
  }
  fail = null;
  restore(dev, kept, { now: new Date(3), keyring });
  assert.equal(fs.readFileSync(settings, 'utf8'), 'old');
  assert.equal(store.get(session), 'key A');
});

test('前の版の形で残っている秘密を、名前だけで数える', () => {
  const item = (service, account) => `keychain: "/k"\nclass: "genp"\nattributes:\n    "acct"<blob>="${account}"\n    "svce"<blob>="${service}"\n`;
  const text = [
    item('gnosis-echo', 'SHOP_PASSWORD'),
    item('gnosis-echo', 'GNOSIS_ECHO_SESSION_KEY'),
    item('gnosis-echo', 'GNOSIS_ECHO_LOGIN_abc'),
    item('gnosis-echo-origins', 'SHOP_PASSWORD'),
    item('gnosis-echo-dev', 'OTHER'),
    item('mail', 'gnosis-echo'),
  ].join('');
  assert.equal(oldSecretCount(text), 1);
  assert.equal(oldSecretCount(''), 0);
});

test('普段使いのデータを開発版へ写す前は、配布版を空にしない', { skip }, (t) => {
  const { dev, release } = setup(t);
  assert.equal(resetProblem('release', { dev, release }), null);
  write(path.join(release.userData, 'settings.json'), '{}');
  assert.match(resetProblem('release', { dev, release }), /copy-data/);
  write(path.join(dev.userData, 'settings.json'), '{}');
  assert.equal(resetProblem('release', { dev, release }), null);
  assert.match(resetProblem('dev', { dev, release }), /--force/);
});

test('まとめて切り替えるのは、写すデータがあり、開発版のデータがまだ無いときだけ', { skip }, (t) => {
  const { dev, release } = setup(t);
  const places = { dev, release };
  assert.match(switchProblem(places), /写すデータがありません/);
  write(path.join(release.userData, 'settings.json'), '{}');
  assert.equal(switchProblem(places), null);
  fs.mkdirSync(dev.userData, { recursive: true });
  assert.match(switchProblem(places), /copy-data --replace/);
});

test('動いているか: アプリから動くプロセスと、データを開いている印で見る', { skip }, (t) => {
  const { release } = setup(t);
  const none = () => ({ stdout: '/bin/zsh\n' });
  assert.equal(isRunning(release, none), false);
  assert.equal(isRunning(release, () => ({ stdout: `${release.app}/Contents/MacOS/gnosis-echo\n` })), true);
  fs.mkdirSync(release.userData, { recursive: true });
  const lock = path.join(release.userData, 'SingletonLock');
  fs.symlinkSync(`my-mac.local-${process.pid}`, lock);
  assert.equal(isRunning(release, none), true);
  fs.rmSync(lock);
  fs.symlinkSync('my-mac.local-99999999', lock);
  assert.equal(isRunning(release, none), false, '落ちたあとに残った印');
});

test('配信の一覧から mac の zip を読む', () => {
  const yml = 'version: 0.2.9\nfiles:\n  - url: gnosis-echo-0.2.9-arm64-mac.zip\n    sha512: AbC==\n    size: 1\n  - url: x.dmg\n    sha512: D\n';
  assert.deepEqual(zipOfFeed(yml), { file: 'gnosis-echo-0.2.9-arm64-mac.zip', sha512: 'AbC==', version: '0.2.9' });
  assert.equal(zipOfFeed(yml.replace('gnosis-echo-0', '../gnosis-echo-0')), null);
  assert.equal(zipOfFeed('version: 1'), null);
});
