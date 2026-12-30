import { test } from 'node:test';
import assert from 'node:assert/strict';
import { humanLoggedOut, LoginTurns, otherHostLoginUrl, typedLoginGoesTo, waitLoggedIn, type LoginProgress } from './browser-login.ts';

test('人がログアウトした: ログインできた後に、人の操作でログイン画面へ戻ったときだけ', () => {
  assert.equal(humanLoggedOut({ loggedInAt: 1000, humanAt: 50_000 }, 52_000), true);
  // まだログインしていない・ログイン前の操作・操作から時間がたった（セッション切れ）
  assert.equal(humanLoggedOut({ loggedInAt: 0, humanAt: 50_000 }, 52_000), false);
  assert.equal(humanLoggedOut({ loggedInAt: 51_000, humanAt: 50_000 }, 52_000), false);
  assert.equal(humanLoggedOut({ loggedInAt: 1000, humanAt: 50_000 }, 80_000), false);
});

test('手で打ったログインの行き先: 同じ人なら選んだアカウント、別の人ならこのブラウザ、分からなければ保存しない', () => {
  const saved = { origin: 'https://app.test', username: 'a@x.test' };
  assert.equal(typedLoginGoesTo({ origin: 'https://app.test', username: 'a@x.test' }, saved), 'account');
  assert.equal(typedLoginGoesTo({ origin: 'https://app.test', username: 'b@x.test' }, saved), 'own');
  assert.equal(typedLoginGoesTo({ origin: 'https://other.test', username: 'a@x.test' }, saved), 'none');
  assert.equal(typedLoginGoesTo({ origin: 'https://app.test', username: '' }, saved), 'unknown');
  // 選んだアカウントのログインを忘れさせた後
  assert.equal(typedLoginGoesTo({ origin: 'https://app.test', username: 'a@x.test' }, {}), 'own');
});

const run = async (steps: Array<Partial<LoginProgress> | null>) => {
  let i = 0;
  let asked = 0;
  const ok = await waitLoggedIn(
    () => {
      const s = steps[Math.min(i++, steps.length - 1)];
      return s && { loggedIn: false, autoLogin: null, loading: false, ...s };
    },
    () => void asked++,
    { timeoutMs: 5000, idleMs: 500, stepMs: 250, sleep: async () => {} },
  );
  return { ok, asked };
};

test('ログインし終えるまで待つ: 入れた・人の手が要る・弾かれた・閉じられた', async () => {
  assert.deepEqual(await run([{ loading: true }, { autoLogin: 'running' }, { autoLogin: 'running' }, { loggedIn: true }]), { ok: true, asked: 0 });
  assert.equal((await run([{ autoLogin: 'running' }, { autoLogin: 'handed' }])).ok, false);
  assert.equal((await run([{ autoLogin: 'running' }, { autoLogin: 'failed' }])).ok, false);
  assert.equal((await run([{ loading: true }, null])).ok, false);
});

test('ログイン画面へ送られないサイトでは、1 度だけログイン画面を開いてみて、だめなら諦める', async () => {
  assert.deepEqual(await run([{}, {}, {}, { autoLogin: 'running' }, { loggedIn: true }]), { ok: true, asked: 1 });
  assert.deepEqual(await run([{}]), { ok: false, asked: 1 });
  assert.equal((await run([{ autoLogin: 'running' }])).ok, false);
});

test('同じアカウントのログインは 1 つずつ。1 度入れなかったら、保存が新しくなるまで試さない', async () => {
  let now = 0;
  const turns = new LoginTurns(() => now);
  const log: string[] = [];
  const open = (name: string, ok: boolean) => async () => {
    log.push(`start ${name}`);
    await new Promise((r) => setTimeout(r, 5));
    log.push(`end ${name}`);
    return ok ? name : null;
  };
  const got = await Promise.all([turns.run('/a', 't1', open('1', true)), turns.run('/a', 't1', open('2', false)), turns.run('/a', 't1', open('3', true)), turns.run('/b', 't1', open('b', true))]);
  assert.deepEqual(got, ['1', null, null, 'b']);
  assert.deepEqual(log.filter((x) => !x.endsWith('b')), ['start 1', 'end 1', 'start 2', 'end 2']);
  // 人がログインし直した（保存が新しい）: また試す
  assert.equal(await turns.run('/a', 't2', open('4', true)), '4');
  // 保存がそのままでも、時間がたてばまた試す（一時的な失敗かもしれない）
  assert.equal(await turns.run('/a', 't2', open('5', false)), null);
  assert.equal(await turns.run('/a', 't2', open('6', true)), null);
  now += 31 * 60_000;
  assert.equal(await turns.run('/a', 't2', open('7', true)), '7');
});

test('テスト先と違うホストでのログイン: 送ったサイトにそのまま居るときだけ、そのサイトで見る', () => {
  const loginUrl = 'https://app.example.test/login';
  assert.equal(otherHostLoginUrl({ loginUrl, pageUrl: 'https://app.example.test/home' }), loginUrl);
  assert.equal(otherHostLoginUrl({ loginUrl, pageUrl: 'https://app.example.test/home', savedOrigin: 'https://app.example.test' }), loginUrl);
  // 別のサイトのログインから戻る途中・別のサイトのログインを保存済み・何も送っていない
  assert.equal(otherHostLoginUrl({ loginUrl: 'https://id.example.test/login', pageUrl: 'https://app.example.test/home' }), null);
  assert.equal(otherHostLoginUrl({ loginUrl, pageUrl: 'https://app.example.test/home', savedOrigin: 'https://other.example.test' }), null);
  assert.equal(otherHostLoginUrl({ pageUrl: 'https://app.example.test/home' }), null);
  assert.equal(otherHostLoginUrl({ loginUrl: 'about:blank', pageUrl: 'about:blank' }), null);
});
