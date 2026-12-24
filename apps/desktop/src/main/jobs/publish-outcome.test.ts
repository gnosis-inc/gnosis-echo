// `npm test -w @gnosis-echo/desktop`。「AI で作成」が会話のブランチへ積んだ結果を、仕事の記録・会話のカード・AI への返事にする (#990)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publishOutcome } from './publish-outcome.ts';

const at = '2026-11-25T00:00:00.000Z';

test('積めたら、記録とAI への返事にブランチとコミット。カードの失敗にはしない', () => {
  const o = publishOutcome('echo/login', { commit: 'abc1234', created: true, skipped: [] }, at);
  assert.deepEqual(o.published, { branch: 'echo/login', commit: 'abc1234', at });
  assert.match(o.log, /echo\/login.*abc1234/);
  assert.match(o.reply, /echo\/login.*abc1234/);
  assert.match(o.trace, /ブランチを作った/);
});

test('共有のブランチでも同じところが変わっていたら、push しなかったことと、どのファイルかを記録・カード・AI への返事に出す', () => {
  const o = publishOutcome('echo/login', { commit: null, created: false, skipped: [{ path: 'echo-test/model/screens/s-1.yaml' }, { path: 'echo-test/model/resets.yaml' }] }, at);
  assert.equal(o.published.commit, null);
  assert.deepEqual(o.published.skipped, ['echo-test/model/screens/s-1.yaml', 'echo-test/model/resets.yaml']);
  // 会話のカードは published.error を push の失敗として数える
  assert.match(o.published.error ?? '', /push しなかった: echo-test\/model\/screens\/s-1\.yaml, echo-test\/model\/resets\.yaml/);
  assert.equal(o.log, o.published.error);
  assert.match(o.reply, /push しなかった/);
  assert.doesNotMatch(o.reply, /push しました/);
  assert.doesNotMatch(o.log, /変わりなし/);
});

test('変わりが無ければ、記録は「変わりなし」でカードの失敗にもしない', () => {
  const o = publishOutcome('echo/login', { commit: null, created: false }, at);
  assert.equal(o.published.error, undefined);
  assert.match(o.log, /変わりなし/);
  assert.equal(o.reply, '');
});
