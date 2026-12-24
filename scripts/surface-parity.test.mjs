import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiTools, cliCommands, cliHas, compare, echoTool, load, mcpClis, report, screenArgs, screenAreas, screenFunctions } from './surface-parity.mjs';

const PRELOAD = `import x from 'y';
const api = {
  browserTabs: (): Promise<void> => ipcRenderer.invoke('browser:tabs'),
  // 説明
  browserZoom: (dir: 1 | -1) =>
    ipcRenderer.invoke('browser:zoom', dir),
  onBrowserState: (cb: () => void) => {
    const listener = () => cb();
    return () => ipcRenderer.removeListener('x', listener);
  },
  vpnAdd: (name: string) => ipcRenderer.invoke('vpn:add', name),
};
contextBridge.exposeInMainWorld('echo', api);`;

const HELP = `  browser [status|read|tabs] [--json]
        gnosis-echo browser open https://example.com
  secret <set|allow|rm> [名前]
  list [--json]`;
const BIN = `  if (command === 'browser') {
  switch (command) {
    case 'list':
      cmdList();
  if (command === 'secret') {`;

const input = (rows) => ({
  table: { functions: rows },
  functions: screenFunctions(PRELOAD),
  areas: screenAreas(PRELOAD),
  commands: cliCommands(BIN),
  help: HELP,
  tools: aiTools(`        {\n          name: 'browser_read',\n          description: 'x',`),
});

test('preload の api の一段目の関数だけを取り、知らせの口（onXxx）は数えない', () => {
  assert.deepEqual(screenFunctions(PRELOAD), ['browserTabs', 'browserZoom', 'vpnAdd']);
  assert.deepEqual(screenAreas(PRELOAD), { browserTabs: 'browser', browserZoom: 'browser', vpnAdd: 'vpn' }, '次の行に折り返した呼び出しも読む');
});

test('CLI のコマンドは、一番上のコマンドとヘルプに書いた続きの語で確かめる', () => {
  const commands = cliCommands(BIN);
  assert.ok(cliHas('list', commands, HELP));
  assert.ok(cliHas('browser tabs', commands, HELP));
  assert.ok(cliHas('browser open', commands, HELP));
  assert.ok(cliHas('secret allow', commands, HELP));
  assert.ok(!cliHas('browser totp', commands, HELP), 'ヘルプに無い続きの語は無いとみなす');
  assert.ok(!cliHas('browser tab', commands, HELP), '語の一部（tabs の tab）には当てない');
  assert.ok(!cliHas('vpn add', commands, HELP), '一番上に無いコマンド');
});

test('表とコードが合っていれば落とさず、何も書いていない行を抜けとして数える', () => {
  const r = compare(input({ browserTabs: { cli: 'browser tabs', ai: 'browser_read' }, browserZoom: { screen: '拡大縮小' }, vpnAdd: {} }));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.gaps, ['vpnAdd']);
});

test('表に無い関数・もう無い関数・無いコマンドや道具・形の違いを挙げる', () => {
  const r = compare(input({
    browserTabs: { cli: 'browser shot', ai: 'browser_look' },
    browserZoom: { screen: '拡大縮小', cli: 'list' },
    gone: {},
  }));
  const text = r.problems.join('\n');
  assert.match(text, /vpnAdd が表にありません/);
  assert.match(text, /gone は、もう画面の関数にありません/);
  assert.match(text, /「browser shot」が見つかりません/);
  assert.match(text, /「browser_look」が見つかりません/);
  assert.match(text, /screen（画面だけ）と cli・ai は一緒に書けません/);
  assert.equal(r.problems.length, 5);
  assert.match(compare(input({ browserTabs: { cli: '' }, browserZoom: { why: 'x' }, vpnAdd: [] })).problems.join('\n'), /空でない文字[\s\S]*書けるのは cli・ai・screen だけ[\s\S]*オブジェクトで書いて/);
});

test('報告は区分ごとの件数と、画面の機能（IPC の通り道の頭）でまとめた抜けを出す', () => {
  const md = report(input({ browserTabs: { cli: 'browser tabs' }, browserZoom: { screen: '拡大縮小' }, vpnAdd: {} }));
  assert.match(md, /CLI でだけできる \| 1 \|/);
  assert.match(md, /画面だけのもの.*\| 1 \|/);
  assert.match(md, /\*\*抜け（CLI にも専用の道具にも無い）\*\* \| \*\*1\*\*/);
  assert.match(md, /- \*\*vpn\*\*（1）: `vpnAdd`/);
});

test('MCP の道具の「同じ CLI」で、MCP でもできる機能を数え、ヘルプに無い CLI を書いた道具は落とす', () => {
  const mcp = mcpClis(`simple('browser_read', 'browser tabs', 'x', 'read', true),\n  { name: 'x', cli: 'list', description: 'y' }`);
  assert.deepEqual([...mcp].sort(), ['browser tabs', 'list']);
  const ok = { ...input({ browserTabs: { cli: 'browser tabs' }, browserZoom: { screen: '拡大縮小' }, vpnAdd: {} }), mcp };
  assert.deepEqual(compare(ok).problems, []);
  assert.match(report(ok), /MCP（gnosis-echo mcp）の道具でもできるもの: 1 件（道具 2 個/);
  assert.match(compare({ ...ok, mcp: new Set(['browser shot']) }).problems.join('\n'), /MCP の道具の「同じ CLI」browser shot が見つかりません/);
});

test('会話の AI の道具 echo で通す CLI は AI でもできると数え、扱いを決めていない CLI・無いコマンドは落とす', () => {
  const policy = { allow: { browser: ['tabs'] }, human: ['secret allow'], tool: { 'browser read': 'browser_read' }, outside: ['mcp'] };
  assert.equal(echoTool('browser tabs', policy), 'allow');
  assert.equal(echoTool('secret allow x', policy), 'human');
  assert.equal(echoTool('browser read', policy), 'tool');
  assert.equal(echoTool('browser open', policy), null);
  const rows = { browserTabs: { cli: 'browser tabs' }, browserZoom: { screen: '拡大縮小' }, vpnAdd: { cli: 'list' } };
  const r = { ...input(rows), policy };
  assert.match(report(r), /両方でできる \| 1 \|/);
  const text = compare(r).problems.join('\n');
  assert.match(text, /vpnAdd: 会話の AI に「list」を使わせるか決めてください/);
  assert.match(text, /道具 echo の「mcp」が CLI にありません/);
});

test('会話の AI が使う道が無い機能・画面と違う引数の台帳は落とし、使える件数を報告する', () => {
  const args = screenArgs(PRELOAD);
  assert.deepEqual(args, { browserTabs: '', browserZoom: 'dir: 1 | -1', vpnAdd: 'name: string' });
  const policy = { allow: { browser: ['tabs'] }, human: [], tool: {}, outside: [] };
  const rows = { browserTabs: { cli: 'browser tabs' }, browserZoom: { screen: '拡大縮小' }, vpnAdd: {} };
  const row = (how, a) => ({ how, args: a, ja: 'x', en: 'x' });
  const good = { ...input(rows), policy, args, screen: { functions: { browserZoom: row('do', args.browserZoom), vpnAdd: row('ask', args.vpnAdd) } } };
  assert.deepEqual(compare(good).problems, []);
  assert.match(report(good), /会話の AI が使えるもの: 3 \/ 3 件（専用の道具 0・コマンド 1・画面の機能をそのまま 1・人が確認してから 1）/);
  const bad = compare({ ...good, screen: { functions: { vpnAdd: row('ask', 'x'), gone: row('other', '') } } }).problems.join('\n');
  assert.match(bad, /browserZoom: 会話の AI が使う道がありません/);
  assert.match(bad, /vpnAdd の args が画面の関数と違います/);
  assert.match(bad, /gone は、もう画面の関数にありません/);
});

test('リポジトリの表は今のコードと合っている', () => {
  const r = compare(load());
  assert.deepEqual(r.problems, []);
});
