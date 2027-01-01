// `gnosis-echo browser`: 動いているアプリ（ここでは偽物の口）につないで、人の見ているタブを読む・操作する
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 子の CLI は日本語で出す（端末のロケールに左右されない）
process.env.GNOSIS_ECHO_LANG = 'ja';

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(here, '../dist/bin.js');
const repo = path.resolve(here, '../../..');
// Unix ソケットのパスは 104 バイトまでなので、短い所を家にする（CLI にも同じ家を渡す）
const home = fs.mkdtempSync(process.platform === 'win32' ? path.join(os.tmpdir(), 'ec-') : '/tmp/ec-');
process.env.HOME = home;
process.env.USERPROFILE = home;
const core = await import(pathToFileURL(path.join(repo, 'packages/core/dist/index.js')).href);

// 偽物の口は同じプロセスで答えるので、CLI は待たずに（非同期で）走らせる
const cli = (...args) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [bin, ...args], { env: { ...process.env, HOME: home, USERPROFILE: home }, cwd: home });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });

test('アプリが動いていなければ終了コード 2 で、アプリを開くよう言う', async () => {
  const r = await cli('browser', 'read');
  assert.equal(r.code, 2);
  assert.match(r.stderr, /echo のアプリが動いていません/);
});

test('read はいまの画面、act は手を渡して結果といまの画面。止まった手があれば終了コード 1', async () => {
  const got = [];
  const page = { url: 'http://127.0.0.1/x', title: 'X', outline: '- button "保存"' };
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      if (req.op === 'read') return { ok: true, op: 'read', page };
      if (req.op === 'act') {
        got.push(req.steps);
        const results = req.steps.map((s, i) => (s.describe === '壊れる' ? { n: i + 1, describe: s.describe, ok: false, reason: '見つかりません' } : { n: i + 1, describe: s.describe, ok: true }));
        return { ok: true, op: 'act', results, stopped: false, page };
      }
      return { ok: true, op: 'status', app: 'gnosis-echo-test', projectRoot: null, projectName: null, browserOpen: true, url: page.url, title: page.title };
    },
  });
  try {
    const read = await cli('browser', 'read');
    assert.equal(read.code, 0, read.stderr);
    assert.match(read.stdout, /^URL: http:\/\/127\.0\.0\.1\/x\nタイトル: X\n\n- button "保存"/);

    const act = await cli('browser', 'act', '--steps', JSON.stringify([{ action: 'click', describe: '「保存」を押す', role: 'button', name: '保存' }]));
    assert.equal(act.code, 0, act.stderr);
    assert.match(act.stdout, /1\. ✅ 「保存」を押す\n\n# いまの画面\nURL:/);

    // 1 つの手・{ steps } の形も受け取る。--json は答えそのまま
    const one = await cli('browser', 'act', '--steps', JSON.stringify({ steps: [{ action: 'click', describe: '壊れる' }] }), '--json');
    assert.equal(one.code, 1);
    assert.equal(JSON.parse(one.stdout).results[0].reason, '見つかりません');
    assert.deepEqual(got.map((s) => s.length), [1, 1]);

    const status = await cli('browser', 'status');
    assert.match(status.stdout, /アプリ: gnosis-echo-test/);

    const none = await cli('browser', 'act');
    assert.equal(none.code, 2);
    assert.match(none.stderr, /手がありません/);
  } finally {
    close();
  }
});

test('--tab は net だけ。ほかに付けたら、別のタブに効かせずに断る', async () => {
  const got = [];
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      got.push(req);
      if (req.op === 'net') return { ok: true, op: 'net', entries: [], tabs: [] };
      return { ok: false, error: '知らない頼み' };
    },
  });
  try {
    const steps = JSON.stringify([{ action: 'click', describe: '押す', role: 'button', name: '保存' }]);
    for (const args of [['read', '--tab', 't5'], ['status', '--tab=t5'], ['act', '--steps', steps, '--tab', 't5'], ['shot', '--tab', 't5']]) {
      const r = await cli('browser', ...args);
      assert.equal(r.code, 2, args.join(' '));
      assert.match(r.stderr, /--tab はありません。先に browser tab <id>/);
    }
    assert.deepEqual(got, [], 'アプリには何も頼まない');

    const net = await cli('browser', 'net', '--tab', 't5');
    assert.equal(net.code, 0, net.stderr);
    assert.equal(got.filter((r) => r.op === 'net')[0]?.tab, 't5');
  } finally {
    close();
  }
});

test('bookmark: 一覧は列の順の木、変更は頼みに直して渡す（URL の無い add は見えているタブ）', async () => {
  const got = [];
  const items = [
    { kind: 'bookmark', id: 'bm-1', title: 'Mail', url: 'https://mail.example.test/' },
    { kind: 'folder', id: 'bf-1', title: '仕事', items: [{ kind: 'bookmark', id: 'bm-2', title: 'Chat', url: 'https://chat.example.test/' }] },
    { kind: 'folder', id: 'bf-2', title: '空', items: [] },
  ];
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      if (req.op !== 'bookmarks') return { ok: false, error: '知らない頼み' };
      got.push(req.change ?? null);
      if (req.change?.kind === 'rm' && req.change.id === 'bm-none') return { ok: false, error: 'お気に入り・フォルダ「bm-none」はありません' };
      return { ok: true, op: 'bookmarks', items, ...(req.change ? { changed: 'bm-9' } : {}) };
    },
  });
  try {
    const list = await cli('browser', 'bookmark');
    assert.equal(list.code, 0, list.stderr);
    assert.equal(list.stdout, 'bm-1  Mail  https://mail.example.test/\nbf-1  📁 仕事\n  bm-2  Chat  https://chat.example.test/\nbf-2  📁 空（空）\n');

    const added = await cli('browser', 'bookmark', 'add', '--folder', 'bf-1', '--json');
    assert.equal(added.code, 0, added.stderr);
    assert.equal(JSON.parse(added.stdout).changed, 'bm-9');
    assert.equal(JSON.parse(added.stdout).items.length, 3);

    for (const args of [
      ['add', 'https://doc.example.test/', '--title', 'Doc'],
      ['folder', '新しい', 'フォルダ'],
      ['rename', 'bf-1', 'Work'],
      ['move', 'bm-1', '--before', 'bm-2'],
      ['move', 'bm-2', '--top'],
      ['rm', 'bf-2'],
    ]) {
      const r = await cli('browser', 'bookmark', ...args);
      assert.equal(r.code, 0, r.stderr);
    }
    assert.deepEqual(got, [
      null,
      { kind: 'add', folder: 'bf-1' },
      { kind: 'add', url: 'https://doc.example.test/', title: 'Doc' },
      { kind: 'folder', title: '新しい フォルダ' },
      { kind: 'rename', id: 'bf-1', title: 'Work' },
      { kind: 'move', id: 'bm-1', before: 'bm-2' },
      { kind: 'move', id: 'bm-2', folder: null },
      { kind: 'rm', id: 'bf-2' },
    ]);

    const missing = await cli('browser', 'bookmark', 'rm', 'bm-none');
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /bm-none/);
    const bad = await cli('browser', 'bookmark', 'move', 'bm-1', '--top', '--folder', 'bf-1');
    assert.equal(bad.code, 2);
    const unknown = await cli('browser', 'bookmark', 'sort');
    assert.equal(unknown.code, 2);
    assert.equal(got.length, 9);
  } finally {
    close();
  }
});

test('tabs は id で並べ、tab・close・move は id をそのまま渡す。番号はアプリが断り、終了コード 1', async () => {
  const got = [];
  const tabs = [
    { n: 1, id: 't7', session: 'admin@pc', title: 'A', url: 'http://x/a', active: true },
    { n: 2, id: 't3', session: 'admin@pc', title: 'B', url: 'http://x/b', active: false },
  ];
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      got.push(req);
      if (req.op === 'tab' || req.op === 'close' || req.op === 'move') {
        const r = core.resolveControlTab(tabs, req.id);
        if ('error' in r) return { ok: false, error: r.error };
      }
      return { ok: true, op: 'tabs', tabs, page: null };
    },
  });
  try {
    const list = await cli('browser', 'tabs');
    assert.equal(list.code, 0, list.stderr);
    assert.match(list.stdout, /^▶ t7 {2}\[admin@pc\] A {2}http:\/\/x\/a\n {2}t3 {2}\[admin@pc\] B/);

    const byNumber = await cli('browser', 'close', '2');
    assert.equal(byNumber.code, 1);
    assert.match(byNumber.stderr, /id でタブを指して/);

    assert.equal((await cli('browser', 'move', 't3', 't7')).code, 0);
    assert.equal((await cli('browser', 'move', 't7', 't3', '--after')).code, 0);
    assert.equal((await cli('browser', 'move', 't7', 'end', '--browser', '--json')).code, 0);
    const moves = got.filter((r) => r.op === 'move').map(({ id, to, after, browser }) => ({ id, to, after, browser }));
    assert.deepEqual(moves, [
      { id: 't3', to: 't7', after: false, browser: false },
      { id: 't7', to: 't3', after: true, browser: false },
      { id: 't7', to: null, after: false, browser: true },
    ]);

    // 先が無ければ、アプリに頼まずに断る
    const n = got.length;
    assert.equal((await cli('browser', 'move', 't7')).code, 2);
    assert.equal(got.length, n);
  } finally {
    close();
  }
});

test('open は --in・--account の開き先を渡し、開き先を読み捨てる前の版のアプリなら違う所に開いたと断る', async () => {
  const got = [];
  // old = 開き先を知らない前の版（見えている共通のタブのセッションに開く）
  let old = false;
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      got.push(req);
      const session = old ? '共通' : req.in ? 'admin@pc' : req.account ? `${req.account}@pc` : '共通';
      const tabs = [
        { n: 1, id: 't1', session: 'admin@pc', title: 'A', url: 'http://x/a', active: false },
        { n: 2, id: 't2', session: '共通', title: 'C', url: 'http://x/c', active: false },
        { n: 3, id: 't9', session, title: 'N', url: req.url, active: true, group: 'cli' },
      ];
      return { ok: true, op: 'tabs', tabs, page: null };
    },
  });
  try {
    assert.equal((await cli('browser', 'open', 'http://x/n', '--in', 't1')).code, 0);
    assert.equal((await cli('browser', 'open', 'http://x/n', '--account', 'member')).code, 0);
    assert.equal((await cli('browser', 'open', 'http://x/n')).code, 0);
    assert.deepEqual(
      got.map(({ in: inTab, account }) => ({ in: inTab, account })),
      [{ in: 't1', account: undefined }, { in: undefined, account: 'member' }, { in: undefined, account: undefined }],
    );

    old = true;
    const wrongIn = await cli('browser', 'open', 'http://x/n', '--in', 't1');
    assert.equal(wrongIn.code, 1);
    assert.match(wrongIn.stderr, /開き先の指定どおりに開けませんでした（開いたのは 共通/);
    assert.equal((await cli('browser', 'open', 'http://x/n', '--account', 'member', '--json')).code, 1);
    // 開き先を付けなければ前と同じ（どこに開いても見えているタブのセッション）
    assert.equal((await cli('browser', 'open', 'http://x/n')).code, 0);

    // 値の無い開き先は、アプリに頼まずに断る
    const n = got.length;
    assert.equal((await cli('browser', 'open', 'http://x/n', '--account')).code, 2);
    assert.equal((await cli('browser', 'open', 'http://x/n', '--account=')).code, 2);
    assert.equal((await cli('browser', 'open', 'http://x/n', '--in', ' ')).code, 2);
    assert.equal(got.length, n);
  } finally {
    close();
  }
});

test('open: 今のアプリは裏に開いて CLI のタブ（cli）にする。見えているタブが別のセッションのままでも、開いた所で確かめる', async () => {
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      // 人は共通のタブを見たまま（active）。開いたタブは裏で、cli の印が付く
      const tabs = [
        { n: 1, id: 't2', session: '共通', title: 'C', url: 'http://x/c', active: true },
        { n: 2, id: 't9', session: `${req.account}@pc`, title: 'N', url: req.url, active: false, group: 'cli', cli: true },
      ];
      return { ok: true, op: 'tabs', tabs, page: null };
    },
  });
  try {
    const r = await cli('browser', 'open', 'http://x/n', '--account', 'member');
    assert.equal(r.code, 0);
    // 一覧では ▶ が人の見ているタブ、* が CLI のタブ
    assert.match(r.stdout, /^▶ t2 .*http:\/\/x\/c$/m);
    assert.match(r.stdout, /^ {2}t9 .*http:\/\/x\/n {2}← CLI$/m);
  } finally {
    close();
  }
});

test('smoke:計画の確認を --base に解いて流し、期待の照合と写しを実行先ごとのフォルダに残す。見当たらなければ終了コード 1', async () => {
  const acts = [];
  const page = { url: 'http://localhost:3000/spot', title: 'Spot', outline: '- button "タグの設定"\n- dialog "タグの設定"' };
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      if (req.op === 'act') {
        acts.push(req.steps);
        // 3 つ目の確認は人が止める
        const stopped = req.steps[0].path === 'http://localhost:3000/stop';
        const results = req.steps.map((s, i) => ({ n: i + 1, describe: s.describe, ok: true }));
        return { ok: true, op: 'act', results, stopped, page: stopped ? { ...page, url: 'https://auth.example/login' } : page };
      }
      if (req.op === 'shot') return { ok: true, op: 'shot', dataUrl: 'data:image/jpeg;base64,' + Buffer.from('jpg').toString('base64') };
      return { ok: true, op: 'status', app: 'gnosis-echo-test', projectRoot: null, projectName: null, browserOpen: true, url: page.url, title: page.title };
    },
  });
  const dir = fs.mkdtempSync(path.join(home, 'smk-'));
  const plan = path.join(dir, 'pr-1.yaml');
  fs.writeFileSync(
    plan,
    `checks:
  - name: spot
    steps:
      - { action: goto, path: /spot, describe: 開く }
      - { action: fill, role: textbox, name: 検索, value: ひみつ, describe: 検索に入れる }
      - { action: click, role: button, name: タグの設定, describe: 押す }
    expect: ['dialog "タグの設定"']
  - name: digital
    steps:
      - { action: goto, path: /digital, describe: 開く }
    expect: ['button "登録"']
  - name: stop
    steps:
      - { action: goto, path: /stop, describe: 開く }
  - name: after
    steps:
      - { action: goto, path: /after, describe: 開く }
`,
  );
  try {
    const out = path.join(dir, 'out');
    const r = await cli('browser', 'smoke', plan, '--base', 'http://localhost:3000', '--out', out, '--version', 'abc1234');
    assert.equal(r.code, 1, r.stderr);
    assert.match(r.stdout, /^✅ spot\n❌ digital（expect-missing）: 見当たらない: button "登録"\n❌ stop（stopped）: 人が止めました\n流していない: after\n\n実行先: http:\/\/localhost:3000\/（localhost-3000）・版（申告）: abc1234\n結果: /);
    // goto は --base に解いて渡す。人が止めた後の確認は送らない
    assert.deepEqual(acts.map((s) => s[0].path), ['http://localhost:3000/spot', 'http://localhost:3000/digital', 'http://localhost:3000/stop']);
    // 結果の置き場: 確認ごとの json・画面の行・写しと summary。入れた値は残さない
    assert.deepEqual(fs.readdirSync(out).sort(), ['digital.jpg', 'digital.json', 'digital.read.txt', 'spot.jpg', 'spot.json', 'spot.read.txt', 'stop.jpg', 'stop.json', 'stop.read.txt', 'summary.json']);
    const spot = JSON.parse(fs.readFileSync(path.join(out, 'spot.json'), 'utf8'));
    assert.equal(spot.kind, 'ok');
    assert.deepEqual(spot.plan.steps[1], { action: 'fill', role: 'textbox', name: '検索', describe: '検索に入れる' });
    const summary = JSON.parse(fs.readFileSync(path.join(out, 'summary.json'), 'utf8'));
    assert.equal(summary.ok, false);
    assert.equal(summary.claimedVersion, 'abc1234');
    assert.equal(summary.label, 'localhost-3000');
    assert.deepEqual(summary.skipped, ['after']);
    assert.deepEqual(summary.checks.map((c) => [c.name, c.kind, c.missing]), [['spot', 'ok', []], ['digital', 'expect-missing', ['button "登録"']], ['stop', 'stopped', []]]);
    assert.equal(fs.readFileSync(path.join(out, 'spot.jpg'), 'utf8'), 'jpg');
    assert.match(fs.readFileSync(path.join(out, 'spot.read.txt'), 'utf8'), /^URL: http:\/\/localhost:3000\/spot\n/);

    // --only で絞る。--json は summary と dir。--base が無ければ終了コード 2
    const one = await cli('browser', 'smoke', plan, '--base', 'http://localhost:3000', '--out', path.join(dir, 'one'), '--only', 'spot', '--json');
    assert.equal(one.code, 0, one.stderr);
    assert.deepEqual(JSON.parse(one.stdout).checks.map((c) => c.name), ['spot']);
    const noBase = await cli('browser', 'smoke', plan, '--out', path.join(dir, 'x'));
    assert.equal(noBase.code, 2);
    assert.match(noBase.stderr, /--base <URL>/);
  } finally {
    close();
  }
});

test('app schedule: タグを渡し、入/切では対象と保留を送り直さない。id との同時指定は断る', async () => {
  const got = [];
  const schedule = { id: 's-1', cron: '0 3 * * *', tags: ['nightly'], by: 'tags', count: 0, held: [{ id: 'login', title: 'ログイン' }], enabled: true, next: null };
  const { close } = await core.serveControl({ app: 'gnosis-echo-test', handle: async (req) => {
    if (req.op !== 'schedules') return { ok: false, error: '知らない頼み' };
    if (req.save) got.push(req.save);
    return { ok: true, op: 'schedules', schedules: [schedule], tagSelection: true };
  } });
  try {
    const added = await cli('app', 'schedule', 'add', '--cron', schedule.cron, '--tag', 'Nightly');
    assert.equal(added.code, 0, added.stderr);
    assert.match(added.stdout, /tag:nightly/);
    assert.match(added.stdout, /保留 1 件: login/);
    assert.match(added.stdout, /全部「保留」/);
    for (const action of ['off', 'on']) {
      const result = await cli('app', 'schedule', action, 's-1');
      assert.equal(result.code, 0, result.stderr);
    }
    assert.deepEqual(got, [
      { cron: schedule.cron, enabled: true, tags: ['nightly'] },
      { id: 's-1', enabled: false }, { id: 's-1', enabled: true },
    ]);
    const both = await cli('app', 'schedule', 'add', '--cron', schedule.cron, '--tag', 'nightly', '--test', 'login');
    assert.equal(both.code, 2);
    assert.match(both.stderr, /同時に指定できません/);
    assert.equal(got.length, 3);
    for (const tagArgs of [['--tag', ' '], ['--tag', ''] , ['--tag']]) {
      const invalid = await cli('app', 'schedule', 'add', '--cron', schedule.cron, ...tagArgs);
      assert.equal(invalid.code, 2);
      assert.match(invalid.stderr, /タグを指定|--tag にはタグ名|形に合いません/);
    }
    assert.equal(got.length, 3);
  } finally { close(); }
});

test('app schedule: 旧版アプリにタグ指定を送らない（タグを無視してぜんぶになるのを防ぐ）', async () => {
  const got = [];
  const { close } = await core.serveControl({ app: 'gnosis-echo-test', handle: async (req) => {
    got.push(req);
    return { ok: true, op: 'schedules', schedules: [{ id: 'old', cron: '0 9 * * *', tests: ['login'], enabled: true, next: null }] };
  } });
  try {
    const result = await cli('app', 'schedule', 'add', '--cron', '0 3 * * *', '--tag', 'nightly');
    assert.equal(result.code, 2);
    assert.match(result.stderr, /アプリを更新/);
    assert.ok(got.every((req) => !req.save));
    const off = await cli('app', 'schedule', 'off', 'old');
    assert.equal(off.code, 0, off.stderr);
    assert.deepEqual(got.at(-1).save, { id: 'old', enabled: false, cron: '0 9 * * *', tests: ['login'] });
  } finally { close(); }
});

test('audit / memory / timings / speed は見えているタブを測り、fill はテストデータを入れ、mark は履歴に区切りを入れる', async () => {
  const asks = [];
  const values = {
    audit: { findings: [{ kind: 'noname', label: '名前の無いボタン', detail: 'button.x', target: {} }], counts: { noname: 1 }, labels: {} },
    memory: { process: 142_000_000, heapUsed: 12_000_000, heapTotal: 20_000_000, nodes: 800, listeners: 40 },
    timings: [{ id: 't1', label: '「送信」をクリックする', start: 1000, end: 2200, requests: 3, running: false }],
    speed: { bps: 1_500_000, last: 3_000_000 },
  };
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      asks.push(req);
      if (req.op === 'measure') return { ok: true, op: 'measure', what: req.what, value: values[req.what] };
      if (req.op === 'fill') return { ok: true, op: 'fill', filled: 4 };
      if (req.op === 'mark') return { ok: true, op: 'mark', entry: { kind: 'mark', title: req.title ?? '' } };
      return { ok: true, op: 'status', app: 'gnosis-echo-test', projectRoot: null, projectName: null, browserOpen: true, url: null, title: null };
    },
  });
  try {
    const audit = await cli('browser', 'audit');
    assert.equal(audit.code, 0, audit.stderr);
    assert.match(audit.stdout, /簡易監査: 1 件\n {2}名前の無いボタン {2}button\.x/);
    assert.match((await cli('browser', 'memory')).stdout, /プロセス 142 MB・JS ヒープ 12 MB \/ 20 MB・DOM 800・リスナー 40/);
    assert.match((await cli('browser', 'timings')).stdout, /「送信」をクリックする {2}要求 3/);
    assert.deepEqual(JSON.parse((await cli('browser', 'speed', '--json')).stdout), { speed: values.speed });

    assert.match((await cli('browser', 'fill', 'edge', '--all')).stdout, /4 個の欄に入れました/);
    assert.equal((await cli('browser', 'fill', 'weird')).code, 2);
    assert.match((await cli('browser', 'mark', 'ログイン後')).stdout, /区切りを入れました/);
    assert.deepEqual(asks.filter((a) => a.op !== 'status' && a.op !== 'measure').map(({ token: _t, caller: _c, ...a }) => a), [
      { op: 'fill', flavor: 'edge', onlyEmpty: false },
      { op: 'mark', title: 'ログイン後' },
    ]);
  } finally {
    close();
  }
});

test('agent list / delete・app jobs / job answer・browser ai は会話・仕事・AI のブラウザを扱う（相談の写しは外す）', async () => {
  const asks = [];
  const chats = [{ id: 'c1', title: 'ログインを確かめる', phase: 'idle', updatedAt: '2026-12-10T01:00:00Z', messageCount: 3, asking: true }];
  const jobs = [{ id: 'j1', status: 'consulting', stage: '', chatTitle: 'ログイン', item: { title: '2 段階認証' }, consultations: [{ id: 'q1', title: 'コードが要ります', text: '…', shot: 'AAAA' }] }];
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      asks.push(req);
      if (req.op === 'chats') return { ok: true, op: 'chats', chats };
      if (req.op === 'jobs') return { ok: true, op: 'jobs', jobs };
      if (req.op === 'ai-browsers') return { ok: true, op: 'ai-browsers', items: [{ id: 'a1', kind: 'job', title: '2 段階認証', running: true, waiting: true }] };
      return { ok: true, op: 'status', app: 'gnosis-echo-test', projectRoot: null, projectName: null, browserOpen: true, url: null, title: null };
    },
  });
  try {
    const list = await cli('agent', 'list');
    assert.equal(list.code, 0, list.stderr);
    assert.match(list.stdout, /c1 {2}2026-12-10 01:00 {2}idle（質問中） {2}ログインを確かめる/);
    assert.match((await cli('agent', 'delete', 'c1')).stdout, /会話を消しました: c1/);
    assert.equal((await cli('agent', 'delete')).code, 2);

    const j = await cli('app', 'jobs');
    assert.match(j.stdout, /j1 {2}consulting {2}ログイン \/ 2 段階認証\n {2}相談 q1: コードが要ります/);
    const jj = JSON.parse((await cli('app', 'jobs', '--json')).stdout);
    assert.equal(jj.jobs[0].consultations[0].shot, undefined);
    assert.equal(jj.jobs[0].consultations[0].hasShot, true);
    assert.equal((await cli('app', 'job', 'answer', 'j1', 'q1', '123456 を', '打った')).code, 0);
    assert.equal((await cli('app', 'job', 'answer', 'j1', 'q1')).code, 2);
    assert.match((await cli('browser', 'ai')).stdout, /a1 {2}job {2}人の手を待っています {2}2 段階認証/);
    const sent = asks.filter((a) => a.op !== 'status').map(({ token: _t, caller: _c, ...a }) => a);
    assert.deepEqual(sent, [
      { op: 'chats' },
      { op: 'chats', remove: 'c1' },
      { op: 'jobs' },
      { op: 'jobs' },
      { op: 'jobs', answer: { jobId: 'j1', consultationId: 'q1', choice: '答えた', note: '123456 を 打った' } },
      { op: 'ai-browsers' },
    ]);
  } finally {
    close();
  }
});

test('app settings: 設定を見せ、set の鍵と値を頼みに直す（形の違う値は頼まずに 2）', async () => {
  const asks = [];
  const settings = { language: 'system', theme: 'dark', tabIdleHours: 6, runConcurrency: 2, trackers: 'block', carrySites: ['example.test'], notifications: { waiting: true, finished: false, sound: true }, identity: { name: 'tester', hostLabel: 'mac' }, storage: { quotaMB: 2000, usage: { bytes: 5_000_000, runs: 3 } } };
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      asks.push(req);
      if (req.op === 'settings') return { ok: true, op: 'settings', settings, ...(req.prune ? { pruned: { deleted: ['r1'] } } : {}) };
      return { ok: true, op: 'status', app: 'gnosis-echo-test', projectRoot: null, projectName: null, browserOpen: true, url: null, title: null };
    },
  });
  try {
    const show = await cli('app', 'settings');
    assert.equal(show.code, 0, show.stderr);
    assert.match(show.stdout, /run-concurrency {2}2\n/);
    assert.match(show.stdout, /theme {12}dark\n/);
    assert.match(show.stdout, /runs-quota-mb {4}2000（いま 5\.0 MB・実行 3 件）/);
    assert.equal((await cli('app', 'settings', 'set', 'run-concurrency', '4', 'theme', 'light', 'notify-sound', 'off', 'carry-sites', 'a.test, b.test', 'name', '山田')).code, 0);
    assert.match((await cli('app', 'settings', 'prune')).stdout, /消した実行 1 件/);
    assert.equal((await cli('app', 'settings', 'set', 'notify-sound', 'maybe')).code, 2);
    assert.equal((await cli('app', 'settings', 'set', 'nope', '1')).code, 2);
    assert.equal((await cli('app', 'settings', 'set', 'theme', 'black')).code, 2);
    assert.equal((await cli('app', 'settings', 'set', 'language')).code, 2);
    const sent = asks.filter((a) => a.op === 'settings').map(({ token: _t, caller: _c, ...a }) => a);
    assert.deepEqual(sent, [
      { op: 'settings' },
      { op: 'settings', set: { runConcurrency: 4, theme: 'light', notifications: { sound: false }, carrySites: ['a.test', 'b.test'], identity: { name: '山田' } } },
      { op: 'settings', prune: true },
    ]);
  } finally {
    close();
  }
});

test('app update・app account: 更新とアカウントの状態を見せ、頼みに直す（id の要るものは頼まずに 2）', async () => {
  const asks = [];
  const status = { state: 'available', currentVersion: '0.3.0', mode: 'auto', autoCheck: true, version: '0.3.1' };
  const authView = { configured: true, signedIn: true, pending: false, user: { id: 'u1', email: 'me@example.test' }, accounts: [{ id: 'u1', email: 'me@example.test' }, { id: 'u2', name: 'sub' }] };
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      asks.push(req);
      if (req.op === 'update') return { ok: true, op: 'update', status, ...(req.action === 'install' ? { installing: true } : {}) };
      if (req.op === 'account') {
        if (req.action === 'status') return { ok: true, op: 'account', auth: authView, workspaces: { signedIn: true, items: [{ id: 'w1', name: 'チーム', role: 'admin' }], current: 'w1', portal: null } };
        if (req.action === 'billing') return { ok: true, op: 'account', auth: authView, billing: { signedIn: true, workspace: 'w1', workspaces: [], billing: { plan: 'team', status: 'active', active: true, periodEnd: '2027-01-10', customer: true, canManage: true, plans: [] } } };
        return { ok: true, op: 'account', auth: authView };
      }
      return { ok: true, op: 'status', app: 'gnosis-echo-test', projectRoot: null, projectName: null, browserOpen: true, url: null, title: null };
    },
  });
  try {
    const u = await cli('app', 'update');
    assert.equal(u.code, 0, u.stderr);
    assert.match(u.stdout, /今の版: 0\.3\.0（auto）\n状態: available \(新しい版 0\.3\.1\)/);
    assert.match((await cli('app', 'update', 'install')).stdout, /更新を入れて再起動します/);
    assert.equal((await cli('app', 'update', 'nope')).code, 2);
    const a = await cli('app', 'account');
    assert.match(a.stdout, /サインイン: me@example\.test\n▶ u1 {2}me@example\.test\n {2}u2 {2}sub\n▶ ワークスペース w1 {2}チーム（admin）/);
    assert.match((await cli('app', 'account', 'billing', 'w1')).stdout, /契約: team（active）・次の更新 2027-01-10/);
    assert.equal((await cli('app', 'account', 'sign-in', '--add')).code, 0);
    assert.equal((await cli('app', 'account', 'switch')).code, 2);
    const sent = asks.filter((x) => x.op === 'update' || x.op === 'account').map(({ token: _t, caller: _c, ...x }) => x);
    assert.deepEqual(sent, [
      { op: 'update', action: 'status' },
      { op: 'update', action: 'install' },
      { op: 'account', action: 'status' },
      { op: 'account', action: 'billing', id: 'w1' },
      { op: 'account', action: 'sign-in', add: true },
    ]);
  } finally {
    close();
  }
});

test('app update download は待たずに返り、app account billing はサインイン無し・所属無しを分けて言う', async () => {
  let billing = { signedIn: false, workspace: null, workspaces: [], billing: null };
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      if (req.op === 'update') return { ok: true, op: 'update', status: { state: 'downloading', currentVersion: 'abc1234', mode: 'source', autoCheck: true } };
      if (req.op === 'account') return { ok: true, op: 'account', auth: { configured: true, signedIn: false, pending: false, user: null, accounts: [] }, billing };
      return { ok: true, op: 'status', app: 'gnosis-echo-test', projectRoot: null, projectName: null, browserOpen: true, url: null, title: null };
    },
  });
  try {
    assert.match((await cli('app', 'update', 'download')).stdout, /済むとそのまま入れて再起動します/);
    assert.match((await cli('app', 'account', 'billing')).stdout, /契約: サインインしていません/);
    billing = { signedIn: true, workspace: null, workspaces: [], billing: null };
    assert.match((await cli('app', 'account', 'billing')).stdout, /契約: 入っているワークスペースがありません/);
  } finally {
    close();
  }
});

test('app ai: 接続の一覧・使った量・足す・試す・既定・消すを頼みに直す（キーは環境変数から、行には書かせない）', async () => {
  const asks = [];
  const connections = [
    { id: 'a1', label: 'Claude', kind: 'anthropic', model: 'claude-opus-5-5', hasKey: true, isDefault: true },
    { id: 'a2', label: '社内', kind: 'compatible', model: 'm', endpoint: 'https://ai.example.test/v1', hasKey: false, isDefault: false },
  ];
  const totals = { calls: 2, input: 1200, output: 30, cacheRead: 0 };
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      asks.push(req);
      if (req.op === 'ai') {
        if (req.action === 'models' && req.draft?.apiKey === 'bad-key') return { ok: true, op: 'ai', connections, models: [], modelsError: 'invalid x-api-key' };
        if (req.action === 'models') return { ok: true, op: 'ai', connections, models: ['claude-opus-5-5', 'claude-sonnet-5-5'] };
        if (req.action === 'usage') return { ok: true, op: 'ai', connections, usage: { a1: { today: totals, week: totals, month: totals } } };
        if (req.action === 'test') return { ok: true, op: 'ai', connections, tested: true };
        return { ok: true, op: 'ai', connections };
      }
      return { ok: true, op: 'status', app: 'gnosis-echo-test', projectRoot: null, projectName: null, browserOpen: true, url: null, title: null };
    },
  });
  process.env.ECHO_TEST_AI_KEY = 'test-key-value';
  try {
    const list = await cli('app', 'ai');
    assert.equal(list.code, 0, list.stderr);
    assert.match(list.stdout, /★ a1 {2}Claude {2}anthropic {2}claude-opus-5-5\n/);
    assert.match(list.stdout, /  a2 {2}社内 {2}compatible {2}m {2}（キーなし）/);
    assert.match((await cli('app', 'ai', 'usage')).stdout, /今日 2 回（入力 1,200・出力 30）/);
    assert.equal((await cli('app', 'ai', 'models', 'Claude')).stdout, 'claude-opus-5-5\nclaude-sonnet-5-5\n');
    assert.equal((await cli('app', 'ai', 'add', '--kind', 'anthropic', '--key-env', 'ECHO_TEST_AI_KEY', '--label', '個人')).code, 0);
    assert.match((await cli('app', 'ai', 'test', 'a1')).stdout, /つながりました/);
    assert.equal((await cli('app', 'ai', 'default', 'a2')).code, 0);
    assert.equal((await cli('app', 'ai', 'delete', 'a2')).code, 0);
    assert.equal((await cli('app', 'ai', 'add', '--key-env', 'ECHO_TEST_AI_KEY')).code, 2);
    assert.equal((await cli('app', 'ai', 'add', '--kind', 'openai', '--key-env', 'ECHO_TEST_NO_SUCH_KEY')).code, 2);
    assert.equal((await cli('app', 'ai', 'delete')).code, 2);
    assert.equal((await cli('app', 'ai', 'models', '--kind', 'openai', '--key-env', 'ECHO_TEST_AI_KEY')).code, 2);
    assert.equal((await cli('app', 'ai', 'models')).code, 2);
    // モデルを読めなかったら --json でも 1 で終わる（自動の操作が失敗に気づけるように）
    process.env.ECHO_TEST_AI_KEY = 'bad-key';
    const badJson = await cli('app', 'ai', 'models', '--key-env', 'ECHO_TEST_AI_KEY', '--json');
    assert.equal(badJson.code, 1);
    assert.match(badJson.stdout, /"modelsError": "invalid x-api-key"/);
    assert.equal((await cli('app', 'ai', 'models', '--key-env', 'ECHO_TEST_AI_KEY')).code, 1);
    const sent = asks.filter((a) => a.op === 'ai').map(({ token: _t, caller: _c, ...a }) => a);
    assert.deepEqual(sent, [
      { op: 'ai', action: 'list' },
      { op: 'ai', action: 'usage' },
      { op: 'ai', action: 'models', id: 'Claude' },
      { op: 'ai', action: 'save', draft: { kind: 'anthropic', label: '個人', apiKey: 'test-key-value' } },
      { op: 'ai', action: 'test', id: 'a1', draft: {} },
      { op: 'ai', action: 'default', id: 'a2' },
      { op: 'ai', action: 'delete', id: 'a2' },
      { op: 'ai', action: 'models', draft: { apiKey: 'bad-key' } },
      { op: 'ai', action: 'models', draft: { apiKey: 'bad-key' } },
    ]);
  } finally {
    delete process.env.ECHO_TEST_AI_KEY;
    close();
  }
});

test('app sync・app authenticators: 状態を見せ、頼みに直す（鍵は環境変数から・形の違うものは頼まずに 2）', async () => {
  const asks = [];
  const status = { enabled: true, state: 'idle', vault: { state: 'ready', secrets: { totp: true }, devices: [{ id: 'd1', name: 'mac', me: true, state: 'ok', pub: 'P' }, { id: 'd2', name: 'win', state: 'compare', code: '1234', pub: 'Q' }] } };
  const items = [{ id: 'k1', origin: 'https://example.test', user: 'me@example.test', addedAt: '2026-12-10T00:00:00Z' }];
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      asks.push(req);
      if (req.op === 'sync') return { ok: true, op: 'sync', status };
      if (req.op === 'authenticators') return { ok: true, op: 'authenticators', items, ...(req.action === 'here' ? { here: { origin: 'https://example.test', keys: [{ id: 'k1', name: 'me', chosen: true }] } } : {}) };
      return { ok: true, op: 'status', app: 'gnosis-echo-test', projectRoot: null, projectName: null, browserOpen: true, url: null, title: null };
    },
  });
  process.env.ECHO_TEST_TOTP = 'JBSWY3DPEHPK3PXP';
  try {
    const s = await cli('app', 'sync');
    assert.equal(s.code, 0, s.stderr);
    assert.match(s.stdout, /同期: idle\n秘密の共有: ready \(totp\)\n {2}▶ d1 {2}mac {2}ok\n {4}d2 {2}win {2}compare {2}1234/);
    assert.equal((await cli('app', 'sync', 'secret', 'totp', 'off')).code, 0);
    assert.equal((await cli('app', 'sync', 'vault', 'approve', 'd2')).code, 0);
    assert.equal((await cli('app', 'sync', 'vault', 'confirm', 'yes')).code, 0);
    assert.equal((await cli('app', 'sync', 'vault', 'approve')).code, 2);
    assert.equal((await cli('app', 'sync', 'secret', 'cards', 'on')).code, 2);
    assert.match((await cli('app', 'authenticators')).stdout, /k1 {2}https:\/\/example\.test {2}me@example\.test/);
    assert.match((await cli('app', 'authenticators', 'here')).stdout, /▶ k1 {2}me/);
    assert.equal((await cli('app', 'authenticators', 'add', 'https://example.test', '--key-env', 'ECHO_TEST_TOTP')).code, 0);
    assert.equal((await cli('app', 'authenticators', 'add', 'https://example.test')).code, 2);
    assert.equal((await cli('app', 'authenticators', 'remove', 'k1')).code, 0);
    const sent = asks.filter((x) => x.op === 'sync' || x.op === 'authenticators').map(({ token: _t, caller: _c, ...x }) => x);
    assert.deepEqual(sent, [
      { op: 'sync', action: 'status' },
      { op: 'sync', action: 'secret', kind: 'totp', on: false },
      { op: 'sync', action: 'vault', vault: { type: 'approve', id: 'd2' } },
      { op: 'sync', action: 'vault', vault: { type: 'confirm', ok: true } },
      { op: 'authenticators', action: 'list' },
      { op: 'authenticators', action: 'here' },
      { op: 'authenticators', action: 'add', site: 'https://example.test', key: 'JBSWY3DPEHPK3PXP' },
      { op: 'authenticators', action: 'remove', id: 'k1' },
    ]);
  } finally {
    delete process.env.ECHO_TEST_TOTP;
    close();
  }
});

test('app authenticators remove・app sync vault rebuild: 画面の人の確かめを待たず、その文を出して終了コード 1', async () => {
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      if (req.op === 'sync') return { ok: true, op: 'sync', status: { enabled: true, state: 'idle' }, waiting: '秘密の共有を作り直しますか？' };
      if (req.op === 'authenticators') return { ok: true, op: 'authenticators', items: [], waiting: '認証アプリの鍵（me）を消しますか？' };
      return { ok: true, op: 'status', app: 'gnosis-echo-test', projectRoot: null, projectName: null, browserOpen: true, url: null, title: null };
    },
  });
  try {
    const rm = await cli('app', 'authenticators', 'remove', 'k1');
    assert.equal(rm.code, 1, rm.stderr);
    assert.match(rm.stderr, /人の確かめを待っています: 認証アプリの鍵（me）を消しますか？/);
    const rb = await cli('app', 'sync', 'vault', 'rebuild', '--json');
    assert.equal(rb.code, 1, rb.stderr);
    assert.equal(JSON.parse(rb.stdout).waiting, '秘密の共有を作り直しますか？');
  } finally {
    close();
  }
});

test('app prompts・app recents・app diagnostics: 見せ、上書きの頼みに直す（ファイルの文を送る）', async () => {
  const asks = [];
  const view = { model: 'claude-opus-5-5', models: ['claude-opus-5-5'], project: { open: true, trusted: false, overrides: 0 }, prompts: [{ id: 'chat', label: '会話', base: 'B', text: 'B\n\n足した文', applied: [{ layer: 'personal', model: null, mode: 'append' }], overrides: [] }] };
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      asks.push(req);
      if (req.op === 'prompts') return { ok: true, op: 'prompts', view };
      if (req.op === 'recents') return { ok: true, op: 'recents', items: [{ ok: true, path: '/x/shop', shown: '~/shop', name: 'shop', baseUrl: 'https://shop.example.test' }] };
      if (req.op === 'diagnostics') return { ok: true, op: 'diagnostics', bundle: { app: { version: '0.3.0' } } };
      return { ok: true, op: 'status', app: 'gnosis-echo-test', projectRoot: null, projectName: null, browserOpen: true, url: null, title: null };
    },
  });
  fs.writeFileSync(path.join(home, 'extra.md'), '足した文\n');
  try {
    const l = await cli('app', 'prompts');
    assert.equal(l.code, 0, l.stderr);
    assert.match(l.stdout, /モデル: claude-opus-5-5\n {2}chat {2}会話 {2}\+ personal:append/);
    assert.equal((await cli('app', 'prompts', 'show', 'chat')).stdout, 'B\n\n足した文\n');
    assert.equal((await cli('app', 'prompts', 'set', 'chat', '--file', 'extra.md', '--only-model', 'claude-opus-5-5')).code, 0);
    assert.equal((await cli('app', 'prompts', 'delete', 'chat', '--layer', 'project')).code, 0);
    assert.equal((await cli('app', 'prompts', 'set', 'chat')).code, 2);
    assert.equal((await cli('app', 'prompts', 'delete', 'chat', '--layer', 'team')).code, 2);
    assert.match((await cli('app', 'recents')).stdout, /shop {2}https:\/\/shop\.example\.test {2}~\/shop/);
    assert.equal(JSON.parse((await cli('app', 'diagnostics')).stdout).app.version, '0.3.0');
    const sent = asks.filter((x) => x.op === 'prompts').map(({ token: _t, caller: _c, ...x }) => x);
    assert.deepEqual(sent, [
      { op: 'prompts', action: 'view' },
      { op: 'prompts', action: 'view' },
      { op: 'prompts', action: 'save', override: { layer: 'personal', id: 'chat', model: 'claude-opus-5-5', mode: 'append', text: '足した文\n' } },
      { op: 'prompts', action: 'delete', override: { layer: 'project', id: 'chat', model: null } },
    ]);
  } finally {
    close();
  }
});

test('app config: テスト先の設定を見せ、渡した項目だけの変更・Electron にするの頼みに直す', async () => {
  const asks = [];
  const config = { name: 'shop', baseUrl: 'https://shop.example.test', stepTimeoutMs: 10000 };
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      asks.push(req);
      if (req.op === 'config') return { ok: true, op: 'config', config: { ...config, ...(req.patch ?? {}) }, originConfirmed: false };
      return { ok: true, op: 'status', app: 'gnosis-echo-test', projectRoot: null, projectName: null, browserOpen: true, url: null, title: null };
    },
  });
  fs.writeFileSync(path.join(home, 'patch.json'), '{"stepTimeoutMs":15000}');
  try {
    const shown = await cli('app', 'config');
    assert.equal(shown.code, 0, shown.stderr);
    assert.deepEqual(JSON.parse(shown.stdout), { config, originConfirmed: false });
    const set = await cli('app', 'config', 'set', '--value', '{"name":"shop2"}');
    assert.match(set.stdout, /保存しました/);
    assert.match(set.stderr, /まだ確かめていません/);
    assert.equal((await cli('app', 'config', 'set', '--file', 'patch.json')).code, 0);
    assert.equal((await cli('app', 'config', 'electron')).code, 0);
    assert.equal((await cli('app', 'config', 'set')).code, 2);
    assert.equal((await cli('app', 'config', 'set', '--value', '[1]')).code, 2);
    assert.equal((await cli('app', 'config', 'set', '--value', '{oops')).code, 2);
    assert.equal((await cli('app', 'config', 'wipe')).code, 2);
    const sent = asks.filter((x) => x.op === 'config').map(({ token: _t, caller: _c, ...x }) => x);
    assert.deepEqual(sent, [
      { op: 'config', action: 'show' },
      { op: 'config', action: 'set', patch: { name: 'shop2' } },
      { op: 'config', action: 'set', patch: { stepTimeoutMs: 15000 } },
      { op: 'config', action: 'electron' },
    ]);
  } finally {
    close();
  }
});

test('inbox check: アプリが分かった使えない理由（契約なし）をそのまま返す', async () => {
  const proj = fs.mkdtempSync(path.join(home, 'proj-'));
  new core.Project(proj).writeConfig({ name: 'mail', baseUrl: 'http://localhost:3000', accounts: [] });
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      if (req.op === 'mail-access') return req.workspace === 'paid' ? { ok: true, op: 'mail-access', config: { clientId: 'c' } } : { ok: true, op: 'mail-access', reason: 'no_contract' };
      return { ok: true, op: 'status', app: 'gnosis-echo-test', projectRoot: null, projectName: null, browserOpen: true, url: null, title: null };
    },
  });
  try {
    const ok = await cli('--project', proj, 'inbox', 'check', 'paid', 'google', '--json');
    assert.equal(ok.code, 0, ok.stderr);
    assert.deepEqual(JSON.parse(ok.stdout), { ok: true });
    const ng = await cli('--project', proj, 'inbox', 'check', 'free', 'microsoft', '--json');
    assert.equal(ng.code, 1);
    assert.equal(JSON.parse(ng.stdout).reason, 'no_contract');
  } finally {
    close();
  }
});

test('app logins・app targets: 保存したログインと結びつけ・左の一覧を見せ、忘れる・外すの頼みに直す（値は出さない）', async () => {
  const asks = [];
  const logins = [{ origin: 'https://app.example.test', saved: true, auto: true, user: true, totp: true, savedAt: '2026-12-01T00:00:00Z', passkeys: [{ id: 'k1', rpId: 'app.example.test', userName: 'qa' }] }];
  const mailCodes = [{ id: 'm1', origin: 'https://app.example.test', user: 'qa@example.test', inbox: 'mail' }];
  const targets = [{ path: '/x/shop', name: 'shop', current: true }, { path: '/x/blog', name: 'blog', current: false, working: true }];
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      asks.push(req);
      if (req.op === 'logins') return { ok: true, op: 'logins', logins, mailCodes };
      if (req.op === 'targets') return req.dir === 'nope' ? { ok: false, error: 'テスト先が一覧にありません: nope' } : { ok: true, op: 'targets', targets };
      return { ok: true, op: 'status', app: 'gnosis-echo-test', projectRoot: null, projectName: null, browserOpen: true, url: null, title: null };
    },
  });
  try {
    const l = await cli('app', 'logins');
    assert.equal(l.code, 0, l.stderr);
    assert.match(l.stdout, /https:\/\/app\.example\.test {2}パスワード, 認証アプリ, パスキー 1 {2}2026-12-01\n/);
    assert.match(l.stdout, / {2}m1 {2}https:\/\/app\.example\.test \(qa@example\.test\) → mail/);
    assert.equal((await cli('app', 'logins', 'forget', 'https://app.example.test')).code, 0);
    assert.equal((await cli('app', 'logins', 'unlink', 'm1')).code, 0);
    assert.equal((await cli('app', 'logins', 'forget')).code, 2);
    assert.equal((await cli('app', 'logins', 'wipe')).code, 2);
    const t = await cli('app', 'targets');
    assert.match(t.stdout, /★ shop {2}\/x\/shop\n {2}blog {2}\/x\/blog {2}AI が作業中/);
    assert.match((await cli('app', 'targets', 'remove', 'blog')).stdout, /一覧から外しました/);
    assert.notEqual((await cli('app', 'targets', 'remove', 'nope')).code, 0);
    assert.equal((await cli('app', 'targets', 'remove')).code, 2);
    const sent = asks.filter((x) => x.op === 'logins' || x.op === 'targets').map(({ token: _t, caller: _c, ...x }) => x);
    assert.deepEqual(sent, [
      { op: 'logins', action: 'list' },
      { op: 'logins', action: 'forget', origin: 'https://app.example.test' },
      { op: 'logins', action: 'unlink', id: 'm1' },
      { op: 'targets', action: 'list' },
      { op: 'targets', action: 'remove', dir: 'blog' },
      { op: 'targets', action: 'remove', dir: 'nope' },
    ]);
  } finally {
    close();
  }
});

test('名乗り（#1438）: --caller → GNOSIS_ECHO_CALLER → 今いるフォルダの名前の順で頼みに添え、tabs は操作している CLI を「CLI-名前」で出す', async () => {
  const callers = [];
  const tabs = [
    { n: 1, id: 't1', session: '共通', title: 'A', url: 'http://x/a', active: true, group: 'cli:codex', callers: ['codex'] },
    { n: 2, id: 't2', session: '共通', title: 'B', url: 'http://x/b', active: false, group: 'cli:claude', cli: true, callers: ['claude'] },
    { n: 3, id: 't3', session: '共通', title: 'C', url: 'http://x/c', active: false },
  ];
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      callers.push(req.caller ?? null);
      return { ok: true, op: 'tabs', tabs, page: null };
    },
  });
  const run = (args, env = {}) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [bin, ...args], { env: { ...process.env, HOME: home, USERPROFILE: home, GNOSIS_ECHO_CALLER: '', ...env }, cwd: home });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c));
      child.stderr.on('data', (c) => (stderr += c));
      child.on('close', (code) => resolve({ code, stdout, stderr }));
    });
  try {
    const list = await run(['browser', 'tabs', '--caller', 'claude'], { GNOSIS_ECHO_CALLER: 'env-name' });
    assert.equal(list.code, 0, list.stderr);
    const lines = list.stdout.trimEnd().split('\n');
    assert.match(lines[0], / ← CLI-codex$/);
    assert.match(lines[1], / ← CLI-claude（自分）$/);
    assert.doesNotMatch(lines[2], /←/);
    await run(['browser', 'tabs'], { GNOSIS_ECHO_CALLER: 'env-name' });
    await run(['browser', 'tabs']);
    assert.deepEqual(callers, ['claude', 'env-name', path.basename(home)]);
  } finally {
    close();
  }
});
