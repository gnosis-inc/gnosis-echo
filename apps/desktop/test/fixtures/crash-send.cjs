// 実際の収集・同意・送信コードを、隔離した保存先とローカル受け口だけで動かす。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { app, net } = require('electron');
const { startCrashCapture, sendCrashReports } = require('../../src/main/app/crash.ts');
const { initTelemetry, setCrashReports, crashReporting, markCrashReported } = require('../../src/main/app/telemetry.ts');
const [profile, action] = process.argv.slice(2);
app.setPath('userData', profile);
app.getVersion = () => process.env.TEST_APP_VERSION || '0.1.0';
app.disableHardwareAcceleration();
const settingsFile = path.join(profile, 'settings.json');
const read = () => JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
const write = s => fs.writeFileSync(settingsFile, JSON.stringify(s));
const capture = exitCode => app.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed', exitCode });
startCrashCapture();
app.whenReady().then(async () => {
  // 起動できたことをテストに知らせる。負荷が高いと Electron の起動だけで 15 秒を超えるので、テストはここから数える（#1168）
  process.stdout.write('crash-send:ready\n');
  initTelemetry({ read, write });
  if (action === 'record') capture(11);
  if (action === 'record-send') capture(12);
  if (action === 'rollback') {
    // 送れずに残っている同意済みの記録より時計を戻して、off→onする。
    const DateBefore = Date;
    global.Date = class extends DateBefore {
      constructor(...args) { super(...(args.length ? args : ['2000-01-01T00:00:00.000Z'])); }
      static now() { return new DateBefore('2000-01-01T00:00:00.000Z').getTime(); }
    };
    setCrashReports(false);
    setCrashReports(true);
    global.Date = DateBefore;
  }
  if (action === 'race') {
    capture(21);
    const original = net.fetch.bind(net);
    net.fetch = async (...args) => {
      const old = crashReporting();
      const pending = original(...args);
      pending.catch(() => {});
      // 受け口がPOSTを受け取って応答を保留したことを待つ。
      await original(process.env.ECHO_TELEMETRY_URL + '/pending');
      setCrashReports(false);
      assert.equal(old.signal.aborted, true, 'off must abort the in-flight request');
      assert.equal(await Promise.race([pending.then(() => false, () => true), delay(1000).then(() => false)]), true, 'off must cancel net.fetch without waiting for its timeout');
      capture(22);
      await delay(5);
      setCrashReports(true);
      const next = read();
      // 古い送信の応答が遅れて届いても、新しい同意の境界を書き換えない。
      markCrashReported('2099-01-01T00:00:00.000Z', old.consentId);
      assert.deepEqual(read(), next);
      return pending;
    };
  }
  if (action !== 'record') await sendCrashReports();
  // ここまでで確かめる仕事は全部終わっている（保存は同期で書いた）。テストはこの印で終わりを知る
  process.stdout.write('crash-send:done\n');
  // app.exit() は Windows で終了処理の途中に落ちることがある（#709。Crashpad の 0xFFFF7002、無しなら 0xC0000005）。
  // 普通に閉じる（失敗のときは、どう閉じてもテストは落ちるので exit のまま）
  app.quit();
}).catch(err => { console.error(err); app.exit(1); });
