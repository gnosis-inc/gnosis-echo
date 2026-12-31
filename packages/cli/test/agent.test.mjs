// agent send / get / cancel（動いているアプリの会話の AI にタスクを頼む）。アプリの代わりは core の serveControl
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Unix ソケットのパスは 104 バイトまでなので、短い所を家にする。CLI もアプリの代わりも同じ家を見る
const home = fs.mkdtempSync(process.platform === 'win32' ? path.join(os.tmpdir(), 'ea-') : '/tmp/ea-');
process.env.HOME = home;
process.env.USERPROFILE = home;
const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(here, '../dist/bin.js');
const core = await import(pathToFileURL(path.resolve(here, '../../core/dist/index.js')).href);

after(() => fs.rmSync(home, { recursive: true, force: true }));

function cli(args, cwd = home) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], {
      env: { ...process.env, HOME: home, USERPROFILE: home, GNOSIS_ECHO_LANG: 'ja' },
      cwd,
      timeout: 20_000,
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (err += c));
    child.on('error', reject);
    child.on('close', (code) => resolve({ out, err, code }));
  });
}

const task = (state, entries, message = '') => ({ id: 'c1', title: 'ログイン画面を確かめて', state, message, entries, project: 'svc', updatedAt: '2026-11-08T00:00:00.000Z' });

/** 決めた順に答える偽のアプリ（尽きたら最後の答えを繰り返す） */
async function fakeApp(replies) {
  const seen = [];
  let i = 0;
  const served = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      seen.push(req);
      if (req.op === 'status') return { ok: false, error: 'status は使わない' };
      return replies[Math.min(i++, replies.length - 1)];
    },
  });
  return { seen, close: served.close };
}

test('agent send: 終わるまで get で待ち、道具の行を stderr に流して返事を出す（completed は終了コード 0）', async () => {
  const tool = { kind: 'tool', text: '画面を読みました', ok: true };
  const app = await fakeApp([
    { ok: true, op: 'task', task: task('working', []) },
    { ok: true, op: 'task', task: task('working', [tool]) },
    { ok: true, op: 'task', task: task('completed', [tool, { kind: 'text', text: '期待どおりでした' }], '期待どおりでした') },
  ]);
  try {
    const r = await cli(['agent', 'send', 'ログイン画面を確かめて']);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(app.seen.map((x) => x.op), ['task-send', 'task-get', 'task-get']);
    assert.equal(app.seen[0].text, 'ログイン画面を確かめて');
    assert.equal(app.seen[0].taskId, undefined);
    assert.equal(app.seen[1].taskId, 'c1');
    assert.match(r.err, /タスク c1 を頼みました/);
    assert.equal(r.err.match(/✓ 画面を読みました/g)?.length, 1, '同じ行は一度だけ流す');
    assert.match(r.out, /\[completed\]/);
    assert.match(r.out, /期待どおりでした/);
  } finally {
    app.close();
  }
});

test('agent send --json: A2A の Task の形で返し、質問で止まったら input-required で終了コード 1', async () => {
  const q = { kind: 'question', text: '本番ですか', choices: ['はい', 'いいえ'] };
  const app = await fakeApp([{ ok: true, op: 'task', task: task('input-required', [q], '本番ですか') }]);
  try {
    const r = await cli(['agent', 'send', '--task', 'c1', '検証環境です', '--json']);
    assert.equal(r.code, 1);
    assert.equal(app.seen[0].taskId, 'c1');
    assert.equal(app.seen[0].text, '検証環境です');
    const a2a = JSON.parse(r.out);
    assert.equal(a2a.kind, 'task');
    assert.equal(a2a.id, 'c1');
    assert.equal(a2a.contextId, 'c1');
    assert.equal(a2a.status.state, 'input-required');
    assert.deepEqual(a2a.status.message.parts, [{ kind: 'text', text: '本番ですか' }]);
    assert.equal(a2a.history[0].role, 'agent');
    assert.deepEqual(a2a.history[0].metadata.echo, q);
    // 文の出力には答え方が出る
    const t = await cli(['agent', 'get', 'c1']);
    assert.equal(t.code, 0, 'get は頼めたら 0');
    assert.match(t.out, /agent send --task c1/);
  } finally {
    app.close();
  }
});

test('agent send --no-wait は待たずに 0、--timeout で待ちきれなければ working のまま 1。cancel は task-cancel を頼む', async () => {
  const app = await fakeApp([{ ok: true, op: 'task', task: task('working', []) }]);
  try {
    const r = await cli(['agent', 'send', '確かめて', '--no-wait']);
    assert.equal(r.code, 0);
    assert.equal(app.seen.length, 1);
    assert.match(r.out, /agent get c1/);
    const w = await cli(['agent', 'send', '確かめて', '--timeout', '1']);
    assert.equal(w.code, 1);
    assert.match(w.out, /\[working\]/);
    await cli(['agent', 'cancel', 'c1']);
    assert.deepEqual(app.seen.at(-1), { op: 'task-cancel', taskId: 'c1', token: app.seen.at(-1).token });
  } finally {
    app.close();
  }
});

test('agent: 書き損じはアプリに頼まずに終了コード 2、断られたら 1', async () => {
  const app = await fakeApp([{ ok: false, error: '別のタスクを考えています' }]);
  try {
    for (const [args, re] of [
      [['agent'], /agent はありません/],
      [['agent', 'run'], /agent run はありません/],
      [['agent', 'send'], /agent send "<依頼>"/],
      [['agent', 'get'], /agent get <タスクの id>/],
      [['agent', 'send', 'x', '--timeout', 'abc'], /--timeout は待つ秒数/],
    ]) {
      const r = await cli(args);
      assert.equal(r.code, 2, args.join(' '));
      assert.match(r.err, re, args.join(' '));
    }
    assert.equal(app.seen.length, 0);
    const r = await cli(['agent', 'send', 'x']);
    assert.equal(r.code, 1);
    assert.match(r.err, /別のタスクを考えています/);
  } finally {
    app.close();
  }
});

test('agent send: 新しい依頼には頼んだ場所の git から開発中の変更を添え、--no-context・--task では添えない。短い依頼には書き方を知らせる', async () => {
  const repo = fs.mkdtempSync(path.join(home, 'repo-'));
  const g = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'ignore', env: { ...process.env, HOME: home, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' } });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
  g('add', '.');
  g('commit', '-q', '-m', 'はじめ');
  g('switch', '-q', '-c', 'feature-filter');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'filter.ts'), 'x');
  g('add', '.');
  g('commit', '-q', '-m', '担当者で絞り込む');
  fs.writeFileSync(path.join(repo, 'src', 'list.ts'), 'y');
  // 追跡しているファイルの書き換え（status の行頭が空白になる「 M」）と 1 文字の名前。
  // 大きさを変えずに書き換え、git が中身を比べる（clean フィルターを通す）ようにする
  fs.writeFileSync(path.join(repo, 'a.txt'), 'b');
  fs.writeFileSync(path.join(repo, 'b'), 'z');
  // リポジトリの属性が外のプログラムを動かす入口（clean フィルター）も使わない
  const filtered = path.join(home, 'filter-ran');
  fs.writeFileSync(path.join(repo, 'filter.sh'), `#!/bin/sh\ntouch '${filtered}'\ncat\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(repo, '.git', 'info', 'attributes'), '*.txt filter=evil\n');
  g('config', 'filter.evil.clean', path.join(repo, 'filter.sh'));
  // リポジトリの設定がプログラムを動かす入口（fsmonitor）は使わない
  const marker = path.join(home, 'fsmonitor-ran');
  fs.writeFileSync(path.join(repo, 'monitor.sh'), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
  g('config', 'core.fsmonitor', path.join(repo, 'monitor.sh'));
  const app = await fakeApp([{ ok: true, op: 'task', task: task('working', []) }]);
  try {
    const long = 'どこで: /items。誰として: admin。手順: 絞り込みで担当者に佐藤を選ぶ。期待: 佐藤の案件だけが出て件数も減る';
    const r = await cli(['agent', 'send', long, '--no-wait'], repo);
    assert.equal(r.code, 0, r.err);
    const sent = app.seen[0].text;
    assert.ok(sent.startsWith(long));
    assert.equal(app.seen[0].title, long, '題は依頼の文だけ（添えた変更を題に出さない）');
    assert.match(sent, /# 開発中の変更/);
    assert.match(sent, /ブランチ: feature-filter（main から 1 コミット）/);
    assert.match(sent, /最新のコミット: 担当者で絞り込む/);
    assert.match(sent, /- src\/filter\.ts/);
    assert.match(sent, /- src\/list\.ts/, '未コミットのファイルも');
    assert.ok(!sent.includes(repo), '手元の絶対パスは出さない');
    assert.doesNotMatch(r.err, /依頼が短いです/);
    if (process.platform !== 'win32') {
      assert.ok(!fs.existsSync(marker), 'core.fsmonitor を動かさない');
      assert.ok(!fs.existsSync(filtered), 'clean フィルターを動かさない');
      // 確かめになっていること: 素の git status なら同じリポジトリでフィルターが動く
      execFileSync('git', ['status', '--porcelain'], { cwd: repo, stdio: 'ignore' });
      assert.ok(fs.existsSync(filtered), '素の git status ではフィルターが動く（この確かめが効いている）');
    }
    assert.match(sent, /\n- a\.txt\n/, '行頭が空白の「 M」でも名前が欠けない');
    assert.match(sent, /\n- b\n/, '1 文字の名前');
    await cli(['agent', 'send', long, '--no-wait', '--no-context'], repo);
    assert.equal(app.seen[1].text, long);
    assert.equal(app.seen[1].title, undefined, '添えないときは題も送らない（text がそのまま題になる）');
    await cli(['agent', 'send', '--task', 'c1', 'はい', '--no-wait'], repo);
    assert.equal(app.seen[2].text, 'はい', '続きには添えない');
    const short = await cli(['agent', 'send', '確かめて', '--no-wait'], repo);
    assert.match(short.err, /依頼が短いです/);
  } finally {
    app.close();
  }
});

test('agent-context: 依頼の書き方（項目・手本・自動で添えるもの）を渡す', () => {
  const ctx = JSON.parse(execFileSync(process.execPath, [bin, 'agent-context'], { env: { ...process.env, HOME: home, USERPROFILE: home, GNOSIS_ECHO_LANG: 'ja' }, encoding: 'utf8' }));
  assert.ok(ctx.agentRequest.write.length >= 6);
  assert.ok(ctx.agentRequest.write.some((x) => x.startsWith('期待する結果')));
  assert.match(ctx.agentRequest.template, /期待する結果:/);
  assert.match(ctx.agentRequest.context, /--no-context/);
});

test('agent send: 開発中の変更を読むとき、サブモジュールの中に入らず、その中の filter を動かさない', async () => {
  if (process.platform === 'win32') return;
  const root = fs.mkdtempSync(path.join(home, 'sub-'));
  const env = { ...process.env, HOME: home, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' };
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'ignore', env });
  const sub = path.join(root, 'sub');
  const top = path.join(root, 'top');
  fs.mkdirSync(sub);
  fs.mkdirSync(top);
  g(sub, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(sub, 'a.txt'), 'a');
  g(sub, 'add', '.');
  g(sub, 'commit', '-q', '-m', 's');
  g(top, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(top, 'x'), 'x');
  g(top, 'add', '.');
  g(top, 'commit', '-q', '-m', 't');
  g(top, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', '../sub', 'sub');
  g(top, 'commit', '-q', '-m', 'sub');
  // サブモジュールの中だけに filter を仕込み、大きさを変えずに書き換えて中身を比べさせる
  const ran = path.join(root, 'ran');
  const script = path.join(root, 'f.sh');
  fs.writeFileSync(script, `#!/bin/sh\ntouch '${ran}'\ncat\n`, { mode: 0o755 });
  const subGit = execFileSync('git', ['rev-parse', '--absolute-git-dir'], { cwd: path.join(top, 'sub'), encoding: 'utf8' }).trim();
  fs.mkdirSync(path.join(subGit, 'info'), { recursive: true });
  fs.writeFileSync(path.join(subGit, 'info', 'attributes'), '*.txt filter=evil\n');
  g(path.join(top, 'sub'), 'config', 'filter.evil.clean', script);
  fs.writeFileSync(path.join(top, 'sub', 'a.txt'), 'b');
  const app = await fakeApp([{ ok: true, op: 'task', task: task('working', []) }]);
  try {
    const r = await cli(['agent', 'send', 'どこで: /items。手順: 開く。期待する結果: 一覧が出て件数が 3 件と表示される', '--no-wait'], top);
    assert.equal(r.code, 0, r.err);
    assert.match(app.seen[0].text, /# 開発中の変更/);
    assert.ok(!fs.existsSync(ran), 'サブモジュールの filter を動かさない');
    // 確かめになっていること: 素の git status ならサブモジュールの filter が動く
    execFileSync('git', ['status', '--porcelain'], { cwd: top, stdio: 'ignore' });
    assert.ok(fs.existsSync(ran), '素の git status ではサブモジュールの filter が動く');
  } finally {
    app.close();
  }
});

const checkOf = (result, items) => ({ runId: 'R1', projectRoot: '/p', result, items: items.map((r) => ({ title: `項目 ${r}`, expected: 'e', result: r, observed: '見たもの' })) });
for (const [result, code, label] of [['passed', 0, '通った'], ['failed', 1, '違った'], ['unverified', 3, '確かめられなかった']]) {
  test(`agent send: 確かめの結果が ${result} なら終了コード ${code}。項目ごとの結果と記録の見方を出す`, async () => {
    const app = await fakeApp([{ ok: true, op: 'task', task: { ...task('completed', [{ kind: 'text', text: '返事' }], '返事'), check: checkOf(result, ['passed', result]) } }]);
    try {
      const r = await cli(['agent', 'send', '確かめて', '--no-context']);
      assert.equal(r.code, code, r.err);
      assert.match(r.out, new RegExp(`確かめの結果: ${label}`));
      assert.match(r.out, new RegExp(`項目 ${result}: ${label} — 見たもの`));
      assert.match(r.out, /show --run R1 --project "\/p"/);
      const j = await cli(['agent', 'get', 'c1', '--json']);
      assert.equal(j.code, 0, 'get は頼めたら 0');
      assert.equal(JSON.parse(j.out).metadata.echo.check.result, result);
    } finally {
      app.close();
    }
  });
}

test('agent send: 確かめの無い依頼は、記録が無いと言って 0', async () => {
  const app = await fakeApp([{ ok: true, op: 'task', task: { ...task('completed', [{ kind: 'text', text: '返事' }], '返事'), check: null } }]);
  try {
    const r = await cli(['agent', 'send', '教えて', '--no-context']);
    assert.equal(r.code, 0);
    assert.match(r.out, /確かめの記録はありません/);
  } finally {
    app.close();
  }
});

test('show / runs / diagnose: 確かめの記録は番号で見られ、番号なしの「最新」はテストの実行のまま', async () => {
  const root = path.join(home, 'checked');
  const { project } = (fs.mkdirSync(root, { recursive: true }), fs.writeFileSync(path.join(root, 'project.yaml'), 'name: svc\nbaseUrl: https://example.test\n'), core.openProjectWithEvidence(root, path.join(home, 'user')));
  const put = (runId, caseId, extra) => {
    const at = '2026-11-08T00:00:00.000Z';
    fs.mkdirSync(project.caseResultDir(runId, caseId), { recursive: true });
    fs.writeFileSync(path.join(project.caseResultDir(runId, caseId), 'result.json'), JSON.stringify({ caseId, title: caseId, status: 'failed', startedAt: at, finishedAt: at, steps: [], ...extra }));
    project.writeManifest({ runId, startedAt: at, finishedAt: at, baseUrl: 'https://example.test', trigger: 'cli', cases: [{ caseId, status: 'failed' }] });
  };
  put('2026-01', 'login', {});
  put('2026-02', core.agentCheckId('0123456789ab'), {
    checks: [
      { title: '件数', expected: '12', result: 'passed', observed: '12 と出た', shot: 'steps/1.jpg' },
      { title: '権限', expected: '無い', result: 'unverified', observed: 'アカウントが無い', noShot: '画面を見ていません' },
    ],
  });
  const env = ['--project', root];
  const prev = process.env.GNOSIS_ECHO_USER_DATA;
  process.env.GNOSIS_ECHO_USER_DATA = path.join(home, 'user');
  try {
    const latest = await cli(['show', ...env, '--json']);
    assert.equal(JSON.parse(latest.out).runId, '2026-01', latest.err);
    const j = JSON.parse((await cli(['show', '--run', '2026-02', ...env, '--json'])).out).cases[0];
    assert.equal(j.result, 'unverified');
    assert.ok(path.isAbsolute(j.checks[0].shot));
    const text = (await cli(['show', '--run', '2026-02', ...env])).out;
    assert.match(text, /✓ 件数: 通った/);
    assert.match(text, /− 権限: 確かめられなかった/);
    assert.match((await cli(['runs', ...env])).out, /agent send の確かめ: 確かめられなかった（1\/2 件）/);
    const d = await cli(['diagnose', '--run', '2026-02', ...env]);
    assert.notEqual(d.code, 0);
    assert.match(d.err, /テストの失敗ではありません/);
  } finally {
    if (prev === undefined) delete process.env.GNOSIS_ECHO_USER_DATA;
    else process.env.GNOSIS_ECHO_USER_DATA = prev;
  }
});
