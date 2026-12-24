import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { repoFetch } from './repo-fetch.ts';

test('プロキシが無ければ net.fetch に、proxy を混ぜずに渡す', async () => {
  const calls: Array<[string, unknown]> = [];
  const f = repoFetch(async (url, init) => {
    calls.push([url, init]);
    return { ok: true, status: 200, json: async () => [] };
  });
  await f('https://git.example.test/api/v4/projects', { headers: { 'PRIVATE-TOKEN': 'test-token-value' }, redirect: 'error' });
  assert.deepEqual(calls, [['https://git.example.test/api/v4/projects', { headers: { 'PRIVATE-TOKEN': 'test-token-value' }, redirect: 'error' }]]);
});

test('glab のプロキシがあれば、net.fetch を使わずそのプロキシ経由で送る', async (t) => {
  const tunnels: string[] = [];
  const proxy = http.createServer();
  proxy.on('connect', (req, socket) => {
    tunnels.push(req.url ?? '');
    socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  t.after(() => proxy.close());
  let direct = 0;
  const f = repoFetch(async () => {
    direct++;
    return { ok: true, status: 200, json: async () => [] };
  });
  const port = (proxy.address() as AddressInfo).port;
  await assert.rejects(f('https://git.example.test/api/v4/projects', { headers: { 'PRIVATE-TOKEN': 'test-token-value' }, redirect: 'error', proxy: `http://127.0.0.1:${port}` }));
  assert.equal(direct, 0);
  assert.deepEqual(tunnels, ['git.example.test:443']);
});
