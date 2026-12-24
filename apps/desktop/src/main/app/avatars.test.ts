import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withAvatarData } from './avatars.ts';

test('顔のアイコン: GitHub の置き場からだけ取り、取れない人は avatar を外す', async () => {
  const asked: string[] = [];
  const f = (async (u: URL, init: RequestInit) => {
    asked.push(u.href);
    assert.equal(init.headers, undefined, 'ログインの情報を送らない');
    return u.pathname === '/svg'
      ? new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } })
      : new Response(new Uint8Array([1, 2]), { headers: { 'content-type': 'image/png' } });
  }) as unknown as typeof fetch;
  const at = 'https://avatars.githubusercontent.com';
  const got = await withAvatarData([{ login: 'a', avatar: `${at}/u/1` }, { login: 'b', avatar: 'https://evil.example/u/1' }, { login: 'c', avatar: `${at}/svg` }, { login: 'd' }], f);
  assert.deepEqual(got, [{ login: 'a', avatar: 'data:image/png;base64,AQI=' }, { login: 'b' }, { login: 'c' }, { login: 'd' }]);
  assert.deepEqual(asked, [`${at}/u/1`, `${at}/svg`]);
});
