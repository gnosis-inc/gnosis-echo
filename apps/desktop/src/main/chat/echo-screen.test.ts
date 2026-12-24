import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import policy from './echo-screen-policy.json' with { type: 'json' };
import { echoScreenTool, screenHandsOff, screenHelp } from './echo-screen.ts';
import { screenScript, untilStopped } from '../app/screen-script.ts';

function tool(opts: { allow?: boolean; out?: string; stop?: boolean } = {}) {
  const calls: unknown[][] = [];
  const later: unknown[][] = [];
  const asked: string[] = [];
  const did: string[] = [];
  const t = echoScreenTool({
    call: async (name, args) => {
      calls.push([name, ...args]);
      return opts.out ?? '';
    },
    later: (name, args) => void later.push([name, ...args]),
    ask: async (message, detail) => {
      asked.push(`${message}\n${detail}`);
      return opts.allow ?? false;
    },
    did: (text, ok) => did.push(`${ok ? '✓' : '✗'}${text}`),
    stopped: () => opts.stop ?? false,
    waited: () => undefined,
    redact: (s) => s.replaceAll('秘密', '***'),
  });
  return { calls, later, asked, did, run: async (name: string, args?: unknown, describe = '頼まれたこと') => String(await t.run({ name, args, describe }, null)) };
}

test('そのまま使える機能は、確認なしで画面の関数を呼んで結果を返す', async () => {
  const a = tool({ out: '[{"title":"秘密"}]' });
  assert.equal(await a.run('tasksList'), '✅\n[{"title":"***"}]');
  assert.deepEqual([a.calls, a.asked, a.did], [[['tasksList']], [], ['✓頼まれたこと']]);
});

test('人の確認が要る機能は、許されるまで動かさない。許されなければ動かさない', async () => {
  const no = tool();
  assert.match(await no.run('approvalApprove', [3, false]), /許可しませんでした/);
  assert.deepEqual(no.calls, []);
  assert.match(no.asked[0]!, /デプロイを承認する[\s\S]*3\nfalse[\s\S]*AI の説明: 頼まれたこと/);
  const yes = tool({ allow: true });
  assert.match(await yes.run('approvalApprove', [3, false]), /^✅/);
  assert.deepEqual(yes.calls, [['approvalApprove', 3, false]]);
  const stopped = tool({ allow: true, stop: true });
  assert.match(await stopped.run('approvalApprove', [3, false]), /止めました/);
  assert.deepEqual(stopped.calls, [], '確認の間に会話を止めたら動かさない');
});

test('確認の窓に秘密を出さない。見せるだけの値は AI に返さない', async () => {
  const a = tool({ allow: true });
  await a.run('secretsSet', ['TOKEN', 'p@ss', ['https://a.example']]);
  await a.run('saveAiConnection', [{ kind: 'openai', apiKey: 'sk-1' }]);
  assert.doesNotMatch(a.asked.join('\n'), /p@ss|sk-1/);
  assert.deepEqual(a.calls[0], ['secretsSet', 'TOKEN', 'p@ss', ['https://a.example']]);
  const codes = tool({ out: '[{"code":"123456"}]' });
  assert.doesNotMatch(await codes.run('authenticatorCodes'), /123456/);
});

test('返事の途中ではできない機能は、返事が終わってから動かす', async () => {
  const a = tool({ allow: true });
  assert.match(await a.run('closeProject'), /返事が終わったら/);
  assert.deepEqual([a.calls, a.later], [[], [['closeProject']]]);
});

test('台帳に無い名前・呼べない機能・形の違う引数は断る', async () => {
  const a = tool({ allow: true });
  assert.match(await a.run('constructor'), /ありません/);
  assert.match(await a.run('appSettings'), /ありません/);
  assert.match(await a.run('filesDrag', ['files', 'a']), /filesReveal/);
  assert.match(await a.run('tasksList', ['x']), /引数はありません/);
  assert.match(await a.run('tasksAct', 'x'), /配列/);
  assert.deepEqual(a.calls, []);
});

test('同意・秘密・支払い・外への書き込み・この PC で走らせる手は、どれも人の確認を通す', () => {
  const rows = policy.functions as Record<string, { how: string }>;
  for (const n of ['acceptTerms', 'confirmOrigin', 'setTelemetry', 'secretsSet', 'secretsPages', 'setConnection', 'addAuthenticator', 'vaultAction', 'billingCheckout', 'tasksCreate', 'tasksAct', 'changeReport', 'approvalApprove', 'installCli', 'appWindowPrepare', 'filesAdd', 'gitDiscard', 'chatAnswer', 'browserPasskeyChoice', 'savePrompt', 'allowRef', 'mobileConfirm', 'fetchDriveFile', 'clickAppMenu']) {
    assert.equal(rows[n]?.how, 'ask', n);
  }
});

test('help は語で絞ると引数と型の形まで、空なら名前の一覧を出す', () => {
  const h = screenHelp('tasksAct');
  assert.match(h, /tasksAct\(url: string, action: TaskAction\)/);
  assert.match(h, /type TaskAction = /);
  assert.equal(screenHelp('').split('\n').length, Object.keys(policy.functions).length);
  assert.ok(screenHelp('').length < 20_000);
});

test('待っている間だけ「待つだけ」にする。失敗しても外す', async () => {
  const handsOff = new Set<string>();
  const s = screenHandsOff({ later: () => undefined, ask: async () => handsOff.has('c'), call: async () => { throw new Error(String(handsOff.has('c'))); } }, handsOff, 'c');
  assert.equal(await s.ask('', '', () => false), true);
  await assert.rejects(s.call('x', [], () => false), /true/);
  assert.equal(handsOff.size, 0);
});

test('画面で走らせる文: 引数は値のまま渡り、文の続きにならない。画像は中身を落とす', async () => {
  const seen: unknown[][] = [];
  const echo = { lang: 'ja', save: (...a: unknown[]) => { seen.push(a); return { img: `data:image/png;base64,${'A'.repeat(500)}`, ok: true }; }, changeRemote: (f: unknown) => typeof f };
  const run = (name: string, args: unknown[]) => vm.runInNewContext(screenScript(name, args), { window: { echo } }) as Promise<string>;
  const evil = '"]); window.echo.bad(); (["\u2028\\';
  const out = await run('save', [evil, { a: [1] }]);
  assert.equal(JSON.stringify(seen), JSON.stringify([[evil, { a: [1] }]]));
  assert.ok(out.length < 120 && out.includes('"ok":true'));
  assert.equal(await run('lang', []), '"ja"');
  assert.equal(await run('changeRemote', []), '"function"');
});

test('呼んだ先が終わらなくても、止める依頼・時間切れで待つのをやめる', async () => {
  const never = new Promise<string>(() => undefined);
  await assert.rejects(untilStopped(never, () => true, 1000, 5), /止めました/);
  await assert.rejects(untilStopped(never, () => false, 10, 5), /時間内に/);
  assert.equal(await untilStopped(Promise.resolve('a'), () => false), 'a');
});
