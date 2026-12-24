import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Project, sessionKeys } from '@gnosis-echo/core';
const exec = promisify(execFile);
const bin = fileURLToPath(new URL('../dist/bin.js', import.meta.url));

test('accounts logout: ログイン状態だけ消し、アカウントは残す。無いアカウントは止める', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-accounts-cli-'));
  const sessions = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-accounts-sessions-'));
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(sessions, { recursive: true, force: true }); });
  new Project(root).writeConfig({ name: 'accounts test', baseUrl: 'http://localhost:3000', accounts: [{ id: 'member', label: '一般' }] });
  const env = { ...process.env, GNOSIS_ECHO_LANG: 'ja', GNOSIS_ECHO_SESSIONS_DIR: sessions };
  const cli = (...args) => exec(process.execPath, [bin, '--project', root, 'accounts', ...args], { env });
  const listed = async () => JSON.parse((await cli('--json')).stdout).accounts;
  const file = path.join(sessions, sessionKeys(root).key, 'member.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"cookies":[],"origins":[]}');
  assert.equal((await listed())[0].saved, true);
  const rows = JSON.parse((await cli('logout', 'member', '--json')).stdout).accounts;
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(rows.map((a) => [a.id, a.saved]), [['member', false]]);
  await assert.rejects(cli('logout', 'nobody'), (e) => { assert.equal(e.code, 2); assert.match(e.stderr, /nobody/); return true; });
});
