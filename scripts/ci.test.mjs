import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { classify, echoTestPick, perf, pickRunners, placeRunners, retryMatrix, saveEvidence, testMatrix, testsWithoutAi, testWorkspaces, windowsCodeIn, windowsGate } from './ci.mjs';

test('差分が空なら全部（判定できないので安全側）', () => {
  const p = classify([]);
  assert.deepEqual(p.areas, ['all']);
  assert.equal(p.windows, true);
});

test('知らない場所のファイルがあれば全部', () => {
  const p = classify(['apps/site/src/a.ts', 'tools/new.sh']);
  assert.deepEqual(p.areas, ['all']);
  assert.match(p.reason, /tools\/new\.sh/);
});

test('文書だけなら何も走らせない', () => {
  const p = classify(['docs/cli.md', 'README.md', 'design/echo-icon/a.svg', '.github/pull_request_template.md']);
  assert.deepEqual(p.areas, []);
  assert.equal(p.windows, false);
});

test('core が変われば依存する側も走らせ、Windows も回す', () => {
  const p = classify(['packages/core/src/model.ts']);
  assert.deepEqual(p.areas, ['core', 'runner', 'cli', 'desktop', 'telemetry', 'dogfood']);
  assert.equal(p.windows, true);
});

test('ci-host が変われば使う CLI も走らせる（Windows は回さない）', () => {
  const p = classify(['packages/ci-host/src/policy.ts']);
  assert.deepEqual(p.areas, ['ci-host', 'cli', 'dogfood']);
  assert.equal(p.windows, false);
  assert.deepEqual(testMatrix({ areas: p.areas, windows: p.windows }), { include: [{ os: 'ubuntu-latest', group: 'repo' }] });
});

test('echo-net（Go）なら net と、それを立てて当てる core から先も Windows で（go test は packages/net/test.mjs）', () => {
  const p = classify(['packages/net/relay/proxy.go']);
  assert.deepEqual(p.areas, ['net', 'core', 'runner', 'cli', 'desktop', 'telemetry', 'dogfood']);
  assert.equal(p.windows, true);
});

test('runner なら cli と desktop も', () => {
  assert.deepEqual(classify(['packages/runner/src/index.ts']).areas, ['runner', 'cli', 'desktop', 'dogfood']);
});

test('画面（renderer）だけなら desktop を ubuntu だけで', () => {
  const p = classify(['apps/desktop/src/renderer/src/App.tsx']);
  assert.deepEqual(p.areas, ['desktop']);
  assert.equal(p.windows, false);
});

test('desktop の main 側は Windows でも', () => {
  assert.equal(classify(['apps/desktop/src/main/index.ts']).windows, true);
});

test('LP なら site と、LP に echo のテストを当てる dogfood', () => {
  const p = classify(['apps/site/src/help/index.md']);
  assert.deepEqual(p.areas, ['site', 'dogfood']);
  assert.equal(p.windows, false);
});

test('依存・CI の定義が変われば全部、ワークフローなら actionlint も', () => {
  assert.deepEqual(classify(['package-lock.json']).areas, ['all']);
  assert.deepEqual(classify(['Makefile']).areas, ['all']);
  const p = classify(['.github/workflows/ci.yml']);
  assert.deepEqual(p.areas, ['all']);
  assert.equal(p.actionlint, true);
  assert.equal(classify(['package.json']).actionlint, false);
});

test('protocol だけなら protocol だけ（デスクトップが使い始めたら依存に足す）', () => {
  const p = classify(['packages/protocol/src/spec.ts']);
  assert.deepEqual(p.areas, ['protocol']);
  assert.equal(p.windows, false);
});

test('echo-test の中だけなら dogfood だけ', () => {
  const p = classify(['echo-test/site/tests/lp-help.yaml']);
  assert.deepEqual(p.areas, ['dogfood']);
  assert.equal(p.windows, false);
});

test('アプリ本体に当てる echo-test/desktop は desktop の範囲（ビルドしたアプリが要るので）。Windows でも回す', () => {
  const p = classify(['echo-test/desktop/tests/first-launch.yaml']);
  assert.deepEqual(p.areas, ['desktop']);
  assert.equal(p.windows, true);
});

test('全範囲は OS ごとに 3 グループ、関係のないグループは作らない', () => {
  assert.deepEqual(testMatrix(classify(['package-lock.json'])).include,
    ['ubuntu-latest', 'windows-latest'].flatMap((os) =>
      ['repo', 'runner', 'desktop'].map((group) => ({ os, group }))));
  assert.deepEqual(testMatrix(classify(['apps/desktop/src/renderer/src/App.tsx'])).include, [
    { os: 'ubuntu-latest', group: 'repo' }, { os: 'ubuntu-latest', group: 'desktop' },
  ]);
  assert.deepEqual(testMatrix(classify(['apps/site/src/a.ts'])).include, [{ os: 'ubuntu-latest', group: 'repo' }]);
  assert.deepEqual(testMatrix(classify(['README.md'])), { include: [] });
});

test('PR では ci:windows のラベルがあるときだけ Windows も回す（#1057）', () => {
  const core = classify(['packages/core/src/model.ts']);
  const pr = windowsGate(core, { event: 'pull_request', labels: ['size/S'] });
  assert.equal(pr.windows, false);
  assert.equal(pr.windowsSkipped, true);
  assert.deepEqual(pr.areas, core.areas);
  assert.deepEqual([...new Set(testMatrix(pr).include.map((x) => x.os))], ['ubuntu-latest']);
  assert.equal(windowsGate(core, { event: 'pull_request', labels: ['ci:windows'] }).windows, true);
  for (const event of ['workflow_dispatch', 'merge_group', undefined]) {
    assert.equal(windowsGate(core, { event }).windows, true, String(event));
  }
  // 元から Windows の要らない変更は、ラベルがあっても回さない・飛ばした印も付けない
  const ui = windowsGate(classify(['apps/desktop/src/renderer/src/App.tsx']), { event: 'pull_request', labels: ['ci:windows'] });
  assert.equal(ui.windows, false);
  assert.equal(windowsGate(classify(['apps/desktop/src/renderer/src/App.tsx']), { event: 'pull_request' }).windowsSkipped, undefined);
});

test('main への push も PR と同じく、Windows の分岐の辺りを変えたときだけ Windows を回す（#1221）', () => {
  const core = classify(['packages/core/src/model.ts']);
  assert.equal(windowsGate(core, { event: 'push' }).windowsSkipped, true);
  assert.equal(windowsGate(core, { event: 'push', windowsCode: ['packages/core/src/model.ts'] }).windows, true);
  // 比べる先が無く差分を見られないときは、PR でも push でも絞らない（安全側）
  for (const event of ['push', 'pull_request']) assert.equal(windowsGate(classify([]), { event, compared: false }).windows, true, event);
  // 準備の手順とスクリプトは CI では動かないので、何も走らせない
  assert.deepEqual(classify(['.github/self-hosted-runner/windows/setup.ps1']).areas, []);
});

const runner = (labels, extra = {}) => ({ status: 'online', busy: false, labels: labels.map((name) => ({ name })), ...extra });

test('社内の PC（self-hosted + OS + gnosis）が 1 台でも online ならそちら、全部止まっていれば GitHub のマシン', () => {
  const win = ['self-hosted', 'Windows', 'X64', 'gnosis'];
  assert.deepEqual(pickRunners([runner(win, { busy: true }), runner(win, { status: 'offline' })])['windows-latest'], { labels: ['self-hosted', 'windows', 'gnosis'], online: 1, idle: 0 });
  assert.deepEqual(pickRunners([runner(win, { status: 'offline' })]), {});
  // gnosis の無いランナー（別のグループ）・別の OS は数えない
  assert.deepEqual(pickRunners([runner(['self-hosted', 'Windows']), runner(['self-hosted', 'FreeBSD', 'gnosis'])]), {});
  assert.deepEqual(Object.keys(pickRunners([runner(['self-hosted', 'macOS', 'ARM64', 'gnosis'])])), ['macos-latest']);
});

test('回し先: トークンが無い・読めないときは GitHub のマシンのまま、online なら Windows の行にだけラベルを足す', async () => {
  const matrix = testMatrix(classify(['packages/core/src/model.ts']));
  const none = await placeRunners(matrix, {});
  assert.deepEqual(none.matrix, matrix);
  assert.match(none.notes[0], /ECHO_RUNNER_READ_TOKEN/);
  // 公開のリポジトリは社内の PC の一覧を読みもしない（ランナーのグループが受け付けず、振るとジョブが待ち続ける）
  const neverAsked = async () => assert.fail('公開のリポジトリで社内の PC の一覧を読んだ');
  for (const visibility of ['public', 'internal']) {
    const open = await placeRunners(matrix, { token: 't', org: 'o', visibility, fetchImpl: neverAsked });
    assert.deepEqual(open.matrix, matrix);
    assert.match(open.notes[0], new RegExp(`${visibility} なので社内の PC は使わない`));
  }
  const broken = await placeRunners(matrix, { token: 't', org: 'o', visibility: 'private', fetchImpl: async () => ({ ok: false, status: 403 }) });
  assert.deepEqual(broken.matrix, matrix);
  assert.match(broken.notes[0], /403/);
  let url;
  const up = await placeRunners(matrix, {
    token: 't',
    org: 'gnosis-inc',
    fetchImpl: async (u, init) => {
      url = u;
      assert.equal(init.headers.authorization, 'Bearer t');
      return { ok: true, json: async () => ({ total_count: 1, runners: [runner(['self-hosted', 'Windows', 'gnosis'])] }) };
    },
  });
  assert.match(url, /\/orgs\/gnosis-inc\/actions\/runners/);
  for (const j of up.matrix.include) {
    assert.deepEqual(j.runner, j.os === 'windows-latest' ? ['self-hosted', 'windows', 'gnosis'] : undefined, `${j.os} ${j.group}`);
  }
  assert.match(up.notes.find((n) => n.startsWith('Windows')), /Windows は社内の PC/);
  // ECHO_SELF_HOSTED_GROUPS で、社内で落ちるグループ（desktop など）だけ GitHub のマシンに戻せる
  const some = await placeRunners(matrix, { token: 't', org: 'o', groups: ['repo', 'runner'], fetchImpl: async () => ({ ok: true, json: async () => ({ total_count: 1, runners: [runner(['self-hosted', 'Windows', 'gnosis'])] }) }) });
  assert.deepEqual(some.matrix.include.filter((j) => j.runner).map((j) => j.group), ['repo', 'runner']);
  assert.match(some.notes.find((n) => n.startsWith('Windows')), /repo・runner だけ/);
  // 対応する OS の行が無ければ聞きにも行かない
  const other = { include: [{ os: 'other', group: 'repo' }] };
  assert.deepEqual(await placeRunners(other, { token: 't', org: 'o', fetchImpl: () => assert.fail('呼ばない') }), { matrix: other, notes: [] });
});

test('Linux のテストと Screens: 起動中は社内へ、停止・API エラー・トークンなしは GitHub へ', async () => {
  const labels = ['self-hosted', 'linux', 'gnosis'];
  const matrix = { include: ['repo', 'runner', 'desktop', 'screens'].map((group) => ({ os: 'ubuntu-latest', group })) };
  const options = (runners, groups) => ({ token: 't', org: 'o', groups, fetchImpl: async () => ({ ok: true, json: async () => ({ total_count: runners.length, runners }) }) });
  const up = await placeRunners(matrix, options([runner(['self-hosted', 'Linux', 'ARM64', 'gnosis'], { busy: true })]));
  assert.ok(up.matrix.include.every((j) => JSON.stringify(j.runner) === JSON.stringify(labels)));
  assert.match(up.notes[0], /Linux は社内の PC/);
  for (const runners of [[], [runner(labels, { status: 'offline' })], [runner(['Linux', 'gnosis'])]]) {
    const down = await placeRunners(matrix, options(runners));
    assert.deepEqual(down.matrix, matrix);
    assert.match(down.notes[0], /Linux は GitHub/);
  }
  assert.deepEqual((await placeRunners(matrix)).matrix, matrix);
  assert.deepEqual((await placeRunners(matrix, { token: 't', org: 'o', fetchImpl: async () => { throw new Error('通信できない'); } })).matrix, matrix);
  const limited = await placeRunners(matrix, options([runner(labels)], ['repo', 'screens']));
  assert.deepEqual(limited.matrix.include.filter((j) => j.runner).map((j) => j.group), ['repo', 'screens']);
  const retry = retryMatrix(up.matrix, matrix.include.map((j) => ({ name: `test (${j.os}, ${j.group})`, conclusion: j.group === 'repo' ? 'failure' : 'success' })));
  assert.deepEqual(retry.matrix.include, [{ os: 'ubuntu-latest', group: 'repo', retry: true }]);
});

test('社内の PC で落ちた行だけを GitHub のマシンでやり直す。社内で回していない行の失敗・取り消しがあればやり直さない（#1390）', () => {
  const win = ['self-hosted', 'windows', 'gnosis'];
  const matrix = { include: [
    { os: 'ubuntu-latest', group: 'repo' },
    { os: 'windows-latest', group: 'repo', runner: win },
    { os: 'windows-latest', group: 'desktop', runner: win },
    { os: 'windows-latest', group: 'runner' },
  ] };
  const job = (name, conclusion) => ({ name, conclusion });
  const passed = [job('test (ubuntu-latest, repo)', 'success'), job('test (windows-latest, desktop)', 'success'), job('test (windows-latest, runner)', 'success'), job('plan', 'success')];
  // 社内の PC で落ちた行だけ、runner を外して retry の印を付ける
  const one = retryMatrix(matrix, [...passed, job('test (windows-latest, repo)', 'failure')]);
  assert.deepEqual(one, { matrix: { include: [{ os: 'windows-latest', group: 'repo', retry: true }] }, covered: true, failed: ['test (windows-latest, repo)'] });
  // 全部通っていれば何もしない
  assert.deepEqual(retryMatrix(matrix, [...passed, job('test (windows-latest, repo)', 'success')]), { matrix: { include: [] }, covered: false, failed: [] });
  // GitHub のマシンで回した行（runner なし）の失敗は、やり直しても CI が通らないので何もやり直さない
  const github = retryMatrix(matrix, [job('test (ubuntu-latest, repo)', 'failure'), job('test (windows-latest, repo)', 'failure'), job('test (windows-latest, desktop)', 'success'), job('test (windows-latest, runner)', 'success')]);
  assert.deepEqual(github.matrix.include, []);
  assert.equal(github.covered, false);
  assert.deepEqual(github.failed, ['test (ubuntu-latest, repo)', 'test (windows-latest, repo)']);
  // 取り消し・結果の無い行は対象外
  assert.equal(retryMatrix(matrix, [...passed, job('test (windows-latest, repo)', 'cancelled')]).covered, false);
  assert.equal(retryMatrix(matrix, passed).covered, false);
  // 社内の 2 行とも落ちたら 2 行ともやり直す
  const both = retryMatrix(matrix, [job('test (ubuntu-latest, repo)', 'success'), job('test (windows-latest, repo)', 'failure'), job('test (windows-latest, desktop)', 'failure'), job('test (windows-latest, runner)', 'skipped')]);
  assert.deepEqual(both.matrix.include.map((r) => r.group), ['repo', 'desktop']);
  assert.equal(both.covered, true);
});

/** 差分の形（前後の行は ' '、変えた行は + / -） */
const hunk = (...rows) => ['diff --git a/x b/x', 'index 1..2 100644', '--- a/x', '+++ b/x', '@@ -1,3 +1,3 @@', ...rows].join('\n');

test('PR でも Windows 用の分岐（win32）の辺りを変えたら、ラベルが無くても Windows を回す', () => {
  const files = ['packages/core/src/secrets.ts', 'packages/core/src/model.ts', 'apps/desktop/src/renderer/src/win.tsx', 'docs/a.md'];
  const diff = {
    'packages/core/src/secrets.ts': hunk(" if (process.platform === 'win32') {", '-  a();', '+  b();', ' }'),
    'packages/core/src/model.ts': hunk('-export const x = 1;', '+export const x = 2;'),
    'apps/desktop/src/renderer/src/win.tsx': hunk("+'win32'"),
    'docs/a.md': hunk('+win32'),
  };
  const code = windowsCodeIn(files, (f) => diff[f]);
  assert.deepEqual(code, ['packages/core/src/secrets.ts']);
  const p = windowsGate(classify(files), { event: 'pull_request', windowsCode: code });
  assert.equal(p.windows, true);
  assert.match(p.windowsReason, /secrets\.ts/);
  // scripts/ など全体に効く場所も見る（#1061 のレビュー）
  assert.deepEqual(windowsCodeIn(['scripts/ci.mjs', 'scripts/other.mjs'], (f) => (f === 'scripts/ci.mjs' ? hunk("+if (process.platform === 'win32') x();") : hunk('+y();'))), ['scripts/ci.mjs']);
  assert.equal(windowsGate(classify(['scripts/ci.mjs']), { event: 'pull_request', windowsCode: ['scripts/ci.mjs'] }).windows, true);
  assert.deepEqual(windowsCodeIn(['.github/workflows/ci.yml', '.github/workflows/site.yml'], () => ''), ['.github/workflows/ci.yml']);
  // 取れない差分は数えない
  assert.deepEqual(windowsCodeIn(['packages/core/src/gone.ts'], () => { throw new Error('ENOENT'); }), []);
});

test('win32 のある大きなファイルでも、離れた所だけを変えたなら Windows を回さない。win32 の行を消す変更は回す', () => {
  const f = 'apps/desktop/src/main/index.ts';
  // 差分の前後の行に win32 が無い = 変えた所の近くに Windows の分岐が無い（ファイルのどこかにあっても数えない）
  assert.deepEqual(windowsCodeIn([f], () => hunk(' const a = 1;', '-const b = 2;', '+const b = 3;')), []);
  assert.deepEqual(windowsCodeIn([f], () => hunk("-if (process.platform === 'win32') app.setAppUserModelId('x');")), [f]);
  // 差分の見出し（ファイル名など）の win32 は数えない
  assert.deepEqual(windowsCodeIn(['packages/core/src/win32-path.ts'], () => ['diff --git a/packages/core/src/win32-path.ts b/packages/core/src/win32-path.ts', '--- a/packages/core/src/win32-path.ts', '+++ b/packages/core/src/win32-path.ts', '@@ -1 +1 @@', '-a', '+b'].join('\n')), []);
});

const workspaces = [...['core', 'protocol', 'runner', 'cli', 'desktop', 'site', 'telemetry', 'code-review']
  .map((area) => ({ name: `@gnosis-echo/${area}` })), { name: '@example/new-workspace' }];

test('分割した全テストの和は手元の全テストと一致し、新しいワークスペースも漏れず重複しない', () => {
  const all = testWorkspaces(['all'], undefined, workspaces);
  const grouped = ['repo', 'runner', 'desktop'].flatMap((group) => testWorkspaces(['all'], group, workspaces));
  assert.deepEqual(grouped.sort(), all.sort());
  assert.equal(new Set(grouped).size, workspaces.length);
  assert.ok(testWorkspaces(['all'], 'repo', workspaces).includes('@example/new-workspace'));
});

test('どの変更範囲でも分割前後の対象が一致し、レビューのテストは repo に一度だけ入る', () => {
  for (const files of [[], ['README.md'], ['packages/core/src/a.ts'], ['packages/runner/src/a.ts'],
    ['packages/cli/src/a.ts'], ['apps/desktop/src/main/a.ts'], ['apps/site/src/a.ts'], ['packages/protocol/src/a.ts']]) {
    const plan = classify(files);
    const groups = [...new Set(testMatrix(plan).include.map((x) => x.group))];
    // 文書だけの GitHub CI は test 全体を飛ばすが、手元では共通のスクリプトとレビューを回す。
    if (!plan.areas.length) continue;
    const grouped = groups.flatMap((g) => testWorkspaces(plan.areas, g, workspaces));
    assert.deepEqual(grouped.sort(), testWorkspaces(plan.areas, undefined, workspaces).sort());
    assert.equal(grouped.filter((name) => name === '@gnosis-echo/code-review').length, 1);
  }
});

test('シェルが展開する文字を含むワークスペース名は実行しない', () => {
  assert.throws(() => testWorkspaces(['all'], 'repo', [{ name: 'bad$(name)' }]), /扱えないワークスペース名/);
});

test('性能の約束は、測れなくても止めずに知らせる（知らせるだけの約束なので）', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'perf-'));
  try {
    const failing = path.join(dir, 'fail.mjs');
    writeFileSync(failing, 'process.exit(1);\n');
    const ok = path.join(dir, 'ok.mjs');
    writeFileSync(ok, 'process.exit(0);\n');
    assert.match(perf(failing), /測れませんでした/);
    assert.equal(perf(ok), '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('echo-test のテストの選び方: 無ければ全部、--test / --tag と値の組だけ受ける', () => {
  assert.deepEqual(echoTestPick([]), ['--all']);
  assert.deepEqual(echoTestPick(['--test', 'settings', '--test', 'first-launch']), ['--test', 'settings', '--test', 'first-launch']);
  assert.deepEqual(echoTestPick(['--tag', 'smoke']), ['--tag', 'smoke']);
  assert.equal(echoTestPick(['--test']), null);
  assert.equal(echoTestPick(['--test', '--tag']), null);
  assert.equal(echoTestPick(['settings', 'x']), null);
  assert.equal(echoTestPick(['--all', 'x']), null);
});

test('落ちたテストの名前を、本物の node --test から集める（入れ物の describe は数えない）', async () => {
  const { execFileSync } = await import('node:child_process');
  const { readFailures, withFailureReporter } = await import('./ci.mjs');
  // 報告器は根元（ECHO_CI_ROOT、ふだんはリポジトリ）の中のファイルだけ数える
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'ci-failures-'))); // mac の /var は /private/var の別名
  const dir = path.join(root, 'test');
  try {
    mkdirSync(dir);
    writeFileSync(path.join(dir, 'a.test.mjs'), "import { test, describe } from 'node:test';\ndescribe('箱', () => { test('中で落ちる', () => { throw new Error('x'); }); test('通る', () => {}); });\ntest('外で落ちる', () => { throw new Error('y'); });\n");
    const out = path.join(dir, 'failures.jsonl');
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT')), ECHO_CI_FAILURES: out, ECHO_CI_ROOT: root, NODE_OPTIONS: withFailureReporter('') };
    assert.throws(() => execFileSync(process.execPath, ['--test', 'a.test.mjs'], { cwd: dir, env, stdio: 'pipe' }));
    const rel = path.relative(root, path.join(dir, 'a.test.mjs')).split(path.sep).join('/');
    assert.deepEqual(readFailures(out), [{ name: '中で落ちる', file: rel }, { name: '外で落ちる', file: rel }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('落ちたときの要約は、今の main でも落ちているものを分けて出す', async () => {
  const { failureSummary } = await import('./ci.mjs');
  const tests = [{ name: '日付', file: 'packages/core/test/d.test.mjs' }, { name: '新しい', file: 'packages/core/test/n.test.mjs' }];
  const red = { number: 917, state: { tests: [{ name: '日付', file: 'packages/core/test/d.test.mjs', os: 'ubuntu-latest' }] } };
  process.env.ECHO_CI_OS = 'ubuntu-latest';
  const s = failureSummary(tests, 'npm test', red);
  delete process.env.ECHO_CI_OS;
  assert.match(s, /落ちたテスト 1 件:\n- 新しい/);
  assert.match(s, /今の main でも落ちているテスト 1 件（#917[^\n]*\n- 日付/);
  assert.match(failureSummary([], 'npm run build', { number: null, state: null }), /落ちた段: npm run build/);
  assert.match(failureSummary(tests, 'npm test', null), /確かめられませんでした/);
});

test('テストのファイルの範囲（scripts と code-review はどの範囲でも回る）', async () => {
  const { areaOf } = await import('./ci.mjs');
  assert.equal(areaOf('packages/runner/test/a.test.mjs'), 'runner');
  assert.equal(areaOf('echo-test/desktop/x'), 'desktop');
  assert.equal(areaOf('scripts/ci.test.mjs'), 'scripts');
  assert.equal(areaOf('packages/code-review/test/a.test.mjs'), 'scripts');
  assert.equal(areaOf('tools/x.test.mjs'), null);
});

test('dogfood は expectAi を使うテストを流さない（CI にアプリの AI は無い）', () => {
  const ids = testsWithoutAi('echo-test/site/tests');
  assert.ok(ids.includes('lp-terms'));
  assert.ok(!ids.includes('lp-ai'));
});

test('落ちた echo-test の証拠は、OS ごとの userData の evidence だけを写す', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ci-evidence-'));
  try {
    const home = path.join(root, 'home');
    const win = path.join(home, 'AppData', 'Roaming', '@gnosis-echo', 'desktop');
    const linux = path.join(home, '.config', '@gnosis-echo', 'desktop');
    mkdirSync(path.join(win, 'evidence', 'p', 'run', 'case', 'steps'), { recursive: true });
    writeFileSync(path.join(win, 'evidence', 'p', 'run', 'case', 'steps', '007.png'), 'png');
    writeFileSync(path.join(win, 'records.sqlite'), 'db');
    mkdirSync(path.join(linux, 'evidence'), { recursive: true });
    writeFileSync(path.join(linux, 'evidence', 'app.log'), 'log');
    const to = path.join(root, 'out', 'desktop');
    assert.equal(saveEvidence(home, to).length, 2);
    assert.equal(readFileSync(path.join(to, 'AppData', 'Roaming', '@gnosis-echo', 'desktop', 'evidence', 'p', 'run', 'case', 'steps', '007.png'), 'utf8'), 'png');
    assert.equal(readFileSync(path.join(to, '.config', '@gnosis-echo', 'desktop', 'evidence', 'app.log'), 'utf8'), 'log');
    assert.equal(existsSync(path.join(to, 'AppData', 'Roaming', '@gnosis-echo', 'desktop', 'records.sqlite')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('証拠が無ければ何も写さない', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ci-evidence-'));
  try {
    assert.deepEqual(saveEvidence(path.join(root, 'missing'), path.join(root, 'out')), []);
    assert.equal(existsSync(path.join(root, 'out')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
