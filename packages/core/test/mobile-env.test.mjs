import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { androidTools, appiumNodeOk, androidSdkCandidates, checkMobileEnv, parseAdbDevices, parseAvdList } from '../dist/index.js';

const HOME = '/Users/someone';
const SDK = path.posix.join(HOME, 'Library', 'Android', 'sdk');

/** そろった mac（既定の場所に SDK・エミュレータ・端末 1 つ） */
function deps(over = {}) {
  const files = new Set(over.files ?? [path.posix.join(SDK, 'platform-tools', 'adb'), path.posix.join(SDK, 'emulator', 'emulator')]);
  const outputs = {
    [`${path.posix.join(SDK, 'platform-tools', 'adb')} version`]: 'Android Debug Bridge version 1.0.41\nVersion 36.0.0',
    [`${path.posix.join(SDK, 'platform-tools', 'adb')} devices`]: 'List of devices attached\n',
    [`${path.posix.join(SDK, 'emulator', 'emulator')} -list-avds`]: 'Pixel_8\n',
    ...over.outputs,
  };
  return {
    env: over.env ?? {},
    home: HOME,
    platform: over.platform ?? 'darwin',
    nodeVersion: over.nodeVersion ?? '22.12.0',
    exists: (f) => files.has(f),
    run: (file, args) => outputs[`${file} ${args.join(' ')}`] ?? null,
  };
}

test('Appium 3 の node の版', () => {
  for (const v of ['20.19.0', '22.12.0', '24.0.0', 'v26.13.0']) assert.equal(appiumNodeOk(v), true, v);
  for (const v of ['18.20.0', '20.18.9', '21.7.0', '22.11.0', '23.9.0', 'x']) assert.equal(appiumNodeOk(v), false, v);
});

test('SDK を探す場所は ANDROID_HOME が先、無ければ OS の既定の場所', () => {
  assert.deepEqual(androidSdkCandidates({ env: { ANDROID_HOME: '/opt/sdk' }, home: HOME, platform: 'darwin' }), ['/opt/sdk', SDK]);
  assert.deepEqual(androidSdkCandidates({ env: {}, home: '/home/a', platform: 'linux' }), ['/home/a/Android/Sdk']);
  assert.deepEqual(androidSdkCandidates({ env: { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }, home: 'C:\\Users\\a', platform: 'win32' }), ['C:\\Users\\a\\AppData\\Local\\Android\\Sdk']);
});

test('そろっていれば試せる。場所はホームを ~ にして出す', () => {
  const r = checkMobileEnv(deps());
  assert.equal(r.ready, true);
  assert.deepEqual(r.avds, ['Pixel_8']);
  assert.equal(r.items.find((i) => i.id === 'sdk').detail, '~/Library/Android/sdk');
  assert.equal(r.items.find((i) => i.id === 'adb').detail, 'adb 1.0.41');
  // つないだ端末は無くてよい（エミュレータを起動すればいい）
  const device = r.items.find((i) => i.id === 'device');
  assert.equal(device.ok, false);
  assert.equal(device.optional, true);
  assert.doesNotMatch(JSON.stringify(r.items), /\/Users\/someone/);
});

test('SDK が無ければ入れ方を返して、その先は調べない', () => {
  const r = checkMobileEnv(deps({ files: [] }));
  assert.equal(r.ready, false);
  assert.deepEqual(r.items.map((i) => i.id), ['node', 'sdk']);
  assert.match(r.items[1].fix, /Android Studio/);
});

test('仮想の端末が無くても、つないだ端末があれば試せる', () => {
  const adb = path.posix.join(SDK, 'platform-tools', 'adb');
  const r = checkMobileEnv(deps({ files: [adb], outputs: { [`${adb} devices`]: 'List of devices attached\nR58N123ABC\tdevice\nemulator-5556\toffline\n' } }));
  assert.equal(r.items.find((i) => i.id === 'emulator').ok, false);
  assert.equal(r.items.find((i) => i.id === 'avd').ok, false);
  assert.deepEqual(r.devices, ['R58N123ABC']);
  assert.equal(r.ready, true);
  // 無くてよいものとして出し、入れ方は出さない
  for (const id of ['emulator', 'avd']) {
    const item = r.items.find((i) => i.id === id);
    assert.equal(item.optional, true, id);
    assert.equal(item.fix, undefined, id);
  }
});

test('Windows の SDK は Windows の区切りで探す（どの OS で動かしても同じ）', () => {
  const sdk = 'C:\\Users\\a\\AppData\\Local\\Android\\Sdk';
  const adb = `${sdk}\\platform-tools\\adb.exe`;
  const r = checkMobileEnv({
    env: { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }, home: 'C:\\Users\\a', platform: 'win32', nodeVersion: '24.0.0',
    exists: (f) => f === adb,
    run: (file, args) => (file === adb && args[0] === 'version' ? 'Android Debug Bridge version 1.0.41' : file === adb ? 'List of devices attached\nemulator-5554\tdevice\n' : null),
  });
  assert.equal(r.items.find((i) => i.id === 'sdk').detail, '~\\AppData\\Local\\Android\\Sdk');
  assert.equal(r.ready, true);
});

test('端末の一覧が取れなければ、仮想の端末があっても試せない（つながっていないのとは分ける）', () => {
  const adb = path.posix.join(SDK, 'platform-tools', 'adb');
  const d = deps();
  const run = d.run;
  d.run = (file, args) => (file === adb && args[0] === 'devices' ? null : run(file, args));
  const r = checkMobileEnv(d);
  const device = r.items.find((i) => i.id === 'device');
  assert.equal(r.ready, false);
  assert.equal(device.ok, false);
  assert.equal(device.optional, undefined);
  assert.equal(device.detail, '確かめられませんでした');
  assert.match(device.fix, /adb kill-server/);
});

test('SDK のフォルダはあって adb だけが無ければ、Platform-Tools の入れ方を出す', () => {
  const r = checkMobileEnv(deps({ files: [SDK, path.posix.join(SDK, 'emulator', 'emulator')] }));
  assert.equal(r.ready, false);
  assert.equal(r.items.find((i) => i.id === 'sdk').ok, true);
  const adb = r.items.find((i) => i.id === 'adb');
  assert.equal(adb.ok, false);
  assert.match(adb.fix, /Platform-Tools/);
  // エミュレータと仮想の端末は続けて調べる
  assert.equal(r.items.find((i) => i.id === 'avd').ok, true);
});

test('古い node では試せない', () => {
  const r = checkMobileEnv(deps({ nodeVersion: '18.20.0' }));
  assert.equal(r.ready, false);
  assert.match(r.items[0].fix, /20\.19/);
});

test('adb と emulator の出力を読む', () => {
  assert.deepEqual(parseAdbDevices('List of devices attached\nemulator-5554\tdevice\nabc\tunauthorized\n\n'), ['emulator-5554']);
  assert.deepEqual(parseAvdList('INFO    | Storing crashdata in: /tmp\nPixel_8\nnot an avd name\nMedium_Phone_API_36\n'), ['Pixel_8', 'Medium_Phone_API_36']);
});

test('アプリが使う adb と emulator の場所', () => {
  const files = new Set([path.posix.join(SDK, 'platform-tools', 'adb'), path.posix.join(SDK, 'emulator', 'emulator')]);
  assert.deepEqual(androidTools({ env: {}, home: HOME, platform: 'darwin', exists: (f) => files.has(f) }), { adb: path.posix.join(SDK, 'platform-tools', 'adb'), emulator: path.posix.join(SDK, 'emulator', 'emulator') });
  // エミュレータが入っていなければ emulator だけ null（つないだ端末は使える）
  files.delete(path.posix.join(SDK, 'emulator', 'emulator'));
  assert.equal(androidTools({ env: {}, home: HOME, platform: 'darwin', exists: (f) => files.has(f) }).emulator, null);
  assert.equal(androidTools({ env: {}, home: HOME, platform: 'darwin', exists: () => false }), null);
});
