import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { saveChat, newChat, chatPath } from './chat-store.ts';
import { TraceWriter, traceDir } from '../jobs/agent-trace.ts';
import { saveResume } from '../jobs/job-resume.ts';
import { tightenPrivateTree, writePrivateAtomic } from './private-files.ts';

const posix = process.platform !== 'win32';
const mode = (p: string) => fs.statSync(p).mode & 0o777;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'echo-private-'));

test('会話と仕事の記録は本人だけのフォルダとファイルに書く', { skip: !posix }, () => {
  const root = tmp();
  const dir = path.join(root, 'chats-all');
  const chat = newChat({ accountId: 'a' });
  saveChat(dir, chat);
  assert.equal(mode(dir), 0o700);
  assert.equal(mode(chatPath(dir, chat.id)), 0o600);

  new TraceWriter(root, 'j1').note('x');
  saveResume(root, 'j1', { turn: 1, first: { role: 'user', parts: [] }, history: [], state: {} });
  const trace = traceDir(root, 'j1');
  assert.equal(mode(trace), 0o700);
  assert.equal(mode(path.join(trace, 'trace.jsonl')), 0o600);
  assert.equal(mode(path.join(trace, 'resume.json')), 0o600);
});

test('前に残った .tmp や緩いフォルダに書いても本人だけになる', { skip: !posix }, () => {
  const dir = path.join(tmp(), 'd');
  fs.mkdirSync(dir, { mode: 0o755 });
  fs.chmodSync(dir, 0o755);
  const file = path.join(dir, 'a.json');
  fs.writeFileSync(`${file}.tmp`, 'old', { mode: 0o644 });
  fs.chmodSync(`${file}.tmp`, 0o644);
  writePrivateAtomic(file, 'new');
  assert.equal(mode(dir), 0o700);
  assert.equal(mode(file), 0o600);
  assert.equal(fs.readFileSync(file, 'utf8'), 'new');
});

test('前の版のフォルダを締める。リンクの先は変えない。無いフォルダでは何もしない', { skip: !posix }, () => {
  const root = tmp();
  const outside = path.join(tmp(), 'outside.txt');
  fs.writeFileSync(outside, 'x', { mode: 0o644 });
  fs.chmodSync(outside, 0o644);
  const sub = path.join(root, 'chats', 'k', 'jobs');
  fs.mkdirSync(sub, { recursive: true, mode: 0o755 });
  fs.chmodSync(sub, 0o755);
  const f = path.join(sub, 'j.json');
  fs.writeFileSync(f, '{}');
  fs.chmodSync(f, 0o644);
  fs.symlinkSync(outside, path.join(sub, 'link'));
  tightenPrivateTree(path.join(root, 'chats'));
  assert.equal(mode(sub), 0o700);
  assert.equal(mode(f), 0o600);
  assert.equal(mode(outside), 0o644);
  tightenPrivateTree(path.join(root, 'none'));
});
