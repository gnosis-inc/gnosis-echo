// 利用規約への同意（アプリの初回起動と同じ userData/onboarding.json）。同意が無いと対象に触るコマンドは動かない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/bin.js');
// 出力の日本語を見るので、端末のロケールに関わらず日本語で走らせる
process.env.GNOSIS_ECHO_LANG = 'ja';

test('同意が無いと run は止まり、accept-terms --yes の後は止まらない', () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cli-terms-'));
  const cli = (...args) =>
    spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env: { ...process.env, GNOSIS_ECHO_USER_DATA: userData } });

  const blocked = cli('run', '--project', path.join(userData, 'none'));
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /利用規約への同意がまだです/);

  // --yes が無ければ本文の場所を出すだけで記録しない
  assert.match(cli('accept-terms').stdout, /gnosis-echo\.com\/terms/);
  assert.equal(fs.existsSync(path.join(userData, 'onboarding.json')), false);

  assert.equal(cli('accept-terms', '--yes').status, 0);
  const saved = JSON.parse(fs.readFileSync(path.join(userData, 'onboarding.json'), 'utf8'));
  assert.equal(saved.terms.via, 'cli');
  assert.equal(saved.terms.pledge, true);

  const after = cli('run', '--project', path.join(userData, 'none'));
  assert.doesNotMatch(after.stderr, /利用規約への同意がまだです/);
});
