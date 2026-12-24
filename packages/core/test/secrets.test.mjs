// テスト資産（信頼できない入力）から、この PC の秘密に届かないことのテスト。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  Step,
  hasSecret,
  resolveInternalSecret,
  resolveSecret,
  resolveSecretFor,
  secretNameProblem,
  tokenServiceFor,
} from '../dist/index.js';
import { sanitize, within } from '../dist/refs-remote.js';

// キーチェーンに同じ名前が入っていることはまず無い、このテストだけの名前
const NAME = `ECHO_TEST_${process.pid}_${Date.now()}`;

const withEnv = (vars, fn) => {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
};

test('resolveSecret: 同名の環境変数は見ない。GNOSIS_ECHO_SECRET_<名前> だけを見る', () => {
  withEnv({ [NAME]: 'same-name-value' }, () => {
    assert.equal(resolveSecret(NAME), null);
    assert.equal(hasSecret(NAME), null);
  });
  withEnv({ [`GNOSIS_ECHO_SECRET_${NAME}`]: 'prefixed-value' }, () => {
    const r = resolveSecret(NAME);
    assert.ok(r?.value === 'prefixed-value');
    assert.equal(r?.source, 'env');
    assert.equal(hasSecret(NAME), 'env');
  });
});

test('resolveSecret: ツール自身の秘密（接続トークン等）は引けない', () => {
  // 実在の接続名は使わない（この PC のキーチェーンに本物のトークンが入っていることがある）。
  // 値の比較は真偽で行い、失敗しても値が出力に出ないようにする
  const internal = `GNOSIS_ECHO_TEST_${process.pid}_${Date.now()}`;
  withEnv({ [internal]: 'dummy-internal' }, () => {
    assert.throws(() => resolveSecret(internal), /予約/);
    // 大文字小文字を変えても同じ（Windows は区別しない）
    assert.throws(() => resolveSecret(internal.toLowerCase()), /予約/);
    // 一覧表示は落とさずに「未登録」として返す
    assert.equal(hasSecret(internal), null);
    // 接続の側（コード内の定数だけが使う口）からは読める
    assert.ok(resolveInternalSecret(internal)?.value === 'dummy-internal');
  });
  assert.throws(() => resolveInternalSecret('AWS_SECRET_ACCESS_KEY'), /GNOSIS_ECHO_/);
});

test('secretNameProblem: 使える名前と使えない名前', () => {
  assert.equal(secretNameProblem('EXAMPLE_PASSWORD'), null);
  assert.equal(secretNameProblem('example.password-2'), null);
  assert.match(secretNameProblem('a b'), /使えません/);
  assert.match(secretNameProblem('../x'), /使えません/);
  assert.match(secretNameProblem('GNOSIS_ECHO_SECRET_X'), /予約/);
});

test('Step: valueFrom に予約名・不正な名前を書いたテストは読み込めない', () => {
  const fill = (valueFrom) => ({ action: 'fill', describe: '入力', role: 'textbox', name: 'p', valueFrom });
  assert.equal(Step.safeParse(fill('EXAMPLE_PASSWORD')).success, true);
  assert.equal(Step.safeParse(fill('GNOSIS_ECHO_GITLAB_TOKEN')).success, false);
  assert.equal(Step.safeParse(fill('gnosis_echo_notion_token')).success, false);
  assert.equal(Step.safeParse(fill('A B')).success, false);
});

test('tokenServiceFor: 保存済みトークンを付けるのは完全一致のホストだけ', () => {
  assert.equal(tokenServiceFor('https://github.com/o/r.git'), 'github');
  assert.equal(tokenServiceFor('https://gitlab.com/o/r.git'), 'gitlab');
  // ホスト名に含むだけ・サブドメイン・似た名前には付けない
  assert.equal(tokenServiceFor('https://gitlab.evil.example/o/r.git'), null);
  assert.equal(tokenServiceFor('https://github.com.evil.example/o/r.git'), null);
  assert.equal(tokenServiceFor('https://evil.example/github.com/r.git'), null);
  // 平文・ssh・壊れた URL にも付けない
  assert.equal(tokenServiceFor('http://github.com/o/r.git'), null);
  assert.equal(tokenServiceFor('ssh://git@github.com/o/r.git'), null);
  assert.equal(tokenServiceFor('not a url'), null);
});

test('tokenServiceFor: 自前ホストの GitLab は、この PC で明示したものだけ', () => {
  assert.equal(tokenServiceFor('https://gitlab.example.co.jp/o/r.git'), null);
  withEnv({ GNOSIS_ECHO_GITLAB_HOST: 'GitLab.example.co.jp' }, () => {
    assert.equal(tokenServiceFor('https://gitlab.example.co.jp/o/r.git'), 'gitlab');
    assert.equal(tokenServiceFor('https://gitlab.example.co.jp.evil.example/o/r.git'), null);
  });
});

test('sanitize / within: リモートの名前でキャッシュの外に書かせない', () => {
  assert.equal(sanitize('..'), 'untitled');
  assert.equal(sanitize('.'), 'untitled');
  assert.equal(sanitize(''), 'untitled');
  assert.equal(sanitize('../../etc/passwd'), '..-..-etc-passwd');
  assert.equal(sanitize('a\u0000b\nc'), 'a-b-c');
  assert.equal(sanitize('設計メモ v2'), '設計メモ v2');

  const root = path.resolve('/tmp/echo-cache/ref');
  assert.equal(within(root, path.join(root, 'a', 'b.md')), path.join(root, 'a', 'b.md'));
  assert.throws(() => within(root, path.join(root, '..', 'x.md')), /キャッシュの外/);
  assert.throws(() => within(root, '/etc/passwd'), /キャッシュの外/);
});

test('resolveSecretFor: 使えるページ（GNOSIS_ECHO_ORIGINS_<名前>）にだけ値を返す。決まっていなければどこにも入れない', () => {
  withEnv({ [`GNOSIS_ECHO_SECRET_${NAME}`]: 'v' }, () => {
    assert.throws(() => resolveSecretFor(NAME, 'https://app.example.com'), /使えるページが決まっていない/);
    withEnv({ [`GNOSIS_ECHO_ORIGINS_${NAME}`]: 'https://app.example.com/login, http://localhost:3000' }, () => {
      assert.equal(resolveSecretFor(NAME, 'https://app.example.com')?.value, 'v');
      assert.equal(resolveSecretFor(NAME, 'http://localhost:3000')?.value, 'v');
      assert.throws(() => resolveSecretFor(NAME, 'https://evil.example.net'), /このページ（https:\/\/evil\.example\.net）では使えません/);
      assert.throws(() => resolveSecretFor(NAME, 'null'), /では使えません/);
    });
  });
  assert.equal(resolveSecretFor(NAME, 'https://app.example.com'), null);
});
