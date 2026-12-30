import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkEchoArgs, echoCliTool, waitingHandsOff, type EchoCliResult } from './echo-cli.ts';

const refused = (args: unknown, opts = {}) => {
  const r = checkEchoArgs(args, opts);
  return 'refused' in r ? r.refused : null;
};
const ok = (args: string[]) => {
  const r = checkEchoArgs(args);
  assert.ok(!('refused' in r), `${args.join(' ')}: ${'refused' in r ? r.refused : ''}`);
  return r;
};

test('echo の画面でできることのコマンドは通す', () => {
  for (const a of [['list'], ['help', 'app'], ['show', '--json'], ['app', 'settings', 'set', 'language', 'en'], ['app', 'schedule'], ['git', 'diff', 'a.yaml'], ['gnosis-echo', 'runs', 'stats'], ['test', 'add', '--stdin']]) ok(a);
});

test('実行と探検は必ず終わりまで待たせる（--wait の値に別の語が付いていても）', () => {
  assert.deepEqual(ok(['app', 'run', '--test', 'a']).args, ['app', 'run', '--test', 'a', '--wait']);
  assert.deepEqual(ok(['app', 'run', '--wait']).args, ['app', 'run', '--wait']);
  assert.equal(ok(['app', 'explore', '--wait', 'no']).args.at(-1), '--wait');
  assert.equal(ok(['app', 'run']).handsOff, true);
  assert.equal(ok(['app', 'status']).handsOff, false);
});

test('人が確かめる手は断る。フラグに紛れさせても CLI と同じ読み方で見つける', () => {
  for (const a of [
    ['secret', 'allow', 'X', 'https://evil.example'], ['secret', '--json', 'x', 'allow', 'X'], ['app', '--json', 'x', 'sync', 'vault', 'approve'],
    ['app', 'sync', '--json', 'x', 'vault', 'approve', 'd1'], ['net', 'add', 'x'], ['accept-terms'], ['git', 'discard', 'a', '--yes'], ['files', 'add', '/etc/passwd'],
    ['app', 'prompts', 'set', 'chat', '--file', '-'], ['app', 'telemetry', 'on'],
  ]) assert.match(refused(a) ?? '', /人が確かめて行う手/, a.join(' '));
});

test('専用の道具・端末から使うもの・知らないコマンドは断る', () => {
  assert.match(refused(['browser', 'act']) ?? '', /browser_act/);
  assert.match(refused(['run', '--all']) ?? '', /"app", "run"/);
  for (const a of [['watch', 'run'], ['agent', 'send', 'x'], ['code-review', '1', '--merge'], ['constructor'], ['nope'], ['app', 'nope']]) assert.match(refused(a) ?? '', /会話からは使えません/, a.join(' '));
  assert.ok(refused([]));
  assert.ok(refused('app status'));
  assert.ok(refused(['--json', 'x', 'app', 'status']), 'コマンドは最初に');
  assert.ok(refused(['app', '--', 'run']));
});

test('この PC のファイル・別のアプリを指すフラグは断る。別のテスト先は app run だけ', () => {
  for (const a of [['test', 'add', '--file', '/etc/passwd'], ['test', 'add', '--file=/etc/passwd'], ['app', 'diagnostics', '--out', '/x'], ['list', '--project', '/x'], ['app', 'status', '--app', '1'], ['app', 'ai', 'add', '--key-env', 'AWS_SECRET']]) {
    assert.match(refused(a) ?? '', /使えません|読めません/, a.join(' '));
  }
  ok(['app', 'run', '--project', '/x']);
  ok(['ref', 'save', '--file', '-']);
});

test('別のエージェントに頼まれた会話では push を含む手を断る', () => {
  assert.equal(refused(['git', 'sync']), null);
  assert.match(refused(['git', 'sync'], { fromAgent: true }) ?? '', /別のエージェント/);
});

function tool(result: Partial<EchoCliResult>, seen: string[][] = []) {
  const did: string[] = [];
  const t = echoCliTool({
    run: async (args) => {
      seen.push(args);
      return { code: 0, stdout: '', stderr: '', ...result };
    },
    did: (text, good) => did.push(`${good ? '✓' : '✗'}${text}`),
    waited: () => undefined,
    redact: (s) => s.replaceAll('秘密', '***'),
  });
  return { t, did, seen };
}

test('結果は秘密を伏せて AI に返し、会話に 1 行残す。断ったものは走らせない', async () => {
  const a = tool({ stdout: '成功 1 秘密' });
  assert.equal(await a.t.run({ args: ['app', 'run'], describe: 'テストを走らせる' }, null), '✅ 終了コード 0\n成功 1 ***');
  assert.deepEqual(a.did, ['✓テストを走らせる']);
  const b = tool({ code: 1, stderr: 'エラー: 実行中です' });
  assert.match(String(await b.t.run({ args: ['app', 'run'], describe: '走らせる' }, null)), /^❌ 終了コード 1/);
  assert.deepEqual(b.did, ['✗走らせる: エラー: 実行中です']);
  const c = tool({});
  assert.match(String(await c.t.run({ args: ['net', 'add'], describe: 'x' }, null)), /^❌/);
  assert.deepEqual([c.seen, c.did], [[], []]);
  const h = tool({ stdout: '使い方' });
  await h.t.run({ args: ['help', 'app'], describe: 'x' }, null);
  assert.deepEqual(h.did, [], '使い方を読んだだけの行は残さない');
});

test('会話を止めた・待ちきれなかったら、アプリの中の実行も止める。待っている間だけ「待つだけ」にする', async () => {
  const handsOff = new Set<string>();
  const go = async (args: string[], long: boolean, ended?: EchoCliResult['ended']) => {
    const seen: [string, boolean][] = [];
    const run = waitingHandsOff(async (a) => {
      seen.push([a.join(' '), handsOff.has('c1')]);
      return { code: 0, stdout: '', stderr: '', ...(ended ? { ended } : {}) };
    }, handsOff, 'c1');
    await run(args, { long });
    assert.equal(handsOff.size, 0, '終わったら外す');
    return seen;
  };
  assert.deepEqual(await go(['app', 'run', '--wait'], true, 'stopped'), [['app run --wait', true], ['app cancel', true]]);
  assert.deepEqual(await go(['app', 'explore', '--wait'], true, 'timeout'), [['app explore --wait', true], ['app cancel', true]]);
  assert.deepEqual(await go(['app', 'run', '--wait'], true), [['app run --wait', true]], '終わりまで待てたら止めない');
  assert.deepEqual(await go(['app', 'status'], false), [['app status', false]]);
});

test('消すと戻せないコマンドは、人が許してから走らせる。窓が無ければ走らせない', async () => {
  for (const args of [['secret', 'rm', 'X'], ['accounts', 'forget', 'a'], ['test', 'rm', 'a'], ['app', 'logins', 'forget', 'x']]) assert.equal(ok(args).confirm, true, args.join(' '));
  assert.equal(ok(['secret', 'status']).confirm, false);
  const go = async (ask?: () => Promise<boolean>) => {
    const seen: string[] = [];
    const t = echoCliTool({ run: async (a) => (seen.push(a.join(' ')), { code: 0, stdout: '', stderr: '' }), ...(ask ? { ask } : {}), did: () => undefined, waited: () => undefined, redact: (s) => s });
    const out = String(await t.run({ args: ['secret', 'rm', 'X'], describe: '消す' }, null));
    return { seen, out };
  };
  assert.deepEqual((await go(async () => true)).seen, ['secret rm X']);
  for (const r of [await go(async () => false), await go()]) assert.ok(r.seen.length === 0 && /許可しませんでした/.test(r.out));
});

test('別のものが動いている間は、何も変えないコマンドだけ通す', () => {
  const readOnly = { readOnly: true };
  for (const a of [['help', 'app'], ['show', '--json'], ['runs', 'stats'], ['test', 'show', 'a'], ['accounts'], ['accounts', 'list'], ['app', 'status'], ['app', 'logins'], ['app', 'authenticators', 'list']]) assert.equal(refused(a, readOnly), null, a.join(' '));
  for (const a of [
    ['app', 'run'], ['app', 'cancel'], ['app', 'settings', 'set', 'language', 'en'], ['accounts', 'rm', 'a'], ['accounts', 'logout', 'a'], ['app', 'logins', 'forget', 'x'], ['app', 'authenticators', 'remove', 'x'],
    ['test', 'add', '--stdin'], ['test', 'tags', 'a', 'x'], ['browser', 'open', 'x'], ['git', 'sync'], ['diagnose'], ['model', 'screen', 'rm', 's-1'], ['notes', 'list', 'x'],
  ]) assert.match(refused(a, readOnly) ?? '', /別のものが動いている/, a.join(' '));
});
