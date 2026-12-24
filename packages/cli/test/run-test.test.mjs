// `gnosis-echo run --test` を本当に走らせる。ランナーのテストと同じ、2 人のアカウント（クッキーで見分ける）の
// 小さなチャットのサービスで「B がチャットを作る → A の自分のチャットに無い → フィルターで出る → B が消す」。
// 先に `npm run build` で core と runner の dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 子の CLI は日本語で出す（端末のロケールに左右されない）
process.env.GNOSIS_ECHO_LANG = 'ja';

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(here, '../dist/bin.js');
const repo = path.resolve(here, '../../..');
const core = await import(pathToFileURL(path.join(repo, 'packages/core/dist/index.js')).href);

function chatService() {
  const state = { chats: [{ name: '既存のチャット', owner: 'alice', at: 0 }] };
  const page = (user, all) => {
    const list = state.chats.filter((c) => all || c.owner === user);
    const pending = state.chats.some((c) => c.owner === user && Date.now() - c.at < 1200);
    return `<!doctype html><html><head><meta charset="utf-8">${pending ? '<meta http-equiv="refresh" content="1">' : ''}</head><body>
<h1>${user} のチャット</h1>
<a href="${all ? '/' : '/?all=1'}">${all ? '自分のチャット' : '全てのチャット'}</a>
<form method="post" action="/chat"><input aria-label="メッセージ" name="name"><button>送信</button></form>
${pending ? '<button>停止</button>' : ''}
<ul>${list.map((c) => `<li>${c.name}（${c.owner}）<form method="post" action="/delete" style="display:inline"><input type="hidden" name="name" value="${c.name}"><button aria-label="${c.name} を削除">削除</button></form></li>`).join('')}</ul>
</body></html>`;
  };
  const server = http.createServer((req, res) => {
    const user = /user=(\w+)/.exec(req.headers.cookie ?? '')?.[1];
    if (!user) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body><h1>ログイン</h1><input type="password"></body></html>');
      return;
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const name = new URLSearchParams(body).get('name') ?? '';
        if (req.url === '/chat') state.chats.push({ name, owner: user, at: Date.now() });
        if (req.url === '/delete') state.chats = state.chats.filter((c) => !(c.name === name && c.owner === user));
        res.writeHead(303, { location: '/' });
        res.end();
      });
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(page(user, req.url.includes('all=1')));
  });
  return { server, state };
}

/** アプリが「アカウント」で保存するのと同じ場所に、クッキーだけのログイン状態を置く */
function saveLogin(sessionsDir, projectRoot, accountId, user) {
  const dir = path.join(sessionsDir, core.sessionKeys(projectRoot).key);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${accountId}.json`),
    JSON.stringify({ cookies: [{ name: 'user', value: user, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }),
  );
}

test('run --test: アカウントごとのログイン状態を渡してテストを走らせ、機能ごと・節ごとの結果を返す', async () => {
  const { server, state } = chatService();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cli-run-test-'));
  const p = new core.Project(dir);
  p.writeConfig({
    name: 'chat',
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    // 手の上限は落ちるのを確かめるためのものではない。遅い PC（社内の Windows の CI）では、2 人目のブラウザの最初の goto が
    // 3 秒を超えることがあり、読み込み途中のタブが返事をしないので「ブラウザが応答しなくなった」と読まれて落ちていた
    stepTimeoutMs: 15000,
    headed: false,
    accounts: [
      { id: 'admin', label: '管理者' },
      { id: 'member', label: '一般のメンバー' },
    ],
  });
  const home = p.createNode({ title: 'トップを開く', test: false, steps: [{ action: 'goto', path: '/', describe: 'トップを開く' }] });
  const create = p.createNode({
    from: home.id,
    title: 'チャットを作り、生成完了まで待つ',
    test: false,
    steps: [
      { action: 'fill', role: 'textbox', name: 'メッセージ', value: '{{chat}}', describe: '「{{chat}}」と入れる' },
      { action: 'click', role: 'button', name: '送信', exact: true, describe: '送信する' },
      { action: 'expectHidden', role: 'button', name: '停止', timeoutMs: 10000, describe: '生成が終わる' },
    ],
  });
  p.writeNode({ ...p.readNode(create.id), makes: { chat: 'echo-test-{{token}}-chat' } });
  const filter = p.createNode({ title: '全てのチャットにする', test: false, steps: [{ action: 'click', role: 'link', name: '全てのチャット', describe: '全てのチャットにする' }] });
  core.writeTestGraph(p, {
    id: 'filter',
    title: 'フィルターで他の人のチャットを見られる',
    purpose: 'A が全てのチャットにすると、B が作ったチャットが見える',
    features: ['チャットの作成', 'チャットのフィルター'],
    tags: ['Smoke'],
    nodes: [
      { id: 'b1', use: create.id, as: 'member', cleanup: [{ action: 'click', role: 'button', name: '{{chat}} を削除', describe: '作った {{chat}} を消す' }] },
      { id: 'c1', after: ['b1'], check: { confirms: 'チャットの作成', causedBy: 'b1', steps: [{ action: 'expectVisible', text: '{{chat}}', describe: 'B の一覧に {{chat}} が出る' }] } },
      { id: 'a1', after: ['c1'], use: home.id, as: 'admin' },
      { id: 'c2', after: ['a1'], check: { confirms: 'チャットのフィルター', pairOf: 'c3', steps: [{ action: 'expectHidden', text: '{{chat}}', describe: 'A の自分のチャットに {{chat}} が無い' }] } },
      { id: 'a2', after: ['c2'], use: filter.id },
      { id: 'c3', after: ['a2'], check: { confirms: 'チャットのフィルター', causedBy: 'a2', steps: [{ action: 'expectVisible', text: '{{chat}}', describe: '{{chat}} が出る' }] } },
    ],
  });
  const sessions = path.join(dir, '_sessions');
  saveLogin(sessions, dir, 'admin', 'alice');
  saveLogin(sessions, dir, 'member', 'bob');
  const userData = path.join(dir, '_userdata');
  const env = { ...process.env, GNOSIS_ECHO_SESSIONS_DIR: sessions, GNOSIS_ECHO_USER_DATA: userData, GNOSIS_ECHO_RUNS_QUOTA_MB: '0' };
  core.acceptTerms(userData, 'cli');
  const evidence = core.openProjectWithEvidence(dir, userData).project;
  // 同期で待つと、このプロセスにあるチャットのサービスが応答できない（ブラウザの goto が時間切れになる）ので非同期に
  const cli = (...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [bin, ...args, '--project', dir], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c.toString()));
      child.stderr.on('data', (c) => (stderr += c.toString()));
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });

  try {
    const r = await cli('run', '--test', 'filter', '--json');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const j = JSON.parse(r.stdout);
    assert.equal(j.passed, 1);
    const c = j.cases[0];
    assert.equal(c.caseId, 'filter');
    assert.equal(c.test, true);
    assert.equal(c.account, 'member');
    assert.deepEqual(c.features.map((f) => [f.feature, f.status]), [['チャットの作成', 'confirmed'], ['チャットのフィルター', 'confirmed']]);
    assert.deepEqual(c.units.map((u) => u.status), ['passed', 'passed', 'passed', 'passed', 'passed', 'passed']);
    assert.match(c.values.chat, /^echo-test-[0-9a-f]{4}-chat$/);
    assert.ok(c.steps.some((s) => s.phase === 'finally'), '後始末も走った');
    assert.equal(state.chats.length, 1, '作ったチャットは消えている');
    // 結果フォルダにアカウント id → ログイン状態の場所を置いた（中身は場所だけ）
    const accounts = JSON.parse(fs.readFileSync(path.join(evidence.caseResultDir(j.runId, 'filter'), 'accounts.json'), 'utf8'));
    assert.deepEqual(Object.keys(accounts).sort(), ['admin', 'member']);

    const show = JSON.parse((await cli('show', '--run', j.runId, '--json')).stdout).cases[0];
    assert.equal(show.status, 'passed');
    assert.equal(show.units.length, 6);
    assert.ok(show.videos.member);
    const list = JSON.parse((await cli('list', '--json')).stdout);
    assert.equal(list.tests[0].last.status, 'passed');
    assert.equal(list.tests[0].last.runId, j.runId);

    // 既定（--all）もテストを走らせる。人向けの出力に節の進みと機能ごとの結果が出る
    const all = await cli('run');
    assert.equal(all.status, 0, all.stderr + all.stdout);
    assert.match(all.stdout, /▷ チャットを作り、生成完了まで待つ（一般のメンバー として）/);
    assert.match(all.stdout, /機能: ✓ チャットの作成（確かめた）  ✓ チャットのフィルター（確かめた）/);

    // --tag で選んで走らせる。どのタグで回したかを要約と実行記録（runs.label）に残す
    const tagged = await cli('run', '--tag', 'smoke', '--json');
    assert.equal(tagged.status, 0, tagged.stderr + tagged.stdout);
    const tj = JSON.parse(tagged.stdout);
    assert.deepEqual(tj.tags, ['smoke']);
    assert.equal(tj.passed, 1);
    const store = core.RecordStore.open(userData);
    try {
      const run = store.findRunByRunId(core.projectKeyOf(dir), tj.runId);
      assert.equal(run?.label, '#smoke');
      assert.equal(store.findRunByRunId(core.projectKeyOf(dir), j.runId)?.label, undefined, 'id で選んだ実行には名前を付けない');
    } finally {
      store.close();
    }
  } finally {
    server.close();
  }
});

test('手で書いた YAML の tags が文字列の配列でなくても（tags: smoke・[123]・[smoke, 2024]）テストは読めて run で走る', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><body><h1>トップ</h1></body></html>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cli-run-tags-'));
  const p = new core.Project(dir);
  p.writeConfig({ name: 'tags', baseUrl: `http://127.0.0.1:${server.address().port}`, stepTimeoutMs: 3000, headed: false, accounts: [] });
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  const yaml = (id, tags) => `id: ${id}
title: トップを見る ${id}
purpose: トップが開ける
features: [トップ]
${tags}
nodes:
  - id: a1
    steps:
      - { action: goto, path: /, describe: トップを開く }
  - id: c1
    after: [a1]
    check:
      confirms: トップ
      causedBy: a1
      steps:
        - { action: expectVisible, text: トップ, describe: 見出しが出る }
`;
  // CLI を通さず人が書いたファイル（test add なら書く前に整える）
  fs.writeFileSync(path.join(dir, 'tests', 'one-string.yaml'), yaml('one-string', 'tags: smoke'));
  fs.writeFileSync(path.join(dir, 'tests', 'number.yaml'), yaml('number', 'tags: [123]'));
  fs.writeFileSync(path.join(dir, 'tests', 'mixed.yaml'), yaml('mixed', 'tags: [smoke, 2024]'));
  // String() が投げる値（toString を持つマップ）でも一覧・実行を止めない
  fs.writeFileSync(path.join(dir, 'tests', 'odd.yaml'), yaml('odd', 'tags: [{ toString: 1 }]'));
  const userData = path.join(dir, '_userdata');
  const env = { ...process.env, GNOSIS_ECHO_SESSIONS_DIR: path.join(dir, '_sessions'), GNOSIS_ECHO_USER_DATA: userData, GNOSIS_ECHO_RUNS_QUOTA_MB: '0' };
  core.acceptTerms(userData, 'cli');
  const cli = (...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [bin, ...args, '--project', dir], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c.toString()));
      child.stderr.on('data', (c) => (stderr += c.toString()));
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  try {
    // 読み込み: 壊れたファイル扱いにならず、合わない要素は落として注意に出す
    const list = JSON.parse((await cli('list', '--json')).stdout);
    const tagsOf = (id) => list.tests.find((t) => t.id === id)?.tags;
    assert.deepEqual(tagsOf('one-string'), ['smoke']);
    assert.deepEqual(tagsOf('number'), []);
    assert.deepEqual(tagsOf('mixed'), ['smoke']);
    assert.deepEqual(tagsOf('odd'), []);
    const check = JSON.parse((await cli('test', 'check', 'mixed', '--json')).stdout);
    assert.equal(check.ok, true);
    assert.ok(check.warnings.some((w) => w.includes('タグ「2024」')), JSON.stringify(check.warnings));

    // --all（既定）で 4 本とも走る
    const all = await cli('run', '--json');
    assert.equal(all.status, 0, all.stderr + all.stdout);
    const aj = JSON.parse(all.stdout);
    assert.equal(aj.passed, 4);
    assert.deepEqual(aj.cases.map((c) => c.caseId).sort(), ['mixed', 'number', 'odd', 'one-string']);

    // --tag smoke は、形に合ったタグを持つ 2 本だけ
    const tagged = await cli('run', '--tag', 'smoke', '--json');
    assert.equal(tagged.status, 0, tagged.stderr + tagged.stdout);
    assert.deepEqual(JSON.parse(tagged.stdout).cases.map((c) => c.caseId).sort(), ['mixed', 'one-string']);
  } finally {
    server.close();
  }
});

// #981: プロジェクトに端末を足しても、流す端末を書いていないテストは黙ってその端末でも流れない
test('run: project.yaml に iPhone を足しても、PC 用のテストは PC だけで流れ、書いたテストだけが iPhone でも流れる', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><body><h1>トップ</h1></body></html>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cli-run-devices-'));
  const p = new core.Project(dir);
  p.writeConfig({ name: 'devices', baseUrl: `http://127.0.0.1:${server.address().port}`, stepTimeoutMs: 3000, headed: false, devices: ['pc', 'iPhone 15'], accounts: [] });
  const graph = (id, extra = {}) => ({
    id,
    title: `トップを見る ${id}`,
    purpose: 'トップが開ける',
    features: ['トップ'],
    nodes: [
      { id: 'a1', steps: [{ action: 'goto', path: '/', describe: 'トップを開く' }] },
      { id: 'c1', after: ['a1'], check: { confirms: 'トップ', causedBy: 'a1', steps: [{ action: 'expectVisible', text: 'トップ', describe: '見出しが出る' }] } },
    ],
    ...extra,
  });
  core.writeTestGraph(p, graph('pc-only'));
  core.writeTestGraph(p, graph('both', { devices: ['pc', 'iPhone 15'] }));
  const userData = path.join(dir, '_userdata');
  const env = { ...process.env, GNOSIS_ECHO_SESSIONS_DIR: path.join(dir, '_sessions'), GNOSIS_ECHO_USER_DATA: userData, GNOSIS_ECHO_RUNS_QUOTA_MB: '0' };
  core.acceptTerms(userData, 'cli');
  const cli = (...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [bin, ...args, '--project', dir], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c.toString()));
      child.stderr.on('data', (c) => (stderr += c.toString()));
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  try {
    const all = await cli('run', '--json');
    assert.equal(all.status, 0, all.stderr + all.stdout);
    const aj = JSON.parse(all.stdout);
    assert.deepEqual(aj.cases.map((c) => c.caseId).sort(), ['both', 'both@iPhone 15', 'pc-only']);
    // 主の端末だけで流したテストを数えて返す（CI が黙って減ったことに気づける）
    assert.deepEqual(aj.mainDeviceOnly, ['pc-only']);
    const text = await cli('run', '--test', 'pc-only');
    assert.equal(text.status, 0, text.stderr + text.stdout);
    assert.match(text.stdout, /流す端末（devices）を書いていないテスト 1 本は、主の端末（PC）だけで流します/);
    assert.doesNotMatch(text.stdout, /pc-only@iPhone 15/);
    // --device は今どおり、その端末で流す
    const phone = JSON.parse((await cli('run', '--test', 'pc-only', '--device', 'iPhone 15', '--json')).stdout);
    assert.deepEqual(phone.cases.map((c) => c.caseId), ['pc-only@iPhone 15']);
    assert.equal(phone.mainDeviceOnly, undefined);
  } finally {
    server.close();
  }
});
