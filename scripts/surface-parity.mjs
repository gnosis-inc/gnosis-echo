// 画面でできることが CLI・会話の AI の道具でもできるかの表（scripts/surface-parity.json）を、今のコードと突き合わせる。
//
//   node scripts/surface-parity.mjs check     表とコードが食い違っていれば落ちる（npm run ci と CI の最初に回す）
//   node scripts/surface-parity.mjs report    抜け（CLI でも AI でもできないもの）の一覧を Markdown で出す
//
// MCP（gnosis-echo mcp）の道具は、どれも「同じ CLI」を持つ（packages/cli/src/mcp.ts の cli）。表の行の cli がその中にあれば
// MCP でもできると数える（表には書かない）。道具の cli がヘルプに無ければ落とす。
//
// 会話の AI の道具 echo は CLI をそのまま使う（通すコマンドは echo-cli-policy.json）。表の行の cli がそこで通るなら AI でもできると数える
// （表の ai には専用の道具だけを書く）。表に書いた cli が policy のどこにも無ければ落とす（AI に任せるかを決め忘れない）。
//
// 画面の機能 = apps/desktop/src/preload/index.ts の api の関数（onXxx は知らせを受ける口なので数えない）。
// 表の 1 行は { cli?: "<コマンド>", ai?: "<道具の名前>", screen?: "<画面だけの理由>" }。どれも無い {} は抜け。
// 落とすのは「表に無い関数がある・表の関数がもう無い・書いた CLI のコマンドや AI の道具が無い・形が違う」だけで、
// 抜けがあっても落とさない（埋めるかはオーナーが決める）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FILES = {
  table: 'scripts/surface-parity.json',
  preload: 'apps/desktop/src/preload/index.ts',
  help: 'packages/cli/src/help.ts',
  bin: 'packages/cli/src/bin.ts',
  tools: 'apps/desktop/src/main/chat/chat-agent.ts',
  mcp: 'packages/cli/src/mcp.ts',
  policy: 'apps/desktop/src/main/chat/echo-cli-policy.json',
  screen: 'apps/desktop/src/main/chat/echo-screen-policy.json',
};

/** preload の `const api = { … };` の一段目のキーと、その中で最初に呼ぶ IPC の通り道の頭（'browser:tabs' なら browser） */
function apiEntries(src) {
  const start = src.indexOf('\nconst api = {');
  if (start < 0) throw new Error('preload に const api = { が見つかりません');
  const end = src.indexOf('\n};', start);
  const body = src.slice(start, end < 0 ? undefined : end);
  const keys = [...body.matchAll(/^ {2}([A-Za-z0-9_]+)\s*:/gm)];
  return keys.map((m, i) => {
    const text = body.slice(m.index, keys[i + 1]?.index);
    const channel = text.match(/ipcRenderer\.(?:invoke|send|sendSync)\(\s*'([^':]+)/)?.[1];
    return { name: m[1], text, area: channel ?? m[1].match(/^[a-z]+/)?.[0] ?? m[1] };
  }).filter((e) => !/^on[A-Z]/.test(e.name));
}

/** 画面の関数の引数の書き方（空白をならしたもの）。値（lang）は空 */
export function screenArgs(src) {
  return Object.fromEntries(apiEntries(src).map(({ name, text }) => {
    const from = text.indexOf('(');
    let depth = 0;
    let to = from;
    for (; to < text.length; to++) {
      if ('([{'.includes(text[to])) depth++;
      else if (')]}'.includes(text[to]) && --depth === 0) break;
    }
    const isFn = text.slice(to + 1).match(/^\s*(?::[^=]*)?=>|^\s*:[\s\S]*?=>/);
    return [name, isFn ? text.slice(from + 1, to).replace(/\s+/g, ' ').trim().replace(/,$/, '') : ''];
  }));
}

/** 画面の関数（onXxx を除く） */
export function screenFunctions(src) {
  return apiEntries(src).map((e) => e.name);
}

/** 画面の関数 → 画面のどの機能か（IPC の通り道の頭） */
export function screenAreas(src) {
  return Object.fromEntries(apiEntries(src).map((e) => [e.name, e.area]));
}

/** CLI の一番上のコマンド（bin.ts の command === 'x' と case 'x':） */
export function cliCommands(bin) {
  const out = new Set();
  for (const m of bin.matchAll(/command === '([a-z][a-z-]*)'/g)) out.add(m[1]);
  for (const m of bin.matchAll(/^ {4}case '([a-z][a-z-]*)':/gm)) out.add(m[1]);
  return out;
}

/** 会話の AI の道具の名前 */
export function aiTools(src) {
  return new Set([...src.matchAll(/^\s+name: '([a-z][a-z0-9_]*)',/gm)].map((m) => m[1]));
}

/** MCP の道具ごとの「同じ CLI」（cli: '…' と simple('名前', '…', …) の 2 つ目） */
export function mcpClis(src) {
  return new Set([...src.matchAll(/\bcli: '([^']+)'/g), ...src.matchAll(/\bsimple\(\s*'[a-z_]+',\s*'([^']+)'/g)].map((m) => m[1]));
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 「browser tabs」のようなコマンドが CLI にあるか。最初の語は一番上のコマンド、続く語はヘルプに
 * 「前の語 次の語」か「前の語 [a|次の語|…]」「前の語 <a|次の語>」の形で書いてあること（ヘルプに無いものは使う人が見つけられない）
 */
export function cliHas(ref, commands, help) {
  const words = ref.trim().split(/\s+/);
  if (!commands.has(words[0])) return false;
  for (let i = 1; i < words.length; i++) {
    const re = new RegExp(`(?:^|[\\s|])${esc(words[i - 1])} (?:${esc(words[i])}(?![\\w-])|[<\\[][^>\\]\\n]*(?<![\\w-])${esc(words[i])}(?![\\w-])[^>\\]\\n]*[>\\]])`, 'm');
    if (!re.test(help)) return false;
  }
  return true;
}

/** 会話の AI の道具 echo がその CLI をどう扱うか: allow（使える）・human（人がする）・tool（専用の道具がある）・outside（端末から）・null（決めていない） */
export function echoTool(ref, policy) {
  const words = ref.trim().split(/\s+/);
  const keys = words.map((_, i) => words.slice(0, i + 1).join(' '));
  if (keys.some((k) => policy.human.includes(k))) return 'human';
  if (keys.some((k) => Object.hasOwn(policy.tool, k))) return 'tool';
  if (keys.some((k) => policy.outside.includes(k))) return 'outside';
  const subs = Object.hasOwn(policy.allow, words[0]) ? policy.allow[words[0]] : null;
  return subs && (subs.length === 0 || !words[1] || subs.includes(words[1])) ? 'allow' : null;
}

/** policy に書いてあるコマンド全部 */
function policyRefs(policy) {
  const allow = Object.entries(policy.allow).flatMap(([c, subs]) => (subs.length ? subs.map((s) => `${c} ${s}`) : [c]));
  return [...allow, ...policy.human, ...Object.keys(policy.tool), ...policy.outside];
}

/** 表とコードを比べる。problems が空なら合っている */
export function compare({ table, functions, commands, help, tools, mcp = new Set(), policy = null, screen = null, args = {} }) {
  const problems = [];
  const rows = table?.functions;
  if (!rows || typeof rows !== 'object') return { problems: [`${FILES.table} に functions がありません`], gaps: [] };
  const fnSet = new Set(functions);
  for (const fn of functions) {
    if (!(fn in rows)) problems.push(`画面の関数 ${fn} が表にありません。CLI・AI でできるなら { "cli": …, "ai": … }、画面だけのものなら { "screen": "理由" }、まだできないなら {} で足してください`);
  }
  for (const c of mcp) if (!cliHas(c, commands, help)) problems.push(`MCP の道具の「同じ CLI」${c} が見つかりません（${FILES.mcp}）`);
  if (policy) {
    for (const c of policyRefs(policy)) if (!commands.has(c.split(' ')[0])) problems.push(`会話の AI の道具 echo の「${c}」が CLI にありません（${FILES.policy}）`);
  }
  const gaps = [];
  for (const [fn, row] of Object.entries(rows)) {
    if (!fnSet.has(fn)) {
      problems.push(`表の ${fn} は、もう画面の関数にありません。表から消してください`);
      continue;
    }
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      problems.push(`${fn}: 行はオブジェクトで書いてください`);
      continue;
    }
    const extra = Object.keys(row).filter((k) => !['cli', 'ai', 'screen'].includes(k));
    if (extra.length) problems.push(`${fn}: 書けるのは cli・ai・screen だけです（${extra.join(', ')}）`);
    for (const k of ['cli', 'ai', 'screen']) {
      if (k in row && (typeof row[k] !== 'string' || !row[k].trim())) problems.push(`${fn}: ${k} は空でない文字で書いてください`);
    }
    if (row.screen && (row.cli || row.ai)) problems.push(`${fn}: screen（画面だけ）と cli・ai は一緒に書けません`);
    if (typeof row.cli === 'string' && row.cli.trim() && !cliHas(row.cli, commands, help)) problems.push(`${fn}: CLI のコマンド「${row.cli}」が見つかりません（${FILES.help} のヘルプに書いてあるコマンドを書く）`);
    else if (policy && typeof row.cli === 'string' && row.cli.trim() && !echoTool(row.cli, policy)) problems.push(`${fn}: 会話の AI に「${row.cli}」を使わせるか決めてください（${FILES.policy} の allow・human・tool・outside のどれかに書く）`);
    if (typeof row.ai === 'string' && row.ai.trim() && !tools.has(row.ai)) problems.push(`${fn}: AI の道具「${row.ai}」が見つかりません（${FILES.tools} の name）`);
    if (!row.cli && !row.ai && !row.screen) gaps.push(fn);
  }
  if (screen && policy) problems.push(...screenProblems({ rows, functions, policy, screen, args }));
  return { problems, gaps };
}

/** 会話の AI がその画面の機能をどう使えるか: tool（専用の道具）・cli（道具 echo）・do・ask（道具 echo_screen）・null（使えない） */
export function aiWay(fn, row, policy, screen) {
  const how = screen?.functions[fn]?.how;
  if (how === 'do' || how === 'ask') return how;
  if (row?.ai) return 'tool';
  return row?.cli && policy && echoTool(row.cli, policy) === 'allow' ? 'cli' : null;
}

/** 道具 echo_screen の台帳（echo-screen-policy.json）と、画面の関数の食い違い */
function screenProblems({ rows, functions, policy, screen, args }) {
  const out = [];
  const fnSet = new Set(functions);
  for (const fn of functions) {
    if (rows[fn] && !screen.functions[fn] && !aiWay(fn, rows[fn], policy, screen)) out.push(`${fn}: 会話の AI が使う道がありません。${FILES.screen} に do（そのまま）・ask（人が確認してから）・other（呼べない。use に代わり）のどれかで足してください`);
  }
  for (const [fn, r] of Object.entries(screen.functions)) {
    if (!fnSet.has(fn)) out.push(`${FILES.screen} の ${fn} は、もう画面の関数にありません。消してください`);
    else if (r.args !== args[fn]) out.push(`${FILES.screen} の ${fn} の args が画面の関数と違います。「${args[fn]}」にしてください`);
    if (!['do', 'ask', 'other'].includes(r.how) || !r.ja || !r.en) out.push(`${FILES.screen} の ${fn}: how（do・ask・other）と ja・en を書いてください`);
    if (r.how === 'other' && !['do', 'ask'].includes(screen.functions[r.use]?.how)) out.push(`${FILES.screen} の ${fn}: use に、代わりに使える関数を書いてください`);
  }
  return out;
}

export function load(root = ROOT) {
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const preload = read(FILES.preload);
  return {
    table: JSON.parse(read(FILES.table)),
    functions: screenFunctions(preload),
    areas: screenAreas(preload),
    commands: cliCommands(read(FILES.bin)),
    help: read(FILES.help),
    tools: aiTools(read(FILES.tools)),
    mcp: mcpClis(read(FILES.mcp)),
    policy: JSON.parse(read(FILES.policy)),
    screen: JSON.parse(read(FILES.screen)),
    args: screenArgs(preload),
  };
}

export function report(input) {
  const area = (fn) => input.areas?.[fn] ?? fn.match(/^[a-z]+/)?.[0] ?? fn;
  const { problems, gaps } = compare(input);
  const rows = input.table.functions;
  const fns = input.functions;
  const n = (pred) => fns.filter((f) => rows[f] && pred(rows[f])).length;
  const byAi = (r) => Boolean(r.ai || (r.cli && input.policy && echoTool(r.cli, input.policy) === 'allow'));
  const both = n((r) => r.cli && byAi(r));
  const cliOnly = n((r) => r.cli && !byAi(r));
  const aiOnly = n((r) => !r.cli && r.ai);
  const screen = n((r) => r.screen);
  const mcp = input.mcp ?? new Set();
  const viaMcp = n((r) => r.cli && mcp.has(r.cli));
  const out = [];
  out.push(`## 画面の機能と CLI・AI の道具の突き合わせ（${fns.length} 件）`, '');
  out.push('| 区分 | 件数 |', '| --- | ---: |');
  out.push(`| CLI と AI の道具の両方でできる | ${both} |`);
  out.push(`| CLI でだけできる | ${cliOnly} |`);
  out.push(`| AI の道具でだけできる | ${aiOnly} |`);
  out.push(`| 画面だけのもの（枠・メニュー・Finder・本人の同意など） | ${screen} |`);
  out.push(`| **抜け（CLI にも専用の道具にも無い）** | **${gaps.length}** |`, '');
  out.push(`MCP（gnosis-echo mcp）の道具でもできるもの: ${viaMcp} 件（道具 ${mcp.size} 個の「同じ CLI」で数える）`, '');
  if (input.screen) {
    const ways = fns.map((f) => aiWay(f, rows[f], input.policy, input.screen));
    const by = (...w) => ways.filter((x) => w.includes(x)).length;
    out.push(`会話の AI が使えるもの: ${ways.filter(Boolean).length} / ${fns.length} 件（専用の道具 ${by('tool')}・コマンド ${by('cli')}・画面の機能をそのまま ${by('do')}・人が確認してから ${by('ask')}）`, '');
  }
  if (problems.length) out.push(`> 表とコードが ${problems.length} 件食い違っています（node scripts/surface-parity.mjs check）`, '');
  const groups = new Map();
  for (const g of gaps) groups.set(area(g), [...(groups.get(area(g)) ?? []), g]);
  out.push('### 抜け', '');
  for (const [k, list] of [...groups].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) {
    out.push(`- **${k}**（${list.length}）: ${list.map((f) => `\`${f}\``).join(' ')}`);
  }
  return out.join('\n') + '\n';
}

function main(argv) {
  const cmd = argv[0] ?? 'check';
  const input = load();
  if (cmd === 'report') {
    process.stdout.write(report(input));
    return 0;
  }
  if (cmd !== 'check') {
    console.error('使い方: node scripts/surface-parity.mjs check | report');
    return 2;
  }
  const { problems, gaps } = compare(input);
  if (problems.length) {
    console.error(`画面の機能の表（${FILES.table}）がコードと食い違っています:`);
    for (const p of problems) console.error(`  - ${p}`);
    return 1;
  }
  console.log(`画面の機能 ${input.functions.length} 件を表と突き合わせました（抜け ${gaps.length} 件。一覧は node scripts/surface-parity.mjs report）`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
