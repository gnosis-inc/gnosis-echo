import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AndroidWindows, badTargetField, freeEmulatorPort, pngSize, type AndroidFrame } from './android-windows.ts';
import type { AppWindowState } from './app-windows.ts';

/** 幅 1080・高さ 2400 の PNG の頭（IHDR まで）。中身は要らない */
function png(width = 1080, height = 2400): Buffer {
  const b = Buffer.alloc(33);
  b.writeUInt32BE(0x89504e47, 0);
  b.writeUInt32BE(0x0d0a1a0a, 4);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

/** 偽の adb・emulator。booted になるまで getprop は 0 を返す */
function fake(opts: { devices?: string[]; avdNames?: Record<string, string>; bootAfter?: number; tools?: boolean; shotMs?: number; noEmulator?: boolean; spawnFails?: boolean; onResolve?: () => Promise<void> } = {}) {
  const calls: string[] = [];
  /** 同時に流れている写しの数（いま・最大） */
  const shots = { now: 0, max: 0 };
  const states: AppWindowState[] = [];
  const frames: AndroidFrame[] = [];
  let now = 0;
  let bootChecks = 0;
  const devices = [...(opts.devices ?? [])];
  let killed = 0;
  const exits: ((code: number | null) => void)[] = [];
  const w = new AndroidWindows({
    tools: () => (opts.tools === false ? null : { adb: 'adb', emulator: opts.noEmulator ? null : 'emulator' }),
    exec: async (_file, args) => {
      const cmd = args.join(' ');
      calls.push(cmd);
      if (cmd === 'devices') return Buffer.from(`List of devices attached\n${devices.map((d) => `${d}\tdevice`).join('\n')}\n`);
      const name = /^-s (\S+) emu avd name$/.exec(cmd);
      if (name) return Buffer.from(`${opts.avdNames?.[name[1]] ?? 'other'}\nOK\n`);
      if (cmd.endsWith('getprop sys.boot_completed')) return Buffer.from(++bootChecks > (opts.bootAfter ?? 0) ? '1\n' : '\n');
      if (cmd.endsWith('exec-out screencap -p')) {
        shots.now += 1;
        shots.max = Math.max(shots.max, shots.now);
        if (opts.shotMs) await new Promise((r) => setTimeout(r, opts.shotMs));
        shots.now -= 1;
        return png();
      }
      const app = /resolve-activity .* (\S+)$/.exec(cmd);
      if (app && opts.onResolve) await opts.onResolve();
      if (app) return Buffer.from(app[1] === 'com.example.app' ? 'priority=0 preferredOrder=0\ncom.example.app/.MainActivity\n' : 'No activity found\n');
      if (cmd.endsWith('emu kill')) {
        exits.forEach((e) => e(0));
        return Buffer.from('OK');
      }
      return Buffer.from('');
    },
    spawn: (_file, args) => {
      calls.push(`spawn ${args.join(' ')}`);
      if (opts.spawnFails) {
        // 本物の spawn と同じく、起動できなかった知らせは後から届く
        return { kill: () => void killed++, onExit: (cb) => void setImmediate(() => cb(null, Object.assign(new Error('spawn emulator ENOENT'), { code: 'ENOENT' }))) };
      }
      devices.push(`emulator-${args[args.indexOf('-port') + 1]}`);
      return { kill: () => void killed++, onExit: (cb) => void exits.push(cb) };
    },
    sleep: async (ms) => {
      // 本物と同じく、ほかの処理に順番を譲る（譲らないと映しのループが回り続ける）
      await new Promise((r) => setImmediate(r));
      now += ms;
    },
    now: () => now,
    onChange: (_root, s) => void states.push(s),
    onFrame: (_root, f) => void frames.push(f),
  });
  return { w, calls, states, frames, shots, killed: () => killed };
}

test('PNG の大きさとエミュレータの空き番号', () => {
  assert.deepEqual(pngSize(png(720, 1280)), { width: 720, height: 1280 });
  assert.equal(pngSize(Buffer.from('not png')), null);
  assert.equal(freeEmulatorPort([]), 5554);
  assert.equal(freeEmulatorPort(['emulator-5554', 'R58N123', 'emulator-5556']), 5558);
});

test('avd を窓なしで起動し、起動を待ってからアプリを開く。閉じるとエミュレータを止める', async () => {
  const f = fake({ bootAfter: 2 });
  const s = await f.w.open('/p', { avd: 'Pixel_8', appId: 'com.example.app' }, 'default');
  assert.equal(s.status, 'open');
  assert.ok(f.calls.includes('spawn -avd Pixel_8 -port 5554 -no-window -no-audio -no-boot-anim'));
  assert.ok(f.calls.includes("-s emulator-5554 shell am start -W -n 'com.example.app/.MainActivity'"));
  assert.equal(s.note, undefined);
  assert.deepEqual(f.states.map((x) => x.status), ['starting', 'open']);
  // 「窓で触る」は無い（shown は常に false）
  assert.equal(s.shown, false);
  assert.equal(s.canShow, false);
  await f.w.close('/p');
  assert.ok(f.calls.includes('-s emulator-5554 emu kill'));
  assert.equal(f.w.state('/p').status, 'closed');
  assert.equal(f.w.state('/p').error, undefined);
});

test('同じ avd が動いていればそれを使い、閉じても止めない', async () => {
  const f = fake({ devices: ['emulator-5556'], avdNames: { 'emulator-5556': 'Pixel_8' } });
  await f.w.open('/p', { avd: 'Pixel_8' }, 'default');
  assert.ok(!f.calls.some((c) => c.startsWith('spawn')));
  await f.w.close('/p');
  assert.ok(!f.calls.some((c) => c.endsWith('emu kill')));
});

test('映している間だけ写しを撮り、入力を adb の命令にして流す', async () => {
  const f = fake({ devices: ['R58N123'] });
  await f.w.open('/p', { serial: 'R58N123' }, 'default');
  f.w.watch('/p', true);
  await new Promise((r) => setImmediate(r));
  assert.ok(f.frames.length >= 1);
  assert.deepEqual([f.frames[0].width, f.frames[0].height, f.frames[0].mime, f.frames[0].window], [1080, 2400, 'image/png', 'android']);
  f.w.input('/p', { kind: 'mouse', event: 'down', x: 0.5, y: 0.5 });
  f.w.input('/p', { kind: 'mouse', event: 'up', x: 0.5, y: 0.5 });
  f.w.watch('/p', false);
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(f.calls.includes('-s R58N123 shell input tap 540 1200'));
  const shots = f.calls.filter((c) => c.endsWith('screencap -p')).length;
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(f.calls.filter((c) => c.endsWith('screencap -p')).length, shots);
  await f.w.close('/p');
});

test('アプリが端末に入っていなければ、開いたまま知らせる', async () => {
  const f = fake({ devices: ['R58N123'] });
  const s = await f.w.open('/p', { serial: 'R58N123', appId: 'com.example.none' }, 'a');
  assert.equal(s.status, 'open');
  assert.match(s.note ?? '', /com\.example\.none/);
  assert.ok(!f.calls.some((c) => c.includes('am start')));
  await f.w.close('/p');
});

test('project.yaml の値は形を確かめ、端末のシェルに命令を渡さない', async () => {
  assert.equal(badTargetField({ appId: 'com.example.app', avd: 'Pixel_8_API_36', serial: '192.168.0.2:5555' }), null);
  for (const appId of ['com.example;reboot', 'com.example.app $(id)', "x'y", 'noDot', '1com.example']) assert.equal(badTargetField({ appId }), 'appId', appId);
  assert.equal(badTargetField({ avd: 'a b' }), 'avd');
  assert.equal(badTargetField({ serial: '-s x' }), 'serial');
  const f = fake({ devices: ['R58N123'] });
  const s = await f.w.open('/p', { serial: 'R58N123', appId: 'com.example;reboot' }, 'a');
  assert.equal(s.status, 'closed');
  assert.match(s.error ?? '', /appId/);
  // 端末には何も流していない
  assert.deepEqual(f.calls, []);
});

test('映しを止めてすぐ再開しても、写しを撮るループは 1 つ', async () => {
  const f = fake({ devices: ['R58N123'], shotMs: 5 });
  await f.w.open('/p', { serial: 'R58N123' }, 'a');
  f.w.watch('/p', true);
  // 1 枚目の写しを撮っている最中に止めて、すぐ再開する
  await new Promise((r) => setTimeout(r, 1));
  f.w.watch('/p', false);
  f.w.watch('/p', true);
  await new Promise((r) => setTimeout(r, 40));
  f.w.watch('/p', false);
  await f.w.close('/p');
  assert.equal(f.shots.max, 1);
});

test('エミュレータが無い・起動できないときは、例外にせず理由を出して閉じたまま', async () => {
  const none = await fake({ noEmulator: true }).w.open('/p', { avd: 'Pixel_8' }, 'a');
  assert.equal(none.status, 'closed');
  assert.match(none.error ?? '', /Android Emulator/);
  const f = fake({ spawnFails: true, bootAfter: 1e9 });
  await f.w.open('/p', { avd: 'Pixel_8' }, 'a');
  const s = f.w.state('/p');
  assert.equal(s.status, 'closed');
  assert.match(s.error ?? '', /ENOENT/);
});

test('打てない文字は捨てずに知らせ、打てる文字を打てば消える。アプリの知らせは残す', async () => {
  const f = fake({ devices: ['R58N123'] });
  await f.w.open('/p', { serial: 'R58N123', appId: 'com.example.none' }, 'a');
  f.w.watch('/p', true);
  await new Promise((r) => setImmediate(r));
  f.w.input('/p', { kind: 'text', text: '日本語' });
  assert.match(f.w.state('/p').note ?? '', /英数字と記号以外/);
  assert.match(f.w.state('/p').note ?? '', /com\.example\.none/);
  f.w.input('/p', { kind: 'text', text: 'abc' });
  assert.doesNotMatch(f.w.state('/p').note ?? '', /英数字と記号以外/);
  assert.match(f.w.state('/p').note ?? '', /com\.example\.none/);
  f.w.watch('/p', false);
  await f.w.close('/p');
});

test('閉じたら、待っていた入力は端末に送らない', async () => {
  const f = fake({ devices: ['R58N123'], shotMs: 0 });
  await f.w.open('/p', { serial: 'R58N123' }, 'a');
  f.w.watch('/p', true);
  await new Promise((r) => setTimeout(r, 5));
  f.w.watch('/p', false);
  f.w.input('/p', { kind: 'text', text: 'one\ntwo\nthree' });
  await f.w.close('/p');
  await new Promise((r) => setTimeout(r, 10));
  const typed = f.calls.filter((c) => c.includes('input text') || c.includes('keyevent'));
  // 閉じる前に流れ始めた最初の 1 つまで。残りの行と Enter は送らない
  assert.ok(typed.length <= 1, typed.join(' / '));
});

test('テスト先を切り替える前に、どのテスト先の写しも止める', async () => {
  const f = fake({ devices: ['R58N123'] });
  await f.w.open('/a', { serial: 'R58N123' }, 'x');
  f.w.watch('/a', true);
  await new Promise((r) => setTimeout(r, 5));
  f.w.unwatchAll();
  await new Promise((r) => setTimeout(r, 5));
  const n = f.calls.filter((c) => c.endsWith('screencap -p')).length;
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(f.calls.filter((c) => c.endsWith('screencap -p')).length, n);
  // 端末は閉じない（戻ってきたら映し直せる）
  assert.equal(f.w.state('/a').status, 'open');
  await f.w.close('/a');
});

test('起動する画面を調べている間に閉じたら、アプリを起動しない', async () => {
  let w: AndroidWindows | null = null;
  const f = fake({ devices: ['R58N123'], onResolve: async () => void (await w!.close('/p')) });
  w = f.w;
  const s = await f.w.open('/p', { serial: 'R58N123', appId: 'com.example.app' }, 'a');
  assert.equal(s.status, 'closed');
  assert.ok(!f.calls.some((c) => c.includes('am start')), f.calls.join(' / '));
});

test('開けないときは理由つきで閉じたまま', async () => {
  assert.match((await fake({ tools: false }).w.open('/p', { avd: 'X' }, 'a')).error ?? '', /Android SDK/);
  assert.match((await fake().w.open('/p', {}, 'a')).error ?? '', /avd か serial/);
  assert.match((await fake().w.open('/p', { serial: 'nope' }, 'a')).error ?? '', /nope/);
  const f = fake({ bootAfter: 1e9 });
  const s = await f.w.open('/p', { avd: 'Slow' }, 'a');
  assert.equal(s.status, 'closed');
  assert.match(s.error ?? '', /待ちきれません/);
  // 待ちきれずに止めたエミュレータは片付ける
  assert.ok(f.calls.some((c) => c.endsWith('emu kill')));
});
