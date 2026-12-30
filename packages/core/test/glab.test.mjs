import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { glabEnv, glabHosts, glabHostsFromText, glabHostsFromStatus, glabTokenFromStatus } from '../dist/index.js';

test('glab never inherits generic or CI token/host overrides', () => {
  const input = { PATH: '/usr/bin', HOME: '/test/home', HTTPS_PROXY: 'http://proxy.test', GLAB_CONFIG_DIR: '/test/config', GITLAB_TOKEN: 'unrelated', GITLAB_ACCESS_TOKEN: 'unrelated', OAUTH_TOKEN: 'unrelated', CI_JOB_TOKEN: 'job', GLAB_ENABLE_CI_AUTOLOGIN: 'true', GITLAB_CI: 'true', GITLAB_HOST: 'other.test', GITLAB_API_HOST: 'other.test', CI_SERVER_FQDN: 'other.test', GLAB_API_PROTOCOL: 'http' };
  assert.deepEqual(glabEnv(input), { PATH: input.PATH, HOME: input.HOME, HTTPS_PROXY: input.HTTPS_PROXY, GLAB_CONFIG_DIR: input.GLAB_CONFIG_DIR, NO_COLOR: '1' });
  assert.equal(input.GITLAB_TOKEN, 'unrelated', 'caller environment is unchanged');
});

test('only hosts logged in over HTTPS with their own API endpoint count', () => {
  const hosts = glabHostsFromStatus({
    hosts: [
      { host: 'git.example.test', state: 'success', api_protocol: 'https', api_endpoint: 'https://git.example.test/api/v4/' },
      { host: 'Upper.Example.Test', state: 'success', api_protocol: 'https', api_endpoint: 'https://Upper.Example.Test/api/v4/' },
      { host: 'failed.example.test', state: 'error', api_protocol: 'https', api_endpoint: 'https://failed.example.test/api/v4/' },
      { host: 'plain.example.test', state: 'success', api_protocol: 'http', api_endpoint: 'http://plain.example.test/api/v4/' },
      { host: 'moved.example.test', state: 'success', api_protocol: 'https', api_endpoint: 'https://elsewhere.example.test/api/v4/' },
      { state: 'success', api_protocol: 'https' },
    ],
  });
  assert.deepEqual(hosts, ['git.example.test', 'upper.example.test']);
  assert.deepEqual(glabHostsFromStatus({}), []);
});

test('the token is read from glab status output, keyring or config', () => {
  assert.equal(glabTokenFromStatus('  ✓ Token found in operating system keyring: test-token-value\n'), 'test-token-value');
  assert.equal(glabTokenFromStatus('  ✓ Token found: other-token-value\n'), 'other-token-value');
  assert.equal(glabTokenFromStatus('  x No token found\n'), '');
});

test('glab text status keeps only matching HTTPS logins within each host block', () => {
  const block = (host) => [
    host,
    `  ✓ Logged in to ${host} as user (keyring)`,
    `  ✓ API calls for ${host} are made over https protocol.`,
    `  ✓ REST API Endpoint: https://${host}/api/v4/`,
  ].join('\r\n');
  const status = [
    block('failed.test').replace(/✓ Logged in.*/, 'x API call failed: 401'),
    block('plain.test').replace('https protocol', 'http protocol'),
    block('alias.test').replace('https://alias.test', 'https://other.test'),
    block('wrong.test').replace('to wrong.test', 'to other.test'),
    block('private.test:8443'),
    '  ERROR',
  ].join('\r\n');
  assert.deepEqual(glabHostsFromText(status), ['private.test:8443']);
});

test('glab --all keeps partial results, but a failed single-host check never authorizes a token', { skip: process.platform === 'win32' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'echo-glab-'));
  const path = process.env.PATH;
  t.after(() => {
    process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.PATH = dir;
  writeFileSync(join(dir, 'glab'), `#!/bin/sh
case "$*" in
  *--output*) echo 'Unknown flag: --output.' >&2; exit 1 ;;
  'auth status --all'|'auth status --hostname good.test') ;;
  *) exit 2 ;;
esac
echo 'good.test
  ✓ Logged in to good.test as user
  ✓ API calls for good.test are made over https protocol.
  ✓ REST API Endpoint: https://good.test/api/v4/
bad.test
  x API call failed' >&2
exit 1
`, { mode: 0o700 });
  assert.deepEqual(await glabHosts(), ['good.test']);
  assert.deepEqual(await glabHosts('good.test'), []);
  writeFileSync(join(dir, 'glab'), `#!/bin/sh
echo '{"hosts":[{"host":"good.test","state":"success","api_protocol":"https","api_endpoint":"https://good.test/api/v4/"}]}'
exit 1
`);
  assert.deepEqual(await glabHosts(), ['good.test']);
  assert.deepEqual(await glabHosts('good.test'), []);
});

const textStatus = (host, protocol = 'https', endpoint = host) => `${host}
  ✓ Logged in to ${host} as user (keyring)
  ✓ API calls for ${host} are made over ${protocol} protocol.
  ✓ REST API Endpoint: ${protocol}://${endpoint}/api/v4/
`;

test('旧形式でもログインと同じホストの HTTPS を確認する', () => {
  assert.deepEqual(glabHostsFromText(textStatus('git.example.test')), ['git.example.test']);
  assert.deepEqual(glabHostsFromText(textStatus('git.example.test', 'http')), []);
  assert.deepEqual(glabHostsFromText(textStatus('git.example.test', 'https', 'other.test')), []);
  assert.deepEqual(glabHostsFromText(textStatus('git.example.test').replace('✓ Logged in', 'x Logged in')), []);
  assert.deepEqual(glabHostsFromText(textStatus('git.example.test').replace('to git.example.test as', 'to other.test as')), []);
  assert.deepEqual(glabHostsFromText(''), []);
  assert.deepEqual(glabHostsFromText(textStatus('git.example.test').replace(/.*REST API Endpoint.*\n/, '')), []);
  assert.deepEqual(glabHostsFromText(textStatus('git.example.test').replaceAll('\n', '\r\n')), ['git.example.test']);
  assert.deepEqual(glabHostsFromText(textStatus('first.test') + textStatus('second.test')), ['first.test', 'second.test']);
});

test('JSON 非対応の glab でも指定ホストの資格情報を取得し、別ホストは拒否する', { skip: process.platform === 'win32' }, async (t) => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { glabToken } = await import('../dist/index.js');
  const dir = mkdtempSync(join(tmpdir(), 'echo-old-glab-'));
  const original = process.env.PATH;
  t.after(() => { process.env.PATH = original; rmSync(dir, { recursive: true, force: true }); });
  writeFileSync(join(dir, 'glab'), `#!${process.execPath}
const args = process.argv.slice(2);
if (args.includes('--output')) { process.stderr.write('unknown flag: --output'); process.exit(1); }
process.stderr.write(${JSON.stringify(textStatus('git.example.test'))});
if (args.includes('--show-token')) process.stderr.write('  ✓ Token found in operating system keyring: test-token-value\\n');
`, { mode: 0o700 });
  process.env.PATH = dir;
  assert.equal(await glabToken('git.example.test'), 'test-token-value');
  assert.equal(await glabToken('other.test'), null);
});

test('GitLab の接続の状態: 保存したトークンが無ければ glab のログインで接続済みになり、あればトークンが先', { skip: process.platform === 'win32' }, async (t) => {
  const { connectionStatus, testConnection, useMemoryKeyring } = await import('../dist/index.js');
  const name = 'GNOSIS_ECHO_GITLAB_TOKEN';
  const dir = mkdtempSync(join(tmpdir(), 'echo-glab-status-'));
  const saved = { path: process.env.PATH, token: process.env[name] };
  t.after(() => {
    process.env.PATH = saved.path;
    if (saved.token === undefined) delete process.env[name];
    else process.env[name] = saved.token;
    rmSync(dir, { recursive: true, force: true });
  });
  useMemoryKeyring();
  delete process.env[name];
  process.env.PATH = dir;
  const glab = (state) => writeFileSync(join(dir, 'glab'), `#!/bin/sh
echo '{"hosts":[{"host":"git.example.test","state":"${state}","api_protocol":"https","api_endpoint":"https://git.example.test/api/v4/"}]}'
`, { mode: 0o700 });
  glab('error');
  assert.equal((await connectionStatus('gitlab')).connected, false);
  glab('success');
  const status = await connectionStatus('gitlab');
  assert.deepEqual([status.connected, status.via], [true, 'glab-cli']);
  assert.match(await testConnection('gitlab'), /git\.example\.test/);
  process.env[name] = 'saved-token';
  assert.equal((await connectionStatus('gitlab')).via, 'env');
});

test('答えない glab は期限で止め、待っている側を引き止めない', { skip: process.platform === 'win32' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'echo-slow-glab-'));
  const original = process.env.PATH;
  t.after(() => {
    process.env.PATH = original;
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, 'glab'), `#!/bin/sh
echo $$ > '${join(dir, 'pid')}'
exec /bin/sleep 20
`, { mode: 0o700 });
  process.env.PATH = dir;
  const from = Date.now();
  assert.deepEqual(await glabHosts(undefined, 1_000), []);
  assert.ok(Date.now() - from < 10_000);
  const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});
