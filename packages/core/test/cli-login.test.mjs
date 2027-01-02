// この PC の gh・glab のログインは、使わない設定のあいだは一切使わず、「使う」を出すための有無だけを返す。
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CLI_LOGIN_OFF_ENV, cliLoginAllowed, connectionStatus, connectionToken, glabHosts, glabToken, setCliLoginAllowed } from '../dist/index.js';

test('gh・glab のログインは、使わない設定のあいだは使わない', { skip: process.platform === 'win32' }, async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'echo-cli-login-'));
  const before = { PATH: process.env.PATH, off: process.env[CLI_LOGIN_OFF_ENV] };
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    process.env.PATH = before.PATH;
    if (before.off === undefined) delete process.env[CLI_LOGIN_OFF_ENV];
    else process.env[CLI_LOGIN_OFF_ENV] = before.off;
  });
  const put = (name, body) => {
    writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(path.join(dir, name), 0o755);
  };
  put('gh', 'echo fake-gh-token');
  put('glab', `case "$*" in
  *--show-token*) echo 'Token found: fake-glab-token' ;;
  *) echo '{"hosts":[{"host":"git.example.com","state":"success","api_protocol":"https","api_endpoint":"https://git.example.com/api/v4/"}]}' ;;
esac`);
  process.env.PATH = `${dir}${path.delimiter}${before.PATH}`;
  delete process.env[CLI_LOGIN_OFF_ENV];

  // 何も決めていなければ（CLI・CI）今までどおり
  assert.equal(cliLoginAllowed('github') && cliLoginAllowed('gitlab'), true);
  assert.deepEqual(await glabHosts(), ['git.example.com']);

  setCliLoginAllowed('github', false);
  setCliLoginAllowed('gitlab', false);
  assert.equal(process.env[CLI_LOGIN_OFF_ENV], 'github,gitlab');
  assert.deepEqual(await glabHosts(), []);
  assert.equal(await glabToken('git.example.com'), null);
  if ((await connectionToken('github')) === null) {
    const s = await connectionStatus('github');
    assert.deepEqual([s.connected, s.via, s.cliLogin], [false, null, 'gh']);
    assert.ok(!JSON.stringify(s).includes('fake-gh-token'));
  }
  const lab = await connectionStatus('gitlab');
  if (lab.via === null) assert.deepEqual([lab.connected, lab.cliLogin], [false, 'glab']);

  // 片方だけ使う
  setCliLoginAllowed('github', true);
  assert.equal(process.env[CLI_LOGIN_OFF_ENV], 'gitlab');
  const gh = await connectionToken('github');
  if (gh?.via === 'gh-cli') assert.equal(gh.token, 'fake-gh-token');
  assert.equal(await glabToken('git.example.com'), null);
  setCliLoginAllowed('gitlab', true);
  assert.equal(await glabToken('git.example.com'), 'fake-glab-token');
});
