// agent send の確かめを実行の記録に残す（会話のカード → 証拠の置き場 → CLI への返事）
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type Project, isAgentCheckRun, openProjectWithEvidence } from '@gnosis-echo/core';
import { finishCheck, openCheck, putCheckResult, startCheck } from './agent-check.ts';
import { appendMessage, newChat, toView, type Chat } from './chat-store.ts';
import { taskOf } from './agent-tasks.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-check-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const root = path.join(tmp, 'svc');
fs.mkdirSync(root, { recursive: true });
fs.writeFileSync(path.join(root, 'project.yaml'), 'name: svc\nbaseUrl: https://example.test\n');
const project: Project = openProjectWithEvidence(root, path.join(tmp, 'user')).project;

const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc_DEF-123';
const shot = Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString('base64');
const begun: string[] = [];
const recorded: string[] = [];
const begin = (_ws: Project, input: { runId: string }) => {
  begun.push(input.runId);
  return { record: (c: { status: string }) => void recorded.push(c.status), finish: () => undefined };
};
const chatOf = (): Chat => {
  const chat = newChat({ accountId: 'default', via: 'cli', title: '件数を確かめて' });
  appendMessage(chat, { role: 'user', text: '件数を確かめて', via: 'cli' });
  return chat;
};
const two = [{ title: '件数', expected: '12 と出る' }, { title: '権限', expected: 'ボタンが無い' }];
const end = (chat: Chat, how: Chat['lastEnd'] = 'done') => {
  chat.lastEnd = how;
  return taskOf(toView(chat), false, 'svc');
};

test('確かめ: 項目ごとの結果・URL・写真が記録に残り、全部通ったときだけ通ったと返す', () => {
  const chat = chatOf();
  const card = startCheck(chat, project, two);
  putCheckResult(chat, project, card, 1, { result: 'passed', observed: `12 と出た ${jwt}`, url: 'https://example.test/d', shot });
  putCheckResult(chat, project, card, 2, { result: 'passed', observed: '無かった', noShot: '撮れない' });
  finishCheck(chat, project, card, false, begin);
  const saved = project.readCaseResult(card.runId, card.caseId)!;
  assert.equal(saved.status, 'passed');
  assert.equal(saved.checks![0]!.shot, 'steps/1.jpg');
  assert.ok(fs.existsSync(path.join(project.caseResultDir(card.runId, card.caseId), 'steps/1.jpg')));
  assert.equal(saved.checks![1]!.noShot, '撮れない');
  assert.ok(!JSON.stringify(saved).includes(jwt), 'JWT は記録に残さない');
  const run = project.listRuns().find((r) => r.runId === card.runId)!;
  assert.ok(isAgentCheckRun(run) && run.finishedAt);
  assert.equal(begun.at(-1), card.runId);
  assert.equal(recorded.at(-1), 'passed');
  const task = end(chat);
  assert.equal(task.check!.result, 'passed');
  assert.equal(task.check!.runId, card.runId);
  assert.ok(!JSON.stringify(task).includes('steps/1.jpg'), '写真は返さない');
});

test('確かめ: 結果を書かなかった項目は確かめられなかったになり、通ったことにしない。違ったものがあれば違った', () => {
  const chat = chatOf();
  const card = startCheck(chat, project, two);
  putCheckResult(chat, project, card, 1, { result: 'passed', observed: 'x' });
  finishCheck(chat, project, card, false, begin);
  assert.equal(recorded.at(-1), 'failed');
  assert.deepEqual(end(chat).check!.items.map((i) => i.result), ['passed', 'unverified']);
  assert.equal(end(chat).check!.result, 'unverified');
  card.items[1]!.result = 'failed';
  assert.equal(end(chat).check!.result, 'failed');
});

test('確かめ: 質問をまたいでも同じ記録の続きに書き、前の依頼の結果は次の依頼に返さない', () => {
  const chat = chatOf();
  const card = startCheck(chat, project, [two[0]!]);
  appendMessage(chat, { role: 'ai', card: { kind: 'question', text: 'どの環境ですか', choices: [] } });
  const waiting = end(chat);
  assert.equal(waiting.state, 'input-required');
  assert.equal(waiting.check!.result, null);
  assert.equal(waiting.check!.items[0]!.result, 'pending');
  appendMessage(chat, { role: 'user', text: '検証環境', via: 'cli' });
  assert.equal(openCheck(chat, project.root), card);
  assert.equal(openCheck(chat, '/other'), undefined, '別のテスト先の確かめには書かない');
  assert.equal(startCheck(chat, project, [two[1]!]), card, '増えた項目は同じ記録に足す');
  assert.equal(card.items.length, 2);
  finishCheck(chat, project, card, false, begin);
  card.finishedAt = '2999-01-01T00:00:00.000Z';
  assert.equal(end(chat).check!.runId, card.runId, 'カードが答えより前にあっても、答えの後に閉じたなら今の結果');
  card.finishedAt = '2000-01-01T00:00:00.000Z';
  appendMessage(chat, { role: 'user', text: '別の質問', via: 'cli' });
  appendMessage(chat, { role: 'ai', text: '答え' });
  assert.equal(end(chat).check, null);
});

test('確かめ: 止めたら中止として残し、書けなかったら番号を返さず理由を返す', () => {
  const chat = chatOf();
  const card = startCheck(chat, project, two);
  finishCheck(chat, project, card, true, begin);
  assert.equal(recorded.at(-1), 'cancelled');
  assert.equal(project.listRuns().find((r) => r.runId === card.runId)!.cases[0]!.cancelled, true);

  const broken = Object.create(project, { caseResultDir: { value: () => path.join(root, 'project.yaml', 'x') } }) as Project;
  const bad = chatOf();
  const n = begun.length;
  const c = startCheck(bad, broken, two);
  finishCheck(bad, broken, c, false, begin);
  assert.equal(begun.length, n, '証拠の無い記録は作らない');
  assert.equal(end(bad).check!.runId, null);
  assert.ok(end(bad).check!.error);
  assert.ok(!end(bad).check!.error!.includes(root), '手元の絶対パスは出さない');
});
