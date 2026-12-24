// app run（動いているアプリに頼む実行）: --test / --tag / --op から何を頼むか。アプリの代わりは core の serveControl（ブラウザは使わない）
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Unix ソケットのパスは 104 バイトまでなので、短い所を家にする。CLI もアプリの代わりも同じ家を見る
const home = fs.mkdtempSync(process.platform === 'win32' ? path.join(os.tmpdir(), 'ec-') : '/tmp/ec-');
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.GNOSIS_ECHO_LANG = 'ja';
const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(here, '../dist/bin.js');
const core = await import(pathToFileURL(path.resolve(here, '../../core/dist/index.js')).href);

after(() => fs.rmSync(home, { recursive: true, force: true }));

/** 偽物のアプリも応答できるよう、CLI を非同期で走らせる */
function cli(args, lang = 'ja') {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], {
      env: { ...process.env, HOME: home, USERPROFILE: home, GNOSIS_ECHO_LANG: lang },
      cwd: home,
      timeout: 15_000,
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (err += c));
    child.on('error', reject);
    child.on('close', (code) => resolve({ out, err, code }));
  });
}

test('app run: --tag は整えて頼みに載り、値の無い・形に合わない --tag と --test / --op との併用は何も頼まずに終了コード 2（run --tag と同じ）', async () => {
  const seen = [];
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      seen.push(req);
      return { ok: true, op: 'done' };
    },
  });
  try {
    // 書き損じ: アプリに何も頼まない
    for (const args of [
      ['app', 'run', '--tag'],
      ['app', 'run', '--tag', 'smoke', '--tag'],
      ['app', 'run', '--tag', '--wait'],
      ['app', 'run', '--tag', '--tag', 'smoke'],
    ]) {
      const r = await cli(args);
      assert.equal(r.code, 2, args.join(' '));
      assert.match(r.err, /--tag にはタグ名が必要です/, args.join(' '));
    }
    for (const args of [
      ['app', 'run', '--tag=', '--wait'],
      ['app', 'run', '--tag', '   '],
      ['app', 'run', '--tag=   '],
      ['app', 'run', '--tag', 'smoke!'],
    ]) {
      const r = await cli(args);
      assert.equal(r.code, 2, args.join(' '));
      assert.match(r.err, /は形に合いません/, args.join(' '));
    }
    for (const args of [['app', 'run', '--tag', 'smoke', '--test', 'a'], ['app', 'run', '--tag', 'smoke', '--op', 'h-1']]) {
      const r = await cli(args);
      assert.equal(r.code, 2, args.join(' '));
      assert.match(r.err, /--tag は --test \/ --op と一緒には使えません/, args.join(' '));
    }
    const en = await cli(['app', 'run', '--tag'], 'en');
    assert.equal(en.code, 2);
    assert.match(en.err, /--tag requires a tag name/);
    assert.deepEqual(seen, []);

    // 正しい頼み: タグは繰り返しで全部載る（小文字にそろえ重複を落とす。照合はアプリ側で core の tagsOf / hasAllTags）
    let r = await cli(['app', 'run', '--tag', 'Smoke', '--tag=nightly', '--tag', 'smoke']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /アプリで実行を始めました/);
    r = await cli(['app', 'run', '--test', 'a', '--test', 'b']);
    assert.equal(r.code, 0, r.err);
    r = await cli(['app', 'run', '--op', 'h-1']);
    assert.equal(r.code, 0, r.err);
    r = await cli(['app', 'run']);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(
      seen.map(({ token: _t, ...rest }) => rest),
      [
        { op: 'run', mode: 'set', tags: ['smoke', 'nightly'] },
        { op: 'run', mode: 'set', ids: ['a', 'b'] },
        { op: 'run', mode: 'one', ids: ['h-1'] },
        { op: 'run', mode: 'all' },
      ],
    );
  } finally {
    close();
  }
});

test('app run: アプリが 0 件に断ったら、その文を出して終了コード 1', async () => {
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async () => ({ ok: false, error: 'タグ「none」に合うテストがありません' }),
  });
  try {
    const r = await cli(['app', 'run', '--tag', 'none']);
    assert.equal(r.code, 1);
    assert.match(r.err, /タグ「none」に合うテストがありません/);
  } finally {
    close();
  }
});

test('app run --project: 開いているのと別のテスト先を頼みに載せ、--wait は始めた回の結果をそのテスト先から出し、飛ばしたテストがあれば終了コード 1（#1196）', async () => {
  const dir = fs.mkdtempSync(path.join(home, 'other-'));
  fs.writeFileSync(path.join(dir, 'project.yaml'), 'name: other\nbaseUrl: http://127.0.0.1:1/\n');
  const root = fs.realpathSync(dir);
  // アプリが書く実行の記録（証拠の置き場は CLI と同じ userData/evidence/<鍵>/）
  const { project } = core.openProjectWithEvidence(root, core.appUserDataDir());
  project.writeManifest({ runId: 'r-bg', startedAt: '2026-11-29T01:00:00.000Z', finishedAt: '2026-11-29T01:00:09.000Z', baseUrl: 'http://127.0.0.1:1/', trigger: 'cli', cases: [{ caseId: 'smoke', status: 'passed' }] });
  const seen = [];
  let polls = 0;
  let started = false;
  let skipped = [{ caseId: 'login-needed', reason: '裏の実行なので、「管理者」のログインを頼まずに飛ばしました' }];
  const mine = () => ({ runId: 'r-bg', projectRoot: root, background: true, passed: 1, failed: 0, skipped, cancelled: false });
  // 間に別の回が終わっても、始めた回の要約を引く（新しい順の先頭は別の回）
  const other = { runId: 'r-next', projectRoot: '/somewhere/open', background: false, passed: 1, failed: 0, skipped: [], cancelled: false };
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      seen.push(req);
      if (req.op === 'run') {
        started = true;
        polls = 0;
        return { ok: true, op: 'run', runId: 'r-bg', projectRoot: root, background: true };
      }
      if (req.op === 'app') {
        const running = started && polls++ === 0;
        const done = started && !running;
        return {
          ok: true,
          op: 'app',
          state: {
            projectRoot: '/somewhere/open',
            run: running ? { runId: 'r-bg', waiting: null, projectRoot: root, background: true } : null,
            exploring: null,
            finished: done ? [other, mine()] : [],
          },
        };
      }
      return { ok: true, op: 'done' };
    },
  });
  try {
    const r = await cli(['app', 'run', '--project', dir, '--test', 'smoke', '--test', 'login-needed', '--wait']);
    assert.equal(r.code, 1, r.out + r.err);
    const runAsk = seen.find((x) => x.op === 'run');
    assert.deepEqual((({ token: _t, ...rest }) => rest)(runAsk), { op: 'run', mode: 'set', ids: ['smoke', 'login-needed'], project: root });
    assert.match(r.err, /アプリの画面は切り替えずに、裏で実行しています/);
    assert.match(r.out, /実行ID: r-bg/);
    assert.match(r.out, /✓ smoke/);
    assert.match(r.out, /login-needed {2}飛ばしました: 裏の実行なので/);

    // 全部成功なら終了コード 0（--json は show と同じ形に飛ばしたテストを添える）。project.yaml の無いフォルダは頼む前に断る
    started = false;
    skipped = [];
    const ok = await cli(['app', 'run', '--project', dir, '--test', 'smoke', '--wait', '--json']);
    assert.equal(ok.code, 0, ok.out + ok.err);
    const shown = JSON.parse(ok.out);
    assert.equal(shown.runId, 'r-bg');
    assert.deepEqual(shown.skipped, []);
    const before = seen.length;
    const missing = await cli(['app', 'run', '--project', path.join(home, 'nope')]);
    assert.equal(missing.code, 2);
    assert.match(missing.err, /project\.yaml がありません/);
    assert.equal(seen.length, before, 'アプリに頼まない');
  } finally {
    close();
  }
});

test('app run --project: 別のテスト先の実行に対応していない古いアプリには、頼まずに断る（開いているテスト先を走らせない）', async () => {
  const dir = fs.mkdtempSync(path.join(home, 'old-'));
  fs.writeFileSync(path.join(dir, 'project.yaml'), 'name: other\nbaseUrl: http://127.0.0.1:1/\n');
  const seen = [];
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    // 古いアプリ: 様子に finished が無い
    handle: async (req) => {
      seen.push(req.op);
      return req.op === 'app' ? { ok: true, op: 'app', state: { projectRoot: '/somewhere/open', run: null, exploring: null } } : { ok: true, op: 'done' };
    },
  });
  try {
    const r = await cli(['app', 'run', '--project', dir, '--test', 'smoke']);
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.err, /別のテスト先の実行に対応していません/);
    assert.ok(!seen.includes('run'), 'アプリに実行を頼まない');
  } finally {
    close();
  }
});
