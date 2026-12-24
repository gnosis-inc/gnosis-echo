import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, symlinkSync, existsSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { ADMIN_ROLE_ID, GITHUB_ACTIONS_APP_ID, RELEASE_TAG_PATTERN, REQUIRED_CHECKS, containsWord, maskWords, flagEmails, parseArgs, pastContentArgs, parseList, rulesetPayload, tagRulesetPayload } from './publish.mjs';

/** リポジトリのファイルを読む。Windows の checkout は改行が CRLF になるので LF にそろえてから比べる */
const readRepoFile = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('Ruleset は main に、push 禁止・PR 必須・必須チェック、admin は PR 経由でだけ bypass', () => {
  const p = rulesetPayload();
  assert.equal(p.target, 'branch');
  assert.equal(p.enforcement, 'active');
  assert.deepEqual(p.conditions.ref_name.include, ['~DEFAULT_BRANCH']);
  assert.deepEqual(p.bypass_actors, [{ actor_id: ADMIN_ROLE_ID, actor_type: 'RepositoryRole', bypass_mode: 'pull_request' }]);
  const types = p.rules.map((r) => r.type);
  assert.deepEqual(types, ['deletion', 'non_fast_forward', 'pull_request', 'required_status_checks']);
  const pr = p.rules.find((r) => r.type === 'pull_request').parameters;
  assert.equal(pr.required_approving_review_count, 1);
  // fork の PR が ci.yml を書き換えて result を緑にしても、.github/ を持つ CODEOWNERS の承認が要る。承認の後の push で承認は消える
  assert.equal(pr.require_code_owner_review, true);
  assert.equal(pr.dismiss_stale_reviews_on_push, true);
  assert.equal(pr.require_last_push_approval, true);
  const checks = p.rules.find((r) => r.type === 'required_status_checks').parameters.required_status_checks;
  assert.deepEqual(
    checks,
    REQUIRED_CHECKS.map((context) => ({ context, integration_id: GITHUB_ACTIONS_APP_ID })),
  );
});

test('必須チェックの名前は、ワークフローのジョブと同じ', () => {
  // ci.yml の result と dco.yml の signoff。ジョブの名前を変えたら Ruleset も変える
  const ci = readRepoFile('../.github/workflows/ci.yml');
  const dco = readRepoFile('../.github/workflows/dco.yml');
  assert.match(ci, /^  result:\n/m);
  assert.match(dco, /^  signoff:\n/m);
  assert.deepEqual(REQUIRED_CHECKS, ['result', 'signoff']);
  // signoff は fork の PR だけ動く（それ以外は skipped になり、必須チェックとしては成功扱い）
  assert.match(dco, /if: github\.event\.pull_request\.head\.repo\.full_name != github\.repository/);
});

test('語の一覧はカンマでも空白でも', () => {
  assert.deepEqual(parseList('a, b  c,,d'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(parseList(undefined), []);
});

test('引数: コマンドと --yes / --dry-run / --words', () => {
  assert.deepEqual(parseArgs(['public', '--yes']), { cmd: 'public', opts: { _: [], yes: true } });
  assert.deepEqual(parseArgs(['check', '--words', 'x,y', '--domains', 'a.b']), { cmd: 'check', opts: { _: [], words: 'x,y', domains: 'a.b' } });
  assert.throws(() => parseArgs(['check', '--nope']), /知らないオプション/);
});

test('作者のメール: noreply と許したドメイン以外に印', () => {
  const r = flagEmails({ 'a@users.noreply.github.com': 3, 'b@example.org': 2, 'c@pc.local': 9, 'noreply@ai.example': 1, 'support@github.com': 1 }, ['example.org']);
  assert.deepEqual(r, [
    { email: 'c@pc.local', n: 9, flagged: true },
    { email: 'a@users.noreply.github.com', n: 3, flagged: false },
    { email: 'b@example.org', n: 2, flagged: false },
    { email: 'noreply@ai.example', n: 1, flagged: false },
    { email: 'support@github.com', n: 1, flagged: false },
  ]);
});

test('v* タグは admin だけが作れる（package.yml が署名の秘密を使うため）', () => {
  const p = tagRulesetPayload();
  assert.equal(p.target, 'tag');
  assert.deepEqual(p.conditions.ref_name.include, [RELEASE_TAG_PATTERN]);
  assert.deepEqual(p.rules.map((r) => r.type), ['creation', 'update', 'deletion', 'non_fast_forward']);
  assert.equal(p.bypass_actors[0].actor_id, ADMIN_ROLE_ID);
});

test('CODEOWNERS は .github/ と scripts/ を持つ（Ruleset の CODEOWNERS 承認が fork の CI 書き換えを止める前提）', () => {
  const co = readRepoFile('../.github/CODEOWNERS');
  assert.match(co, /^\/\.github\/\s+@/m);
  assert.match(co, /^\/scripts\/\s+@/m);
});

test('語の照合はそのままの文字で（正規表現でなく、日本語の一部でも）', () => {
  assert.equal(containsWord('echo-Foo.Bar の現在', 'foo.bar'), true);
  assert.equal(containsWord('echo-FooXBar', 'foo.bar'), false);
  assert.equal(containsWord(null, 'x'), false);
});

// 本物の GitHub には触れず、all が検査失敗時に public 化しないことを CLI から確かめる。
for (const failure of ['fetch', 'issues', 'gitleaks', 'email', 'audit', 'actions', 'reviews-fail', 'reviews-match']) {
  test(`all は ${failure} の検査で止まり、公開の API を呼ばない`, { skip: process.platform === 'win32' }, () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'echo-publish-'));
    try {
      const mock = path.join(dir, 'mock');
      writeFileSync(mock, `#!/bin/sh
case "$0" in
  */gh)
    case "$*" in
      'issue view'*)
        if [ "$PUBLISH_TEST_FAILURE" = audit ]; then echo '{"state":"OPEN"}'; else echo '{"state":"CLOSED"}'; fi ;;
      'repo view'*) echo '{"nameWithOwner":"test/repo","visibility":"PRIVATE","hasDiscussionsEnabled":true}' ;;
      'repo edit'*) echo mutated > "$PUBLISH_TEST_MUTATED" ;;
      *'/permission'*) echo '{"permission":"admin"}' ;;
      *'/actions/permissions'*) echo '{"enabled":true}' ;;
      'api user'*) echo owner ;;
      *'/issues?'*)
        [ "$PUBLISH_TEST_FAILURE" != issues ] || exit 1
        case "$PUBLISH_TEST_FAILURE" in reviews-*) echo '{"number":7,"pull_request":{}}' ;; esac ;;
      *'/pulls/7/reviews?'*)
        [ "$PUBLISH_TEST_FAILURE" != reviews-fail ] || exit 1
        echo '{"body":"example-denied"}' ;;
      'release '*|'search '*|'pr '*) echo '[]' ;;
    esac ;;
  */git)
    case "$*" in
      *fetch*) [ "$PUBLISH_TEST_FAILURE" != fetch ] || exit 1 ;;
      *'--format=%ae'*) [ "$PUBLISH_TEST_FAILURE" != email ] || echo person@example-denied.test ;;
    esac ;;
  */gitleaks) [ "$PUBLISH_TEST_FAILURE" != gitleaks ] || exit 1 ;;
esac
exit 0
`, { mode: 0o755 });
      for (const tool of ['gh', 'git', 'gitleaks']) symlinkSync(mock, path.join(dir, tool));
      const mutated = path.join(dir, 'mutated');
      const r = spawnSync(process.execPath, [fileURLToPath(new URL('./publish.mjs', import.meta.url)), 'all', '--yes', '--words', 'example-denied'], {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, PUBLISH_TEST_FAILURE: failure, PUBLISH_TEST_MUTATED: mutated },
        timeout: 120000,
      });
      assert.equal(r.status, 1, r.stdout + r.stderr);
      const reason = { fetch: /完全な履歴を取得できない/, issues: /本文を取得できない/, gitleaks: /gitleaks を実行できない/, email: /確認していないメール/, audit: /#561/, actions: /Actions を停止/, 'reviews-fail': /本文を取得できない/, 'reviews-match': /語 1 が残っている/ };
      assert.match(r.stdout + r.stderr, reason[failure]);
      assert.equal((r.stdout + r.stderr).includes('example-denied'), false, '禁止語を出力してはいけない');
      assert.equal(existsSync(mutated), false, 'public 化まで進んではいけない');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('署名と配布トークンを使う plan・build は、正式な回だけ release Environment の承認を待つ', () => {
  const workflow = readRepoFile('../.github/workflows/package.yml');
  const envOf = (job) => {
    const block = workflow.split(/^  (?=\w[\w-]*:$)/m).find((b) => b.startsWith(`${job}:`)) ?? '';
    return [...block.matchAll(/^    environment: (.+)$/gm)].map((m) => m[1]);
  };
  // 正式な回（release への push・draft_release）だけ release を通す。1 つのジョブに 1 行だけ（2 行あるとワークフローごと読めない）
  const plan = envOf('plan');
  assert.equal(plan.length, 1);
  assert.match(plan[0], /refs\/heads\/release/);
  assert.match(plan[0], /inputs\.draft_release/);
  assert.match(plan[0], /'release'/);
  const build = envOf('build');
  assert.equal(build.length, 1);
  assert.match(build[0], /needs\.plan\.outputs\.official == 'true' && 'release'/);
  assert.deepEqual(envOf('publish'), ['release']);
});

test('メールなどの表示は指定した全禁止語をそのままの文字で伏せる', () => {
  assert.equal(maskWords('NAME@Foo.Bar-secret.example', ['foo.bar', 'secret']), 'NAME@***-***.example');
});

test('過去の中身の検索は、マージのときだけ入った語も拾う', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'echo-publish-merge-'));
  try {
    const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.org', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.org', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
    const g = (...args) => {
      const r = spawnSync('git', ['-c', 'init.defaultBranch=main', ...args], { cwd: dir, encoding: 'utf8', env });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    g('init', '-q');
    writeFileSync(path.join(dir, 'a.txt'), 'base\n');
    g('add', '.');
    g('commit', '-q', '-m', 'base');
    g('checkout', '-q', '-b', 'side');
    writeFileSync(path.join(dir, 'b.txt'), 'side\n');
    g('add', '.');
    g('commit', '-q', '-m', 'side');
    g('checkout', '-q', 'main');
    writeFileSync(path.join(dir, 'c.txt'), 'main\n');
    g('add', '.');
    g('commit', '-q', '-m', 'main');
    // どちらの親にも無い語を、マージのコミットでだけ入れる
    g('merge', '-q', '--no-commit', '--no-ff', 'side');
    writeFileSync(path.join(dir, 'a.txt'), 'base\nexample-denied\n');
    g('add', '.');
    g('commit', '-q', '-m', 'merge');
    const merge = g('rev-parse', '--short', 'HEAD');
    const args = pastContentArgs('example-denied');
    // 前提: 既定の -S ではマージを見ない（この検査が無いと見逃す）
    assert.equal(g(...args.filter((a) => !a.startsWith('--diff-merges') && a !== '--no-patch')), '');
    assert.deepEqual([...new Set(g(...args).split('\n').filter(Boolean))], [merge]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('出してはいけない語は語句ごと探す（空白で分けない）。ファイルの # と空行は飛ばす', async () => {
  const { parseWords } = await import('./publish.mjs');
  assert.deepEqual(parseWords('# コメント\nfoo\n\nbaz qux\n  bar  \n'), ['foo', 'baz qux', 'bar']);
  assert.deepEqual(parseWords('a, b c'), ['a', 'b c']);
  assert.deepEqual(parseWords(undefined), []);
});

test('fresh: 作者は「名前 <メール>」、版の下限は古い方の Release の一番大きい v1.2.3', async () => {
  const { authorEnv, versionFloor, FRESH_AUTHOR, flagEmails } = await import('./publish.mjs');
  const env = authorEnv(FRESH_AUTHOR);
  assert.equal(env.GIT_AUTHOR_EMAIL, env.GIT_COMMITTER_EMAIL);
  // 既定の作者は公開の検査で印が付かない
  assert.equal(flagEmails({ [env.GIT_AUTHOR_EMAIL]: 1 })[0].flagged, false);
  assert.throws(() => authorEnv('名前だけ'));
  assert.equal(versionFloor(['v0.2.8', 'v0.2.10', 'v0.2.9', 'dev-20261221-abc', 'ci-main']), '0.2.10');
  assert.equal(versionFloor(['dev-1']), null);
});
