import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PROMPTS,
  composePrompt,
  configureSystemPrompts,
  deleteOverride,
  projectPromptsDir,
  promptsView,
  readOverrides,
  systemPrompt,
  writeOverride,
} from './system-prompts.ts';

const base = (id: string) => PROMPTS.find((p) => p.id === id)!.text.ja;

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'echo-prompts-'));
}

test('composePrompt: 上書きが無ければ組み込みの文', () => {
  const r = composePrompt('chat', 'claude-opus-5', []);
  assert.equal(r.text, base('chat'));
  assert.deepEqual(r.applied, []);
});

test('composePrompt: プロジェクト → 個人、全モデル → そのモデル の順に重ね、置き換えは前を捨てる', () => {
  const r = composePrompt('report', 'gpt-5.6', [
    { layer: 'personal', id: 'report', model: 'gpt-5.6', mode: 'append', text: 'P-M' },
    { layer: 'project', id: 'report', model: null, mode: 'append', text: 'J-ALL' },
    { layer: 'personal', id: 'report', model: null, mode: 'replace', text: 'P-ALL' },
    { layer: 'project', id: 'report', model: 'claude-opus-5', mode: 'append', text: '別のモデル' },
    { layer: 'project', id: 'chat', model: null, mode: 'append', text: '別のプロンプト' },
  ]);
  assert.equal(r.text, 'P-ALL\n\nP-M');
  assert.deepEqual(
    r.applied.map((a) => `${a.layer}:${a.model ?? '*'}`),
    ['project:*', 'personal:*', 'personal:gpt-5.6'],
  );
});

test('writeOverride / readOverrides / deleteOverride: 1 上書き = 1 ファイル、属性の無いファイルは追記', () => {
  const dir = tmp();
  writeOverride(dir, { id: 'chat', model: 'gpt-5.6', mode: 'replace', text: '  全部これ  ' });
  writeOverride(dir, { id: 'build', model: null, mode: 'append', text: '足す' });
  fs.writeFileSync(path.join(dir, 'fix.md'), '属性なし\n');
  fs.writeFileSync(path.join(dir, 'unknown.md'), '知らない名前');
  fs.writeFileSync(path.join(dir, 'chat@a b.md'), '使えないモデル名');
  fs.writeFileSync(path.join(dir, 'research.md'), '---\nmode: replace\n---\n\n');
  assert.equal(fs.readFileSync(path.join(dir, 'chat@gpt-5.6.md'), 'utf8'), '---\nmode: replace\n---\n全部これ\n');
  assert.deepEqual(readOverrides(dir, 'personal'), [
    { layer: 'personal', id: 'build', model: null, mode: 'append', text: '足す' },
    { layer: 'personal', id: 'chat', model: 'gpt-5.6', mode: 'replace', text: '全部これ' },
    { layer: 'personal', id: 'fix', model: null, mode: 'append', text: '属性なし' },
  ]);
  deleteOverride(dir, 'chat', 'gpt-5.6');
  assert.equal(fs.existsSync(path.join(dir, 'chat@gpt-5.6.md')), false);
});

test('readOverrides: ハイフンを含む id（task-verdict）の上書きも、書いたとおりに読む（#1208）', () => {
  const dir = tmp();
  writeOverride(dir, { id: 'task-verdict', model: null, mode: 'replace', text: '審判の文' });
  writeOverride(dir, { id: 'task-verdict', model: 'claude-opus-5', mode: 'append', text: '足す' });
  assert.deepEqual(readOverrides(dir, 'personal'), [
    { layer: 'personal', id: 'task-verdict', model: null, mode: 'replace', text: '審判の文' },
    { layer: 'personal', id: 'task-verdict', model: 'claude-opus-5', mode: 'append', text: '足す' },
  ]);
});

test('writeOverride: 知らない id・ファイル名にできないモデル名・空の文は断る', () => {
  const dir = tmp();
  assert.throws(() => writeOverride(dir, { id: 'nope', model: null, mode: 'append', text: 'x' }), /ありません/);
  assert.throws(() => writeOverride(dir, { id: 'chat', model: '../x', mode: 'append', text: 'x' }), /使えない文字/);
  assert.throws(() => writeOverride(dir, { id: 'chat', model: null, mode: 'append', text: '  ' }), /文を入れて/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('systemPrompt: プロジェクトの上書きは「使う」にしたプロジェクトだけ、個人の上書きはいつも当たる', (t) => {
  const personal = tmp();
  const project = tmp();
  let trusted = false;
  configureSystemPrompts({ personalDir: personal, trusted: () => trusted });
  t.after(() => configureSystemPrompts(null));
  writeOverride(projectPromptsDir(project), { id: 'diagnosis', model: null, mode: 'append', text: 'プロジェクト' });
  writeOverride(personal, { id: 'diagnosis', model: 'm1', mode: 'append', text: '個人' });

  assert.equal(systemPrompt('diagnosis', 'm1', project), `${base('diagnosis')}\n\n個人`);
  assert.equal(systemPrompt('diagnosis', 'm2', project), base('diagnosis'));
  const untrusted = promptsView('m1', project);
  assert.equal(untrusted.project.overrides, 1);
  assert.equal(untrusted.prompts.find((p) => p.id === 'diagnosis')!.overrides.length, 2);

  trusted = true;
  assert.equal(systemPrompt('diagnosis', 'm1', project), `${base('diagnosis')}\n\nプロジェクト\n\n個人`);
  assert.equal(systemPrompt('diagnosis', 'm1', null), `${base('diagnosis')}\n\n個人`);
});

test('systemPrompt: main が決めていなければ（CLI・テスト）組み込みの文だけ', () => {
  configureSystemPrompts(null);
  const project = tmp();
  writeOverride(projectPromptsDir(project), { id: 'chat', model: null, mode: 'replace', text: 'x' });
  assert.equal(systemPrompt('chat', 'm', project), base('chat'));
});

test('画面の言語が英語なら組み込みの文も英語で渡し、上書きはそのまま重ねる', (t) => {
  const personal = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-prompts-'));
  fs.writeFileSync(path.join(personal, 'report.md'), '個人\n');
  let lang: 'ja' | 'en' = 'en';
  configureSystemPrompts({ personalDir: personal, trusted: () => false, lang: () => lang });
  t.after(() => configureSystemPrompts(null));
  const en = PROMPTS.find((p) => p.id === 'report')!.text.en;
  assert.equal(systemPrompt('report', 'm', null), `${en}\n\n個人`);
  assert.match(promptsView('m', null).prompts.find((p) => p.id === 'report')!.label, /Bug Report/);
  lang = 'ja';
  assert.equal(systemPrompt('report', 'm', null), `${base('report')}\n\n個人`);
});

test('英語の組み込みの文は、日本語版と同じ道具の名前を指す', () => {
  const tools = (s: string) => new Set([...s.matchAll(/\b[a-z]+_[a-z_]+\b/g)].map((m) => m[0]));
  for (const p of PROMPTS) assert.deepEqual([...tools(p.text.en)].sort(), [...tools(p.text.ja)].sort(), p.id);
});

test('失敗の判定は、前の手が残した画面の状態での失敗を test とし、product には製品側の根拠を求める（日英）', () => {
  const d = PROMPTS.find((p) => p.id === 'diagnosis')!;
  assert.match(d.text.ja, /前の手.*残した画面の状態.*test/);
  assert.match(d.text.ja, /product と言うのは.*製品側の根拠/);
  assert.match(d.text.en, /earlier step[\s\S]*is test/);
  assert.match(d.text.en, /product only when there is evidence on the product side/);
});

test('会話: 見つけた不具合は ask_user で Issue にするか聞き、承諾してから git_issue で作る（日英）', () => {
  const c = PROMPTS.find((p) => p.id === 'chat')!;
  assert.match(c.text.ja, /頼まれていなくても[\s\S]*ask_user で Issue にするか聞く[\s\S]*答える前に作らない/);
  assert.match(c.text.ja, /「しない」と言われたものは聞き直さない/);
  assert.match(c.text.en, /Even when not asked[\s\S]*ask_user whether to make it an issue[\s\S]*Never create it before they answer/);
  assert.match(c.text.en, /do not ask again after "No"/);
});
