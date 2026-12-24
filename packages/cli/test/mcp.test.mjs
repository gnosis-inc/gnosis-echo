// gnosis-echo mcp（標準入出力の MCP サーバー）。アプリの代わりは core の serveControl
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Unix ソケットのパスは 104 バイトまでなので、短い所を家にする。MCP サーバーもアプリの代わりも同じ家を見る
const home = fs.mkdtempSync(process.platform === 'win32' ? path.join(os.tmpdir(), 'em-') : '/tmp/em-');
process.env.HOME = home;
process.env.USERPROFILE = home;
const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(here, '../dist/bin.js');
const core = await import(pathToFileURL(path.resolve(here, '../../core/dist/index.js')).href);
const { MCP_TOOLS } = await import(pathToFileURL(path.resolve(here, '../dist/mcp.js')).href);

after(() => fs.rmSync(home, { recursive: true, force: true }));

/** 1 行 1 通で送り、id のある答えを id ごとに返す */
function mcp(messages, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, 'mcp', ...args], { env: { ...process.env, HOME: home, USERPROFILE: home, GNOSIS_ECHO_LANG: 'ja' }, cwd: home, timeout: 20_000 });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (err += c));
    child.on('error', reject);
    child.on('close', () => {
      try {
        const replies = out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
        resolve({ byId: Object.fromEntries(replies.map((r) => [r.id, r])), replies, err });
      } catch (e) {
        reject(new Error(`stdout が JSON-RPC だけではありません: ${out}\n${err}`));
      }
    });
    child.stdin.end(messages.map((m) => JSON.stringify({ jsonrpc: '2.0', ...m })).join('\n') + '\n');
  });
}

const call = (id, name, args = {}) => ({ id, method: 'tools/call', params: { name, arguments: args } });

test('アプリが動いていなくても立ち上がり、道具は「アプリを開いて」と断る', async () => {
  const { byId } = await mcp([
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'ping' },
    call(3, 'browser_read'),
    { id: 4, method: 'resources/list' },
  ]);
  assert.equal(byId[1].result.protocolVersion, '2025-03-26', '頼んだ版が分かればその版で答える');
  assert.deepEqual(byId[1].result.capabilities, { tools: {} });
  assert.deepEqual(byId[2].result, {});
  assert.equal(byId[3].result.isError, true);
  assert.match(byId[3].result.content[0].text, /echo のアプリが動いていません/);
  assert.equal(byId[4].error.code, -32601);
});

test('道具の一覧は CLI と同じ口の名前・引数の形・読むだけかを出し、どの道具も app で選べる', async () => {
  const { byId } = await mcp([{ id: 1, method: 'tools/list' }]);
  const tools = byId[1].result.tools;
  assert.deepEqual(tools.map((x) => x.name), MCP_TOOLS.map((x) => x.name));
  const act = tools.find((x) => x.name === 'browser_act');
  assert.deepEqual(act.inputSchema.required, ['steps']);
  assert.equal(act.annotations.readOnlyHint, false);
  assert.equal(tools.find((x) => x.name === 'browser_read').annotations.readOnlyHint, true);
  for (const x of tools) assert.ok(x.inputSchema.properties.app, `${x.name} に app が無い`);
  for (const x of tools) assert.doesNotMatch(x.description, /[ぁ-ん]/, `${x.name} の説明は AI が読むので英語で`);
});

test('アプリに頼んで答えを返す: 読む・手を流す・画面の写しは画像・失敗は isError・引数の不足は頼まない', async () => {
  const asks = [];
  const server = await core.serveControl({
    app: 'gnosis-echo',
    handle: async (req) => {
      const { token: _t, caller: _c, ...ask } = req;
      asks.push(ask);
      const page = { url: 'https://example.com/', title: 'Example', outline: 'button "Save"' };
      if (ask.op === 'read') return { ok: true, op: 'read', page };
      if (ask.op === 'act') {
        const bad = ask.steps[0].describe === 'Missing';
        return { ok: true, op: 'act', results: [{ n: 1, describe: ask.steps[0].describe, ok: !bad, ...(bad ? { reason: '要素が見つかりません' } : {}) }], stopped: bad, page };
      }
      if (ask.op === 'totp') return { ok: true, op: 'totp', result: { kind: 'choose', keys: [{ id: 'k1', name: 'alice' }, { id: 'k2', name: 'bob' }] }, page: null };
      if (ask.op === 'shot') return { ok: true, op: 'shot', dataUrl: 'data:image/jpeg;base64,QUJD' };
      if (ask.op === 'login') return { ok: true, op: 'login', result: { kind: 'handed', reason: '途中から人の手を待っています' }, page };
      if (ask.op === 'run') return { ok: true, op: 'run', runId: 'r1', projectRoot: '/p', background: false };
      return { ok: false, error: `unexpected ${ask.op}` };
    },
  });
  try {
    const { byId } = await mcp([
      call(1, 'browser_read'),
      call(2, 'browser_act', { steps: [{ action: 'click', describe: 'Save', role: 'button', name: 'Save' }] }),
      call(3, 'browser_shot'),
      call(4, 'browser_login'),
      call(5, 'app_run', { tags: ['smoke'], tests: ['ignored'] }),
      call(6, 'browser_act', { steps: [] }),
      call(7, 'browser_read', { app: '99999' }),
      call(8, 'browser_act', { steps: [{ action: 'click', describe: 'Missing', role: 'button', name: 'Missing' }] }),
      call(9, 'browser_totp'),
    ]);
    assert.equal(byId[1].result.isError, false);
    assert.match(byId[1].result.content.at(-1).text, /# Example\nhttps:\/\/example.com\/\n\nbutton "Save"/);
    assert.match(byId[2].result.content[0].text, /"stopped": false/);
    assert.deepEqual(byId[3].result.content, [{ type: 'image', mimeType: 'image/jpeg', data: 'QUJD' }]);
    assert.equal(byId[2].result.isError, false);
    assert.equal(byId[4].result.isError, true, 'ログインできなかったら失敗（アプリは受け付けたので ok で返してくる）');
    assert.match(byId[4].result.content[0].text, /途中から人の手を待っています/);
    assert.equal(byId[8].result.isError, true, '止まった・失敗した手があれば失敗');
    assert.match(byId[8].result.content[0].text, /要素が見つかりません/);
    assert.match(byId[8].result.content.at(-1).text, /# Example/, '失敗でも、いまの画面は返す');
    assert.equal(byId[9].result.isError, true, '鍵が決まらずコードを入れていなければ失敗');
    assert.match(byId[9].result.content[0].text, /"id": "k2"/, '選ぶための鍵の一覧は残す');
    assert.match(byId[5].result.content[0].text, /"runId": "r1"/);
    assert.equal(byId[6].result.isError, true);
    assert.match(byId[6].result.content[0].text, /steps を渡してください/);
    assert.match(byId[7].result.content[0].text, /--app 99999 に合うアプリが動いていません/);
    assert.deepEqual(asks.map((a) => a.op).sort(), ['act', 'act', 'login', 'read', 'run', 'shot', 'totp'], '合わないアプリ・空の steps はアプリに頼まない');
    assert.deepEqual(asks.find((a) => a.op === 'run'), { op: 'run', mode: 'set', tags: ['smoke'] }, 'タグがあればテストの id は見ない（CLI の app run と同じ）');
  } finally {
    server.close();
  }
});

test('app_ai: モデルを読めなかったら isError（成功に見せない）。読めればそのまま返す', async () => {
  const server = await core.serveControl({
    app: 'gnosis-echo',
    handle: async (req) => {
      if (req.op !== 'ai') return { ok: false, error: `unexpected ${req.op}` };
      if (req.draft?.apiKey === 'bad') return { ok: true, op: 'ai', connections: [], models: [], modelsError: 'invalid x-api-key' };
      return { ok: true, op: 'ai', connections: [], models: ['claude-opus-5-5'] };
    },
  });
  try {
    const { byId } = await mcp([call(1, 'app_ai', { action: 'models', apiKey: 'bad' }), call(2, 'app_ai', { action: 'models', apiKey: 'good' })]);
    assert.equal(byId[1].result.isError, true);
    assert.match(byId[1].result.content[0].text, /invalid x-api-key/);
    assert.equal(byId[2].result.isError, false);
    assert.match(byId[2].result.content[0].text, /claude-opus-5-5/);
  } finally {
    server.close();
  }
});

test('アプリがいくつも動いていれば、起動したフォルダのテスト先を開いているもの → テスト先を開いているもの → 新しいものを選ぶ', async () => {
  const a = fs.realpathSync(fs.mkdtempSync(path.join(home, 'pa-')));
  const b = fs.realpathSync(fs.mkdtempSync(path.join(home, 'pb-')));
  const roots = { older: b, newer: null };
  const served = [];
  const start = async (app) => {
    const s = await core.serveControl({ app, handle: async () => ({ ok: true, op: 'status', app, projectRoot: roots[app], projectName: null, browserOpen: false, url: null, title: null }) });
    served.push(s);
    return s;
  };
  // 案内は pid ごとのファイルなので、先に立てた方は生きている別の pid（親）の名前で置き直す
  const older = await start('older');
  const dir = path.join(home, '.gnosis-echo', 'apps');
  const moved = path.join(dir, `${process.ppid}.json`);
  fs.writeFileSync(moved, JSON.stringify({ ...older.info, pid: process.ppid, startedAt: '2000-01-01T00:00:00.000Z' }));
  await start('newer');
  try {
    const app = async (args) => JSON.parse((await mcp([call(1, 'browser_status')], args)).byId[1].result.content[0].text).app;
    assert.equal(await app([]), 'older', '新しい方がテスト先を開いていなければ、開いている方');
    roots.newer = a;
    assert.equal(await app([]), 'newer', 'どちらも開いていれば新しい方');
    assert.equal(await app(['--project', b]), 'older', '起動したフォルダのテスト先を開いている方が先');
    assert.equal(await app(['--app', 'older']), 'older', '名前で選べば、それ');
  } finally {
    for (const s of served) s.close();
    fs.rmSync(moved, { force: true });
  }
});

test('agent_send は起動したフォルダのテスト先を添え、アプリが違うテスト先なら断ってもらう', async () => {
  const project = fs.realpathSync(fs.mkdtempSync(path.join(home, 'pt-')));
  const sent = [];
  const server = await core.serveControl({
    app: 'gnosis-echo',
    handle: async (req) => {
      const { token: _t, caller: _c, ...ask } = req;
      sent.push(ask);
      return { ok: true, op: 'task', task: { id: 'task-1', state: 'working', title: ask.text, entries: [], message: '' } };
    },
  });
  try {
    await mcp([call(1, 'agent_send', { text: 'ログイン画面を確かめて' })], ['--project', project]);
    await mcp([call(2, 'agent_send', { text: 'もう一度' })]);
    assert.equal(sent[0].projectRoot, project, 'CLI の agent send と同じ projectRoot');
    assert.equal(sent[1].projectRoot, undefined, 'テスト先の外から起動したら添えない');
  } finally {
    server.close();
  }
});
