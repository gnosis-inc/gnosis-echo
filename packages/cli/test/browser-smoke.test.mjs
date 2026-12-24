// `gnosis-echo browser smoke` の純粋な部分: 計画の読み取り・goto の解決・期待の照合・種類・結果の置き場
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

process.env.GNOSIS_ECHO_LANG = 'ja';
const here = path.dirname(fileURLToPath(import.meta.url));
const { parsePlan, resolveSteps, recordedSteps, checkBase, labelOf, sameHost, matchExpect, kindOf, resultLine, resultDir } = await import(
  pathToFileURL(path.join(here, '../dist/browser-smoke.js')).href
);

test('計画: name を省くとファイル名、checks の name・steps・describe・手数を確かめ、expect は 1 つでも配列でもよい', () => {
  const plan = parsePlan(
    `checks:
  - name: spot
    steps:
      - { action: goto, path: /spot, describe: 開く }
    expect: 'dialog "タグ"'
  - name: digital
    steps:
      - { action: click, role: button, name: タグ, describe: 押す }
`,
    'pr-12',
  );
  assert.equal(plan.name, 'pr-12');
  assert.deepEqual(plan.checks.map((c) => c.name), ['spot', 'digital']);
  assert.deepEqual(plan.checks[0].expect, ['dialog "タグ"']);
  assert.deepEqual(plan.checks[1].expect, []);

  const step = '{ action: click, describe: x }';
  assert.throws(() => parsePlan(`name: pr 12\nchecks: [{ name: a, steps: [${step}] }]`, 'f'), /フォルダ名になる/);
  assert.throws(() => parsePlan('checks: []', 'f'), /checks がありません/);
  assert.throws(() => parsePlan('checks: [{ name: a, steps: [] }]', 'f'), /steps がありません/);
  assert.throws(() => parsePlan('checks: [{ name: a, steps: [{ action: click }] }]', 'f'), /describe/);
  assert.throws(() => parsePlan(`checks: [{ name: a, steps: [${step}] }, { name: a, steps: [${step}] }]`, 'f'), /重なって/);
  assert.throws(() => parsePlan(`checks: [{ name: "a/b", steps: [${step}] }]`, 'f'), /checks\[0\] の name/);
  assert.throws(() => parsePlan(`checks: [{ name: a, steps: [${Array(21).fill(step).join(', ')}] }]`, 'f'), /20 個を超えて/);
  assert.throws(() => parsePlan(': :', 'f'), /YAML として読めません/);
});

test('goto の path は --base に対して解く（url と書いても path に直す。ほかの手はそのまま）。結果に残す手は value を落とす', () => {
  const steps = resolveSteps(
    [
      { action: 'goto', path: '/settings?y=26', describe: 'a' },
      { action: 'goto', url: 'https://other.example/x', describe: 'b' },
      { action: 'click', role: 'button', name: 'OK', describe: 'c' },
    ],
    'http://localhost:3000/',
  );
  assert.equal(steps[0].path, 'http://localhost:3000/settings?y=26');
  assert.equal(steps[1].path, 'https://other.example/x');
  assert.equal('url' in steps[1], false);
  assert.deepEqual(steps[2], { action: 'click', role: 'button', name: 'OK', describe: 'c' });
  assert.deepEqual(recordedSteps([{ action: 'fill', role: 'textbox', name: 'PW', value: 'secret', valueFrom: 'x', describe: 'd' }]), [{ action: 'fill', role: 'textbox', name: 'PW', describe: 'd' }]);
});

test('--base は http(s) の URL だけ。ラベルの既定はホスト。実行先と同じホストか', () => {
  assert.match(checkBase(undefined).error, /--base <URL>/);
  assert.match(checkBase('ftp://x').error, /http か https/);
  assert.match(checkBase('not a url').error, /URL として読めません/);
  assert.equal(checkBase('http://localhost:3000').base, 'http://localhost:3000/');
  assert.equal(labelOf('http://localhost:3000'), 'localhost-3000');
  assert.equal(labelOf('https://app-git-staging-team.vercel.app/'), 'app-git-staging-team.vercel.app');
  assert.equal(sameHost('http://localhost:3000/x?y=1', 'http://localhost:3000/'), true);
  assert.equal(sameHost('https://accounts.example/login', 'http://localhost:3000/'), false);
  assert.equal(sameHost(null, 'http://localhost:3000/'), false);
});

test('期待の照合は画面の行に含まれるか。/…/ は正規表現', () => {
  const outline = '- heading "設定"\n- dialog "タグの設定"\n- button "タグを追加"';
  const r = matchExpect(outline, ['dialog "タグの設定"', '/heading "\\d*設定"/', 'button "並び替え"']);
  assert.deepEqual(r.found, ['dialog "タグの設定"', '/heading "\\d*設定"/']);
  assert.deepEqual(r.missing, ['button "並び替え"']);
});

test('種類: 止めた > 1 手目の失敗（unreachable）> 違うホスト > 手の失敗 > 期待なし > ok', () => {
  const base = 'http://localhost:3000/';
  const okSteps = [{ n: 1, describe: 'a', ok: true }];
  assert.equal(kindOf({ stopped: true, steps: okSteps, missing: [], pageUrl: 'http://localhost:3000/', base }), 'stopped');
  assert.equal(kindOf({ stopped: false, steps: [{ n: 1, describe: 'a', ok: false, reason: 'x' }], missing: [], pageUrl: null, base }), 'unreachable');
  assert.equal(kindOf({ stopped: false, steps: [...okSteps, { n: 2, describe: 'b', ok: false, reason: 'x' }], missing: [], pageUrl: 'http://localhost:3000/', base }), 'step-failed');
  assert.equal(kindOf({ stopped: false, steps: okSteps, missing: ['x'], pageUrl: 'https://auth.example/login', base }), 'environment');
  assert.equal(kindOf({ stopped: false, steps: [...okSteps, { n: 2, describe: 'b', ok: false, reason: 'x' }], missing: [], pageUrl: 'https://auth.example/login', base }), 'environment');
  assert.equal(kindOf({ stopped: false, steps: okSteps, missing: ['x'], pageUrl: 'http://localhost:3000/', base }), 'expect-missing');
  assert.equal(kindOf({ stopped: false, steps: okSteps, missing: [], pageUrl: 'http://localhost:3000/', base }), 'ok');
});

test('結果の 1 行と置き場', () => {
  const ok = { name: 'spot', ok: true, kind: 'ok', steps: [], found: [], missing: [], page: null, shot: null };
  assert.equal(resultLine(ok), '✅ spot');
  const bad = { ...ok, ok: false, kind: 'step-failed', steps: [{ n: 1, describe: '開く', ok: true }, { n: 2, describe: '押す', ok: false, reason: '見つからない' }] };
  assert.equal(resultLine(bad), '❌ spot（step-failed）: 手 2「押す」: 見つからない');
  assert.equal(resultLine({ ...ok, ok: false, kind: 'expect-missing', missing: ['dialog "x"'] }), '❌ spot（expect-missing）: 見当たらない: dialog "x"');
  assert.equal(resultLine({ ...ok, ok: false, kind: 'stopped' }), '❌ spot（stopped）: 人が止めました');
  assert.match(resultLine({ ...ok, ok: false, kind: 'environment', page: { url: 'https://auth.example/login', title: 'x' } }), /^❌ spot（environment）: 実行先と違う画面にいます（https:\/\/auth\.example\/login）/);
  assert.equal(resultDir('/p/_local/smoke', 'pr-12', 'localhost-3000', new Date('2026-11-05T09:30:00.123Z')), '/p/_local/smoke/pr-12/localhost-3000/20261105T093000Z');
});
