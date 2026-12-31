// iOS シミュレーター・Android エミュレーターでアプリを作って入れ、中の確かめ（test/selftest.mjs）の結果を受け取る（#1439 の N1）。
//   node test/native.mjs ios       … Xcode と iOS のシミュレーターの実行環境が要る
//   node test/native.mjs android   … JDK 21・Android SDK・エミュレーターが要る（JAVA_HOME・ANDROID_HOME）
//   どちらも後ろに page を付けると、ページの操作（page.mjs）だけを確かめる。試験サイトは test/site.mjs
//   ai を付けると、AI をつなぐ画面（chatgpt.mjs）だけを確かめる
// 1 回目: 合言葉を決めて公開試験値の鍵を登録し、コードを確かめる。アプリを閉じて開き直した 2 回目: 合言葉で開いて同じ鍵のコードが出る
import { createServer } from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { serve } from './site.mjs';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const platform = process.argv[2];
assert(['ios', 'android'].includes(platform), 'ios か android を指定してください');
const PORT = 47129;
const APP = 'com.gnosisecho.app';
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', ...opts });
const shots = '../../docs/screenshots/1439';
const pageOnly = process.argv[3] === 'page', aiOnly = process.argv[3] === 'ai';
mkdirSync(shots, { recursive: true });

const reports = [];
let notify;
const server = createServer((req, res) => {
  if (req.method === 'GET') return login(req, res);
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    const done = () => res.writeHead(204, { 'access-control-allow-origin': '*' }).end();
    try {
      const r = JSON.parse(body);
      // サインインの画面が開いている間に撮るので、撮り終えるまで答えない（answer を呼ぶまで待たせる）
      if (r.stage === 'signin-open' || r.stage === 'ai-login') r.answer = done; else done();
      reports.push(r);
      notify?.();
    } catch { done(); }
  });
}).listen(PORT, '0.0.0.0');
// サインインの段: 画面を撮り、ブラウザが開いたら合わない戻り（state 違い）をアプリへ送る。断られれば仮の人で先へ進む
async function signin(screen, auth, openUrl) {
  const step = async stage => {
    const r = await next();
    console.log(platform, r.stage, JSON.stringify(r.steps), r.error ?? '');
    assert.equal(r.stage, stage, r.error);
    return r;
  };
  let r = await step('signin-screen');
  assert.deepEqual(r.steps[0], ['signin shown', true]);
  screen();
  r = await step('signin-open');
  assert.deepEqual(r.steps[1], ['browser opened', true]);
  auth();
  r.answer();
  r = await step('signin');
  assert.deepEqual(r.steps[2], ['cancel stays', true]);
  openUrl('gnosis-echo://auth/callback?code=x&state=not-ours');
  r = await step('signin-done');
  assert.deepEqual(r.steps.slice(3), [['bad callback refused', true], ['still signin', true]]);
}
const next = (ms = 120000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(Error('アプリから結果が届きません')), ms);
  const check = () => { if (reports.length) { clearTimeout(t); resolve(reports.shift()); } };
  notify = check; check();
});
function expect(r, stage) {
  console.log(platform, r.stage, JSON.stringify(r.steps), r.error ?? '');
  assert.equal(r.ok, true, r.error);
  assert.equal(r.stage, stage);
  const steps = Object.fromEntries(r.steps.map(([k, ...v]) => [k, v]));
  assert.deepEqual(steps.native, [true, platform]);
  assert.equal(steps.code[1], true, 'コードが RFC の値と合う');
  assert.deepEqual(steps.site, ['Example']);
  assert.deepEqual(steps.stored, [2, true], '保管庫は v2 で、平文が残らない');
  assert.deepEqual(steps['offline hidden'], [true]);
  assert.deepEqual(steps['no password'], [true], 'サインインの後は合言葉なしで開く');
  assert.deepEqual(steps['device only'], [true], '端末の鍵だけで包む');
}

// iOS のシミュレーターは 127.0.0.1 が手元。Android は adb reverse で端末の localhost を手元へつなぐ
// （debug の build だけ localhost への平文を許す: android/app/src/debug/res/xml/network_security_config.xml）
const host = platform === 'ios' ? '127.0.0.1' : 'localhost';
const SITE_PORT = 47135;
const site = pageOnly ? await serve(SITE_PORT, host) : null;
/** ページの操作の結果を受け取る */
async function pageSteps() {
  const r = await next(180000);
  assert.equal(r.ok, true, r.error);
  for (const s of r.steps) if (!s[1]) console.log(platform, '✗', ...s);
  if (r.shot) writeFileSync(`${shots}/${platform}-page-shot.jpg`, Buffer.from(r.shot, 'base64'));
  assert.deepEqual(r.steps.filter(s => !s[1]).map(s => s[0]), []);
  console.log(platform, 'page OK', r.steps.length);
}
// 偽のログインの画面。受け取り口がほかの戻りを断ることを手元から確かめてから、合う戻り先へ移す
let go = '', loopback, away = () => {};
const seen = [];
async function login(req, res) {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/go') return res.writeHead(200, { 'content-type': 'text/plain' }).end(go);
  if (url.pathname !== '/authorize') return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>ログイン</title><p>ログイン<script>setInterval(async()=>{const u=await fetch("/go").then(r=>r.text()).catch(()=>"");if(u)location.href=u},500)</script>');
  const back = new URL(url.searchParams.get('redirect_uri')), state = url.searchParams.get('state');
  const port = loopback(back.port);
  const ask = async path => fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(5000) }).then(r => r.status, e => String(e.cause?.code ?? e));
  const good = `${back.pathname}?code=c&client_id=oaiapp_1&state=${state}`;
  seen.push(['host', back.hostname], ['bad state', await ask('/auth/callback?code=x&state=not-ours')], ['no state', await ask('/auth/callback?code=x')], ['other path', await ask('/?state=' + state)]);
  await away();
  seen.push(['after away', await ask('/auth/callback?code=x&state=not-ours')]);
  go = back.origin + good;
}
const wait = ms => new Promise(r => setTimeout(r, ms));
async function aiSteps(shot, reopen) {
  const stage = async name => {
    const r = await next(60000);
    console.log(platform, r.stage, JSON.stringify(r.steps), r.error ?? '');
    assert.equal(r.stage, name, r.error);
    assert.deepEqual(r.steps.filter(s => !s[1]), []);
  };
  const r = await next(60000);
  assert.equal(r.stage, 'ai-login', r.error);
  shot(resolve(tmpdir(), `echo-${platform}-ai-login.png`))();
  r.answer();
  await stage('ai');
  console.log(platform, JSON.stringify(seen));
  assert.deepEqual(seen, [['host', '127.0.0.1'], ['bad state', 400], ['no state', 400], ['other path', 404], ['after away', 400]]);
  shot(resolve(tmpdir(), `echo-${platform}-ai-connected.png`))();
  reopen();
  await stage('ai-reopen');
}
run('node', ['build.mjs'], { env: { ...process.env, ECHO_MOBILE_SELFTEST: `http://${host}:${PORT}/report`, ECHO_MOBILE_SELFTEST_SITE: site?.url ?? '', ECHO_MOBILE_SELFTEST_AI: aiOnly ? '1' : '' } });
run('npx', ['cap', 'sync', platform]);
try {
  if (platform === 'ios') {
    const dd = '/tmp/echo-ios-dd';
    run('xcodebuild', ['-project', 'ios/App/App.xcodeproj', '-scheme', 'App', '-configuration', 'Debug', '-destination', 'generic/platform=iOS Simulator', '-derivedDataPath', dd, '-quiet', 'build']);
    const name = 'echo-selftest';
    const list = JSON.parse(run('xcrun', ['simctl', 'list', 'devices', 'available', '-j'])).devices;
    let udid = Object.values(list).flat().find(d => d.name === name)?.udid;
    if (!udid) {
      const runtime = JSON.parse(run('xcrun', ['simctl', 'list', 'runtimes', 'available', '-j'])).runtimes.filter(r => r.platform === 'iOS').at(-1).identifier;
      udid = run('xcrun', ['simctl', 'create', name, 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro', runtime]).trim();
    }
    try { run('xcrun', ['simctl', 'boot', udid]); } catch {}
    run('xcrun', ['simctl', 'bootstatus', udid, '-b']);
    try { run('xcrun', ['simctl', 'uninstall', udid, APP]); } catch {}
    run('xcrun', ['simctl', 'install', udid, `${dd}/Build/Products/Debug-iphonesimulator/App.app`]);
    run('xcrun', ['simctl', 'launch', udid, APP]);
    const shot = file => () => run('xcrun', ['simctl', 'io', udid, 'screenshot', resolve(shots, file)]);
    if (pageOnly) await pageSteps();
    else if (aiOnly) {
      loopback = port => port;
      // ログインの途中で別のアプリへ行って戻っても、受け取り口が開いている
      away = async () => { run('xcrun', ['simctl', 'launch', udid, 'com.apple.Preferences']); await wait(5000); run('xcrun', ['simctl', 'launch', udid, APP]); await wait(2000); };
      await aiSteps(shot, () => { run('xcrun', ['simctl', 'terminate', udid, APP]); run('xcrun', ['simctl', 'launch', udid, APP]); });
    } else {
      await signin(shot('ios-app-signin.png'), shot('ios-app-signin-sheet.png'), () => {});
      expect(await next(), 'first');
      run('xcrun', ['simctl', 'io', udid, 'screenshot', `${shots}/ios-app-home.png`]);
      run('xcrun', ['simctl', 'terminate', udid, APP]);
      run('xcrun', ['simctl', 'launch', udid, APP]);
      expect(await next(), 'reopen');
    }
  } else {
    const sdk = process.env.ANDROID_HOME;
    assert(sdk && process.env.JAVA_HOME, 'JAVA_HOME と ANDROID_HOME を指定してください');
    const adb = `${sdk}/platform-tools/adb`;
    // ファイルの監視に任せると、写し直した画面が入らず前の APK のままになることがある
    run('./gradlew', ['-q', '--no-watch-fs', 'assembleDebug'], { cwd: 'android' });
    const apk = 'android/app/build/outputs/apk/debug/app-debug.apk';
    assert.equal(run('unzip', ['-p', apk, 'assets/public/sw.js']), readFileSync('dist/sw.js', 'utf8'), 'APK に今の画面が入っている');
    run(adb, ['wait-for-device']);
    for (const p of [PORT, SITE_PORT, SITE_PORT + 1]) run(adb, ['reverse', `tcp:${p}`, `tcp:${p}`]);
    // エミュレーターの Chrome は初回の案内で Custom Tabs を閉じてしまうので、案内を飛ばす（端末の設定。アプリは変えない）
    run(adb, ['shell', 'echo "_ --disable-fre --no-default-browser-check --no-first-run" > /data/local/tmp/chrome-command-line']);
    run(adb, ['shell', 'am', 'set-debug-app', '--persistent', 'com.android.chrome']);
    run(adb, ['shell', 'am', 'force-stop', 'com.android.chrome']);
    try { run(adb, ['uninstall', APP]); } catch {}
    run(adb, ['install', '-r', apk]);
    const start = () => run(adb, ['shell', 'am', 'start', '-W', '-n', `${APP}/.MainActivity`]);
    start();
    const shot = file => () => run('sh', ['-c', `"${adb}" exec-out screencap -p > '${resolve(shots, file)}'`]);
    if (pageOnly) await pageSteps();
    else if (aiOnly) {
      loopback = port => { run(adb, ['forward', `tcp:${SITE_PORT + 2}`, `tcp:${port}`]); return SITE_PORT + 2; };
      try { await aiSteps(shot, () => { run(adb, ['shell', 'am', 'force-stop', APP]); start(); }); }
      finally { try { run(adb, ['forward', '--remove', `tcp:${SITE_PORT + 2}`]); } catch {} }
    } else {
      await signin(shot('android-app-signin.png'), shot('android-app-signin-sheet.png'), url => run(adb, ['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', `'${url}'`]));
      expect(await next(), 'first');
      run('sh', ['-c', `"${adb}" exec-out screencap -p > ${shots}/android-app-home.png`]);
      run(adb, ['shell', 'am', 'force-stop', APP]);
      start();
      expect(await next(), 'reopen');
    }
  }
  console.log(platform, 'native OK');
} finally {
  server.close();
  site?.close();
  // 確かめの入っていない build に戻す
  run('node', ['build.mjs']);
  run('npx', ['cap', 'sync', platform]);
}
