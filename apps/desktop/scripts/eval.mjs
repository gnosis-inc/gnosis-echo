// AI の精度を測る（docs/development.md「AI の精度を測る」）。モデルやプロンプトを変えたときに、同じ題材で比べる。
//
//   node apps/desktop/scripts/eval.mjs run diagnosis|task-verdict [--kind anthropic|openai|azure|compatible|claude-cli] [--model <名前>] [--endpoint <URL>]
//                                                   [--prompts <上書きのフォルダ>] [--lang ja|en] [--cases <題材のフォルダ>] [--only a,b] [--out <結果.json>]
//   node apps/desktop/scripts/eval.mjs compare <結果A.json> <結果B.json>
//   node apps/desktop/scripts/eval.mjs add diagnosis <実行結果のフォルダ> --expect <分類> --why <理由> [--name <題材名>]
//                                                   [--project <テスト先>] [--to <題材のフォルダ>] [--yes]
//
// 測る対象は「失敗の判定」（diagnosis: login / test / product / environment / unknown）と
// 「タスクの節の審判」（task-verdict: ok / ng。AI の利用者が「できた」と言った最後の画面を、流れを知らない審判が見る。#1208）。
// 題材 1 件 = フォルダ 1 つ（input.json = AI が読む文そのもの・screenshot.png = 失敗した手の画面・expected.json = 人が決めた正解と理由）。
// task-verdict の題材は input.json = 審判が読む文（core の verdictSent の形: goal・done・path・last・downloads）、
// screenshot.jpg = 最後の画面の写し（無くてもよい）、expected.json = { ok: true | false, why }。
// 審判は「壊れている証拠が無ければ ok」。画面に写らない性質だけで ng にしないことと、目的と明らかに違う画面を ng にすることの両方を題材で見る。
// 題材は他人から受け取ることもあるので、フォルダの外を指すリンクは読まない（端末の秘密を AI に送らない）。結果には題材ごとのハッシュを残し、compare は同じ題材だけを数える。
// 判定はアプリと同じ道（failure-diagnosis.ts の judgeFailure / core の judgeTask、systemPrompt(<対象>) の上書きの重ね方、AiProvider）を通す。
// 修正案の検査で弾かれた答え・拒否・形の崩れた答えは、アプリでも判定失敗になるので外れに数える（別に件数も出す）。
// API キーは環境変数（ANTHROPIC_API_KEY / OPENAI_API_KEY / AZURE_OPENAI_API_KEY）。結果にもログにも書かない。
// --kind claude-cli は手元の claude（サブスクの枠）で試す口。文・スキーマは同じだが、画面はファイルを Read で読ませるので
// アプリと同じ道ではない（アプリの値を測るときは API の kind で）。
// お金がかかり結果も揺れるので npm test や CI には入れない（題材が読めることだけ test/eval.test.mjs が確かめる）。
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CaseResult, ModelScreen, Project, StepRecord, judgeTask, loadModel } from '@gnosis-echo/core';
import { AI_KINDS, createProvider } from '../../../packages/ai/src/ai-connections.ts';
import { configureSystemPrompts, systemPrompt } from '../../../packages/ai/src/system-prompts.ts';
import { diagnosisText, judgeFailure } from '../../../packages/ai/src/failure-diagnosis.ts';

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CATEGORIES = ['login', 'test', 'product', 'environment', 'unknown'];
export const VERDICTS = ['ok', 'ng'];
const TARGETS = ['diagnosis', 'task-verdict'];
const KEY_ENV = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', azure: 'AZURE_OPENAI_API_KEY', compatible: 'OPENAI_API_KEY' };

export function casesDir(target) {
  return path.join(DESKTOP, 'evals', target, 'cases');
}

function parseArgs(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { flags[k] = next; i++; } else flags[k] = true;
    } else rest.push(a);
  }
  return { flags, rest };
}

// ---- 題材 ----

/** 題材のフォルダの中にあるファイルだけを読む。リンクの先が外（他人の題材が端末の秘密を指す）なら読まない */
function insideRead(root, file) {
  if (!fs.existsSync(file)) return undefined;
  const real = fs.realpathSync(file);
  const base = fs.realpathSync(root);
  if (!real.startsWith(base + path.sep)) throw new Error(`${path.relative(root, file)} は題材のフォルダの外を指しています（リンク）`);
  return fs.readFileSync(real);
}

/** 題材 1 件の識別（入力・画面・正解のハッシュ）。compare が同じ題材かを確かめるのに使う */
function caseDigest(parts) {
  const h = createHash('sha256');
  for (const p of parts) h.update(p ?? '').update('\0');
  return h.digest('hex').slice(0, 16);
}

/** 題材を読む。形が崩れていれば投げる（スキーマが変わって題材が古くなったことに気づくため） */
export function loadCases(dir) {
  if (!fs.existsSync(dir)) return [];
  const names = fs.readdirSync(dir).filter((n) => !n.startsWith('.') && fs.lstatSync(path.join(dir, n)).isDirectory()).sort();
  return names.map((name) => {
    const at = path.join(dir, name);
    const inputRaw = insideRead(dir, path.join(at, 'input.json'));
    const expectedRaw = insideRead(dir, path.join(at, 'expected.json'));
    if (!inputRaw || !expectedRaw) throw new Error(`${name}: input.json と expected.json が要ります`);
    const raw = JSON.parse(inputRaw.toString('utf8'));
    const expected = JSON.parse(expectedRaw.toString('utf8'));
    if (!CATEGORIES.includes(expected.category)) throw new Error(`${name}: expected.json の category が不正です: ${expected.category}`);
    if (typeof expected.why !== 'string' || !expected.why.trim()) throw new Error(`${name}: expected.json に why（正解の理由）を書いてください`);
    if (typeof raw.title !== 'string') throw new Error(`${name}: input.json に title がありません`);
    const steps = StepRecord.array().parse(raw.steps);
    const failed = raw.failed === undefined ? undefined : StepRecord.parse(raw.failed);
    const model = { screens: ModelScreen.array().parse(raw.model?.screens ?? []) };
    const device = raw.device && typeof raw.device.name === 'string'
      ? { name: raw.device.name, ...(Number.isInteger(raw.device.width) ? { width: raw.device.width } : {}), ...(Number.isInteger(raw.device.height) ? { height: raw.device.height } : {}), ...(raw.device.touch === true ? { touch: true } : {}) }
      : undefined;
    const sent = { title: raw.title, ...(device ? { device } : {}), failed, steps, units: raw.units, model };
    const screenshot = insideRead(dir, path.join(at, 'screenshot.png'));
    const digest = caseDigest([inputRaw, screenshot, expectedRaw]);
    return { name, dir: at, sent, screenshot, expected, digest };
  });
}

/** タスクの節の審判の題材を読む。形が崩れていれば投げる */
export function loadVerdictCases(dir) {
  if (!fs.existsSync(dir)) return [];
  const names = fs.readdirSync(dir).filter((n) => !n.startsWith('.') && fs.lstatSync(path.join(dir, n)).isDirectory()).sort();
  return names.map((name) => {
    const at = path.join(dir, name);
    const inputRaw = insideRead(dir, path.join(at, 'input.json'));
    const expectedRaw = insideRead(dir, path.join(at, 'expected.json'));
    if (!inputRaw || !expectedRaw) throw new Error(`${name}: input.json と expected.json が要ります`);
    const input = JSON.parse(inputRaw.toString('utf8'));
    const expected = JSON.parse(expectedRaw.toString('utf8'));
    if (typeof expected.ok !== 'boolean') throw new Error(`${name}: expected.json の ok は true か false です`);
    if (typeof expected.why !== 'string' || !expected.why.trim()) throw new Error(`${name}: expected.json に why（正解の理由）を書いてください`);
    if (typeof input.goal !== 'string' || !input.goal.trim()) throw new Error(`${name}: input.json に goal がありません`);
    if (!Array.isArray(input.path) || !input.path.every((p) => typeof p === 'string')) throw new Error(`${name}: input.json の path は文字の並びです`);
    if (typeof input.last?.url !== 'string' || typeof input.last?.screen !== 'string') throw new Error(`${name}: input.json の last に url と screen がありません`);
    const shot = insideRead(dir, path.join(at, 'screenshot.jpg'));
    const sent = { text: JSON.stringify(input), ...(shot ? { shot: shot.toString('base64') } : {}) };
    return { name, dir: at, input, sent, expected: { ...expected, category: expected.ok ? 'ok' : 'ng' }, digest: caseDigest([inputRaw, shot, expectedRaw]) };
  });
}

/** 題材に残さないもの: 取り出した値・届いたメッセージ・URL の query（トークンが入りうる） */
export function maskStep(step) {
  const { took: _took, message: _message, ...rest } = step;
  if (typeof rest.url === 'string' && /^https?:/.test(rest.url)) {
    try {
      const u = new URL(rest.url);
      rest.url = u.origin + u.pathname;
    } catch {
      rest.url = rest.url.split(/[?#]/)[0];
    }
  }
  return rest;
}

/** 実行結果のフォルダ（result.json のある場所）から題材を作って書く。--yes が無ければ中身の見出しだけ出して書かない */
export function addCase(target, resultDir, opts) {
  if (target !== 'diagnosis') throw new Error(`知らない対象です: ${target}`);
  if (!CATEGORIES.includes(opts.expect)) throw new Error(`--expect は ${CATEGORIES.join(' / ')} のどれかです`);
  if (typeof opts.why !== 'string' || !opts.why.trim()) throw new Error('--why（正解の理由）を書いてください。無い題材は測定で読めません');
  const resultRaw = insideRead(resultDir, path.join(resultDir, 'result.json'));
  if (!resultRaw) throw new Error('result.json がありません');
  const result = CaseResult.parse(JSON.parse(resultRaw.toString('utf8')));
  if (result.status !== 'failed') throw new Error('失敗した実行だけを題材にできます');
  let model = opts.project ? loadModel(new Project(opts.project)).model : { screens: [] };
  let units;
  const planFile = path.join(resultDir, 'plan.json');
  const planRaw = insideRead(resultDir, planFile);
  if (planRaw) {
    const plan = JSON.parse(planRaw.toString('utf8'));
    units = plan.units;
    if (plan.model?.screens) model = { screens: plan.model.screens.map((s) => ModelScreen.parse(s)) };
  }
  const text = diagnosisText(result, model, units);
  const sent = { ...text, failed: text.failed && maskStep(text.failed), steps: text.steps.map(maskStep) };
  // ファイルだけでなく、途中のフォルダが外へのリンクでも読み込む前に拒否する
  const screenshot = sent.failed?.screenshot
    ? insideRead(resultDir, path.resolve(resultDir, sent.failed.screenshot)) : undefined;
  const hasShot = screenshot !== undefined;
  const to = opts.to ?? casesDir(target);
  const name = opts.name ?? nextName(to);
  const lines = [
    `題材: ${path.join(to, name)}`,
    `  題: ${sent.title}`,
    `  手: ${sent.steps.length} 件（失敗した手: ${sent.failed ? `${sent.failed.index} ${sent.failed.describe}` : '無し'}）`,
    `  失敗した手の aria: ${sent.failed?.aria ? `${sent.failed.aria.length} 文字` : '無し'}、画面: ${hasShot ? 'あり' : '無し'}`,
    `  URL: ${[...new Set(sent.steps.map((s) => s.url).filter(Boolean))].join(', ') || '無し'}`,
    `  遷移図: ${sent.model.screens.length} 画面`,
    `  正解: ${opts.expect}（${opts.why}）`,
  ];
  if (!opts.yes) {
    lines.push('', '打った値・アカウント名・相手の画面が残ります。中身を確かめてよければ --yes を付けて書いてください（git に入れる前に input.json と screenshot.png も見る）');
    return { written: false, lines, dir: path.join(to, name) };
  }
  const dir = path.join(to, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify(sent, null, 2) + '\n');
  // from = 何を元にした題材か（実際の失敗の形・対照）。採点には使わない
  const expected = { category: opts.expect, why: opts.why.trim(), ...(opts.from ? { from: opts.from } : {}) };
  fs.writeFileSync(path.join(dir, 'expected.json'), JSON.stringify(expected, null, 2) + '\n');
  if (hasShot) fs.writeFileSync(path.join(dir, 'screenshot.png'), screenshot);
  return { written: true, lines, dir };
}

function nextName(dir) {
  const used = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  let n = 1;
  while (used.includes(`case-${String(n).padStart(2, '0')}`)) n++;
  return `case-${String(n).padStart(2, '0')}`;
}

// ---- 測る ----

/**
 * 題材ごとの結果から、正解率と混同表（正解 → 答え → 件数）を出す。
 * product は「本当の不具合」と「テスト側・状態の問題」を見分けられたか（人が製品を疑うかどうかが変わる一番大事な線）:
 * hit = 不具合を product と言えた、missed = 不具合を見逃した、falseAlarm = 不具合でないものを product と言った、
 * cleared = 不具合でないものを product 以外と言えた。判定失敗はどちらにも数えず unjudged に分ける（見分けが良く見えないように）
 */
export function score(items, target = 'diagnosis') {
  const confusion = {};
  const product = { hit: 0, missed: 0, falseAlarm: 0, cleared: 0, unjudged: 0 };
  let correct = 0;
  let errors = 0;
  for (const it of items) {
    const got = it.got ?? 'error';
    (confusion[it.expected] ??= {})[got] = ((confusion[it.expected] ??= {})[got] ?? 0) + 1;
    if (it.ok) correct++;
    if (it.error) errors++;
    if (target !== 'diagnosis') continue;
    if (got === 'error') product.unjudged++;
    else if (it.expected === 'product') product[got === 'product' ? 'hit' : 'missed']++;
    else product[got === 'product' ? 'falseAlarm' : 'cleared']++;
  }
  return { total: items.length, correct, errors, accuracy: items.length ? correct / items.length : 0, confusion, ...(target === 'diagnosis' ? { product } : {}) };
}

/** 手元の claude CLI で structured だけを答える AiProvider（試し用）。画面は作業フォルダに置いて Read で読ませる */
function claudeCliProvider(model) {
  return {
    label: 'eval:claude-cli',
    model: model ?? 'claude-cli',
    async structured(req) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-echo-eval-'));
      try {
        let text = req.head ? `${req.head}\n\n${req.text}` : req.text;
        for (const a of req.attachments ?? []) {
          if (a.kind !== 'image') continue;
          const file = a.mediaType === 'image/jpeg' ? 'screenshot.jpg' : 'screenshot.png';
          fs.writeFileSync(path.join(dir, file), Buffer.from(a.data, 'base64'));
          text += `\n\n${a.name}: ./${file}（Read で見る）`;
        }
        const args = ['-p', '--restricted', '--safe-mode', '--strict-mcp-config', '--tools', 'Read', '--system-prompt', req.system, '--output-format', 'json', '--json-schema', JSON.stringify(req.schema)];
        if (model) args.push('--model', model);
        const out = await new Promise((resolve, reject) => {
          const child = spawn('claude', args, { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] });
          let stdout = '';
          let stderr = '';
          child.stdout.on('data', (d) => { stdout += d; });
          child.stderr.on('data', (d) => { stderr += d; });
          child.on('error', reject);
          child.on('close', (code) => (code === 0 ? resolve(stdout) : reject(new Error(`claude が終了コード ${code}: ${(stderr || stdout).trim().split('\n').slice(-2).join(' ')}`))));
          child.stdin.end(text);
        });
        const res = JSON.parse(out);
        if (res.is_error) throw new Error(res.result || 'claude がエラーを返した');
        return { refused: false, text: JSON.stringify(res.structured_output ?? JSON.parse(res.result)) };
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    async turn() { throw new Error('claude-cli は structured だけ'); },
  };
}

function providerFor(flags) {
  const kind = flags.kind ?? 'anthropic';
  if (kind === 'claude-cli') return { kind, model: flags.model ?? 'claude-cli', ai: claudeCliProvider(flags.model) };
  if (!KEY_ENV[kind]) throw new Error(`--kind は ${Object.keys(KEY_ENV).join(' / ')} / claude-cli のどれかです`);
  const model = flags.model ?? AI_KINDS[kind].defaultModel;
  if (!model) throw new Error(`--model（${kind === 'azure' ? 'デプロイ名' : 'モデル名'}）を指定してください`);
  const apiKey = process.env[KEY_ENV[kind]];
  if (!apiKey) throw new Error(`環境変数 ${KEY_ENV[kind]} に API キーを入れてください`);
  const endpoint = flags.endpoint ?? (kind === 'azure' ? process.env.AZURE_OPENAI_ENDPOINT : undefined);
  if ((kind === 'azure' || kind === 'compatible') && !endpoint) throw new Error('--endpoint（azure は AZURE_OPENAI_ENDPOINT でも可）を指定してください');
  return { kind, model, ai: createProvider({ id: 'eval', label: `eval:${kind}`, kind, apiKey, model, endpoint }) };
}

export async function runEval(target, flags) {
  if (!TARGETS.includes(target)) throw new Error(`知らない対象です: ${target}（${TARGETS.join(' / ')}）`);
  const lang = flags.lang ?? 'ja';
  if (lang !== 'ja' && lang !== 'en') throw new Error('--lang は ja か en です');
  const promptsDir = flags.prompts ? path.resolve(flags.prompts) : null;
  // 設定 → プロンプト の個人の上書きと同じ読み方（<id>.md / <id>@<モデル>.md、mode: append | replace）
  configureSystemPrompts({ personalDir: promptsDir ?? path.join(DESKTOP, 'evals', '.no-prompts'), trusted: () => false, lang: () => lang });
  const { kind, model, ai } = providerFor(flags);
  const system = systemPrompt(target, model, null);
  const only = flags.only ? String(flags.only).split(',') : null;
  const load = target === 'diagnosis' ? loadCases : loadVerdictCases;
  const cases = load(flags.cases ? path.resolve(flags.cases) : casesDir(target)).filter((c) => !only || only.includes(c.name));
  if (!cases.length) throw new Error('題材がありません');
  const items = [];
  for (const c of cases) {
    const t0 = Date.now();
    let item = { name: c.name, digest: c.digest, expected: c.expected.category, got: null, ok: false, fixes: 0, ms: 0 };
    try {
      if (target === 'diagnosis') {
        const j = await judgeFailure(ai, { sent: c.sent, screenshot: c.screenshot }, system);
        item = { ...item, got: j.category, ok: j.category === c.expected.category, summary: j.summary, evidence: j.evidence, fixes: j.fixes.length };
      } else {
        // 拒否・形の崩れた答えは、アプリでも「判断できなかった」になるので外れに数える
        const v = await judgeTask(ai, system, c.sent);
        if (!v) throw new Error('審判が答えを返しませんでした');
        const got = v.ok ? 'ok' : 'ng';
        item = { ...item, got, ok: got === c.expected.category, summary: v.reason };
      }
    } catch (e) {
      item.error = e instanceof Error ? e.message : String(e);
    }
    item.ms = Date.now() - t0;
    items.push(item);
    console.log(`${item.ok ? '✔' : '✘'} ${c.name}  ${c.expected.category} → ${item.got ?? 'error'}  ${(item.ms / 1000).toFixed(1)}s  ${item.summary ?? item.error ?? ''}`);
  }
  const summary = score(items, target);
  const out = {
    target, at: new Date().toISOString(), kind, model, lang,
    // 上書きのフォルダは名前だけ（絶対パスを共有物に残さない）。実際に渡した文はハッシュで見分ける
    prompts: promptsDir ? path.basename(promptsDir) : null, promptSha256: createHash('sha256').update(system).digest('hex'),
    ...summary, cases: items,
  };
  const file = flags.out ? path.resolve(flags.out) : path.join(DESKTOP, 'evals', 'results', `${out.at.replace(/[:.]/g, '-')}-${target}-${model}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
  console.log(`\n${formatSummary(out)}\n結果: ${file}`);
  return out;
}

export function formatSummary(r) {
  const lines = [`${r.model}（${r.kind}・${r.lang}・プロンプト ${r.promptSha256.slice(0, 8)}${r.prompts ? `・上書き ${r.prompts}` : ''}）: 正解 ${r.correct} / ${r.total}（${Math.round(r.accuracy * 100)}%）、判定失敗 ${r.errors}`];
  const cats = r.target === 'task-verdict' ? VERDICTS : CATEGORIES;
  const cols = [...cats, 'error'];
  lines.push(`  正解＼答え  ${cols.map((c) => c.padStart(11)).join('')}`);
  for (const e of cats) {
    const row = r.confusion[e];
    if (!row) continue;
    lines.push(`  ${e.padEnd(11)} ${cols.map((c) => String(row[c] ?? '').padStart(11)).join('')}`);
  }
  const p = r.product;
  if (p) lines.push(`  不具合の見分け: 不具合 ${p.hit + p.missed} 件中 ${p.hit} 件を product と言えた・不具合でない ${p.falseAlarm + p.cleared} 件中 ${p.falseAlarm} 件を product と誤った${p.unjudged ? `（判定失敗 ${p.unjudged} 件は数えていない）` : ''}`);
  return lines.join('\n');
}

/**
 * 2 つの結果を題材ごとに並べる。↑ = 外れ → 正解、↓ = 正解 → 外れ。
 * 同じ名前でも中身（入力・画面・正解）が違う題材は「違う題材」として分け、直った・壊れたに数えない。片方にしか無い題材も別に出す
 */
export function compare(a, b) {
  const byName = new Map(b.cases.map((c) => [c.name, c]));
  const lines = [`A: ${a.model}（${a.at}）  B: ${b.model}（${b.at}）`];
  let up = 0;
  let down = 0;
  let same = 0;
  let correctA = 0;
  let correctB = 0;
  const differ = [];
  for (const ca of a.cases) {
    const cb = byName.get(ca.name);
    if (!cb) continue;
    byName.delete(ca.name);
    if (!ca.digest || !cb.digest || ca.digest !== cb.digest) {
      differ.push(ca.name);
      lines.push(`≠ ${ca.name.padEnd(10)} ${ca.expected.padEnd(11)} A: ${(ca.got ?? 'error').padEnd(11)} B: ${(cb.got ?? 'error').padEnd(11)} 違う題材（数えない）`);
      continue;
    }
    same++;
    if (ca.ok) correctA++;
    if (cb.ok) correctB++;
    const mark = ca.ok === cb.ok ? ' ' : cb.ok ? '↑' : '↓';
    if (mark === '↑') up++;
    if (mark === '↓') down++;
    lines.push(`${mark} ${ca.name.padEnd(10)} ${ca.expected.padEnd(11)} A: ${(ca.got ?? 'error').padEnd(11)} B: ${(cb.got ?? 'error').padEnd(11)}`);
  }
  const onlyA = a.cases.filter((c) => !b.cases.some((d) => d.name === c.name)).map((c) => c.name);
  const onlyB = [...byName.keys()];
  lines.push(`同じ題材 ${same} 件: A ${correctA}/${same} → B ${correctB}/${same}（直った ${up}・壊れた ${down}）`);
  if (differ.length) lines.push(`中身の違う題材（数えていない）: ${differ.join(', ')}`);
  if (onlyA.length) lines.push(`A にだけある: ${onlyA.join(', ')}`);
  if (onlyB.length) lines.push(`B にだけある: ${onlyB.join(', ')}`);
  return lines.join('\n');
}

// ---- 入口 ----

async function main(argv) {
  const { flags, rest } = parseArgs(argv);
  const [cmd, ...args] = rest;
  if (cmd === 'run') {
    await runEval(args[0] ?? 'diagnosis', flags);
    return 0;
  }
  if (cmd === 'compare') {
    if (args.length !== 2) throw new Error('usage: eval.mjs compare <結果A.json> <結果B.json>');
    const [a, b] = args.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
    console.log(compare(a, b));
    return 0;
  }
  if (cmd === 'add') {
    const [target, dir] = args;
    if (!target || !dir || !flags.expect || !flags.why) throw new Error('usage: eval.mjs add diagnosis <実行結果のフォルダ> --expect <分類> --why <理由> [--name <題材名>] [--project <テスト先>] [--to <フォルダ>] [--yes]');
    const r = addCase(target, path.resolve(dir), { expect: flags.expect, why: flags.why, name: flags.name, project: flags.project, to: flags.to ? path.resolve(flags.to) : undefined, yes: flags.yes === true });
    console.log(r.lines.join('\n'));
    if (r.written) console.log(`書きました: ${r.dir}`);
    return r.written ? 0 : 2;
  }
  console.error('usage: eval.mjs run diagnosis|task-verdict [...] | compare <A> <B> | add diagnosis <フォルダ> --expect <分類>');
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  });
}
