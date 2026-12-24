// 落ちたり通ったりするテスト（フレーキー）を、期限つきで隔離する（設計書「PR・CI の規律」E1）。
//
//   node scripts/flaky.mjs hunt <テストのファイル> [--times 10]   何度も回して、落ちたり通ったりするテストを探す
//   node scripts/flaky.mjs list                                    隔離しているテストと期限
//
// リトライで隠さない。落ちたり通ったりするテストは scripts/flaky.json に期限（until）つきで足すと、
// npm run ci はそのテストを外して回し（止めない）、別に回して結果を知らせる。期限を過ぎると外さなくなり、また止める（直すまで）。
// 足すときは、なぜ落ちるか分かっている範囲と、直す Issue を書く。
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FILE = path.join(ROOT, 'scripts/flaky.json');
export const MAX_DAYS = 30; // 期限は足した日（since）から 30 日まで（長く隔離したままにしない。延ばすなら since も変わるので差分に見える）
export const WARN_DAYS = 7; // 期限の 7 日前から知らせる

/** 隔離の一覧。[{ name, file, since, until, why, issue }] */
export function load(file = FILE) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** 一覧の形を確かめる（足し方の間違いで、黙って全部が外れたりしないように） */
export function validate(list, today, exists = () => true) {
  const errors = [];
  for (const [i, e] of list.entries()) {
    const at = `${i + 1} 件目（${e.name ?? '名前なし'}）`;
    if (!e.name || !e.file || !e.since || !e.until || !e.why || !e.issue) {
      errors.push(`${at}: name・file・since・until・why・issue が要ります`);
      continue;
    }
    if (!realDate(e.since) || !realDate(e.until)) errors.push(`${at}: since・until は実在する日付（YYYY-MM-DD）`);
    else {
      if (e.since > today) errors.push(`${at}: since が先の日付です（${e.since}）`);
      if (e.until < e.since) errors.push(`${at}: until が since より前です`);
      if (days(e.since, e.until) > MAX_DAYS) errors.push(`${at}: 期限は足した日（since）から ${MAX_DAYS} 日以内に（${e.since} → ${e.until}）`);
    }
    if (!/^#\d+$/.test(e.issue)) errors.push(`${at}: issue は直す Issue の番号（#123）`);
    if (/理由を書く/.test(e.why)) errors.push(`${at}: why が下書きのままです`);
    // npm test のワークスペースの中のテストだけ（scripts/ のテストは外す設定なしで回るので隔離できない）
    if (!/^(packages|apps)\/[^/]+\/.+\.test\.(mjs|ts)$/.test(e.file)) errors.push(`${at}: file は packages/ か apps/ の下のテストのファイル`);
    else if (!exists(e.file)) errors.push(`${at}: file がありません（${e.file}）`);
  }
  return errors;
}

/** YYYY-MM-DD で、実在する日付か（9999-99-99 のようなものを通さない） */
function realDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** 期限の近いもの（7 日以内） */
export function nearing(active, today) {
  return active.filter((e) => days(today, e.until) <= WARN_DAYS);
}

function days(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** 期限内（外して回す）と期限切れ（また止める） */
export function split(list, today) {
  return { active: list.filter((e) => e.until >= today), expired: list.filter((e) => e.until < today) };
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** node --test に渡す、名前が完全に一致するテストの正規表現 */
export function namePattern(names) {
  return `/^(${names.map(escape).join('|')})$/`;
}

/** 期限内の隔離を外して回すための NODE_OPTIONS（node --test は NODE_OPTIONS の --test-skip-pattern を読む） */
export function skipOptions(active, base = process.env.NODE_OPTIONS ?? '') {
  if (!active.length) return base;
  return `${base} --test-skip-pattern=${JSON.stringify(namePattern(active.map((e) => e.name)))}`.trim();
}

/** TAP の出力から、一番上のテストの名前ごとの結果 */
export function parseTap(out) {
  const results = new Map();
  for (const line of out.split('\n')) {
    const m = /^(ok|not ok) \d+ - (.+?)(?: # .*)?$/.exec(line);
    if (m) results.set(m[2], m[1] === 'ok');
  }
  return results;
}

/** 何度も回した結果から、落ちたり通ったりしたテスト */
export function mixed(runs) {
  const seen = new Map();
  for (const r of runs) for (const [name, ok] of r) seen.set(name, [...(seen.get(name) ?? []), ok]);
  return [...seen].filter(([, oks]) => oks.includes(true) && oks.includes(false)).map(([name, oks]) => ({ name, failed: oks.filter((o) => !o).length, times: oks.length }));
}

/** テストのファイルを回す場所（ワークスペースのフォルダ） */
export function workspaceOf(file) {
  return file.split('/').slice(0, 2).join('/');
}

function hunt(file, times) {
  const cwd = path.join(ROOT, workspaceOf(file));
  const rel = path.relative(cwd, path.join(ROOT, file));
  if (!existsSync(path.join(ROOT, file))) throw new Error(`ファイルがありません: ${file}`);
  const runs = [];
  for (let i = 0; i < times; i++) {
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', rel], { cwd, encoding: 'utf8', timeout: 10 * 60_000 });
    const results = parseTap(r.stdout ?? '');
    if (!results.size) throw new Error(`テストが 1 件も回りませんでした（ビルドしてあるか、ファイルが正しいか確かめてください）: ${(r.stderr ?? '').trim().split('\n').slice(-3).join(' ')}`);
    runs.push(results);
    process.stderr.write(`  ${i + 1}/${times}\r`);
  }
  const always = [...runs[0]].filter(([name]) => runs.every((r) => r.get(name) === false)).map(([name]) => name);
  if (always.length) console.log(`毎回落ちたテスト（不安定ではなく壊れている。隔離せず直す）: ${always.join('、')}`);
  const found = mixed(runs);
  // 単独で回しただけなので、並列の負荷でだけ落ちるものは再現しないことがある
  if (!found.length) return console.log(`この条件（単独で ${times} 回）では、落ちたり通ったりするテストは再現しませんでした`);
  const since = new Date().toISOString().slice(0, 10);
  const until = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
  console.log('落ちたり通ったりしたテスト（隔離するなら scripts/flaky.json に足し、直す Issue を書く）:');
  for (const f of found) console.log(`  ${f.name}: ${f.times} 回中 ${f.failed} 回落ちた`);
  console.log(JSON.stringify(found.map((f) => ({ name: f.name, file, since, until, why: `${f.times} 回中 ${f.failed} 回落ちた（理由を書く）`, issue: '#' })), null, 2));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, file] = process.argv.slice(2);
  if (cmd === 'hunt' && file) {
    const i = process.argv.indexOf('--times');
    try {
      hunt(file, i > 0 ? Number(process.argv[i + 1]) : 10);
    } catch (e) {
      console.error(e.message);
      process.exit(1);
    }
  } else if (cmd === 'list') {
    const today = new Date().toISOString().slice(0, 10);
    const { active, expired } = split(load(), today);
    const soon = new Set(nearing(active, today));
    for (const e of active) console.log(`隔離中（${e.until} まで${soon.has(e) ? '。もうすぐ期限' : ''}）: ${e.name} — ${e.file} ${e.issue}`);
    for (const e of expired) console.log(`期限切れ（また止める）: ${e.name} — ${e.file}（${e.until}）`);
    if (!active.length && !expired.length) console.log('隔離しているテストはありません');
  } else {
    console.error('使い方: node scripts/flaky.mjs hunt <テストのファイル> [--times 10] | list');
    process.exit(2);
  }
}
