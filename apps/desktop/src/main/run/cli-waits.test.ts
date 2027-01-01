import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ControlLink } from '@gnosis-echo/core';
import { CliWaits, onTargetSite, watchCliLogin, SETTLED, type TabLoginHow, type TabLoginSave } from './cli-waits.ts';

const fakeLink = () => {
  const sent: Array<Record<string, unknown>> = [];
  let onMsg: (m: Record<string, unknown>) => void = () => undefined;
  let onClose: () => void = () => undefined;
  const conn: ControlLink = { send: (m) => void sent.push(m as Record<string, unknown>), onMessage: (cb) => void (onMsg = cb), onClose: (cb) => void (onClose = cb), close: () => onClose() };
  return { conn, sent, say: (m: Record<string, unknown>) => onMsg(m), drop: () => onClose() };
};
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(ok(), '時間内に終わらない');
};
/** looks を順に返す（最後を繰り返す） */
const watch = (looks: TabLoginSave[], save: (how: TabLoginHow) => TabLoginSave) => {
  const l = fakeLink();
  const hows: TabLoginHow[] = [];
  let ended = 0;
  let n = 0;
  const w = watchCliLogin({
    conn: l.conn,
    everyMs: 1,
    look: async () => looks[Math.min(n++, looks.length - 1)],
    save: async (how) => (hows.push(how), save(how)),
    onEnd: () => void ended++,
  });
  return { ...l, hows, answer: w.answer, ended: () => ended, looked: () => n };
};

test('ログイン画面の前の一瞬では保存せず、続けてログイン済みに見えてから保存する', async () => {
  const w = watch(['saved', 'saved', 'login-screen', 'waiting', 'saved'], () => 'saved');
  await until(() => w.ended() === 1);
  assert.deepEqual(w.hows, ['auto']);
  assert.equal(w.looked(), 4 + SETTLED);
  assert.deepEqual(w.sent, [{ type: 'login:saved' }]);
});

test('端末の Enter でまだログイン画面なら待ち続け、画面の「ログインできた」なら見立てによらず保存する', async () => {
  const w = watch(['login-screen'], (how) => (how === 'sure' ? 'saved' : 'login-screen'));
  w.say({ type: 'login:save' });
  await until(() => w.sent.length === 1);
  assert.deepEqual(w.sent, [{ type: 'login:unconfirmed' }]);
  assert.equal(w.ended(), 0);
  w.answer('done');
  await until(() => w.ended() === 1);
  assert.deepEqual(w.hows, ['asked', 'sure']);
  assert.deepEqual(w.sent.at(-1), { type: 'login:saved' });
});

test('タブが閉じた・人がやめた・CLI が切れた・保存に失敗したら 1 回だけ終わる', async () => {
  const gone = watch(['gone'], () => 'saved');
  await until(() => gone.ended() === 1);
  assert.deepEqual(gone.sent, [{ type: 'login:gone' }]);
  const cancel = watch(['login-screen'], () => 'saved');
  cancel.answer('cancel');
  cancel.answer('cancel');
  assert.deepEqual(cancel.sent, [{ type: 'login:cancelled' }]);
  assert.equal(cancel.ended(), 1);
  const cut = watch(['login-screen'], () => 'saved');
  cut.drop();
  assert.equal(cut.ended(), 1);
  assert.deepEqual(cut.sent, []);
  const broken = watch(['saved'], () => {
    throw new Error('書けない');
  });
  await until(() => broken.ended() === 1);
  assert.deepEqual(broken.sent, [{ type: 'login:failed', error: '書けない' }]);
});

test('待ちの帳簿: 載せる・答える・消すたびに知らせ、終わった待ちへの答えは捨てる', () => {
  const waits = new CliWaits();
  const seen: number[] = [];
  waits.onChange = (v) => void seen.push(v.length);
  const answers: string[] = [];
  const a = waits.open({ kind: 'user', text: '印を押す', tabId: 't1' }, (x) => void answers.push(x));
  waits.answer(a.id, 'done');
  a.end();
  a.end();
  waits.answer(a.id, 'cancel');
  assert.deepEqual(answers, ['done']);
  assert.deepEqual(seen, [1, 0]);
});

test('対象のサイトか: 同じホストとサブドメインだけ', () => {
  assert.ok(onTargetSite('https://app.example.test/home', 'https://example.test/'));
  assert.ok(onTargetSite('http://localhost:4000/x', 'http://localhost:3000/'));
  assert.ok(!onTargetSite('https://accounts.google.com/o', 'https://app.example.test/'));
  assert.ok(!onTargetSite('https://notexample.test/', 'https://example.test/'));
  assert.ok(!onTargetSite('about:blank', 'https://example.test/'));
});
