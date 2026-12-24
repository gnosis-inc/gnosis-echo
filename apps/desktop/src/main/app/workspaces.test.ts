// ワークスペース（#577）。サーバーと発行元は偽物の fetch
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WorkspaceService, currentOf, portalFrom, workspacesFrom, type WorkspaceDeps } from './workspaces.ts';

const ENV = {
  display_config: { create_organization_url: 'https://accounts.example.test/create-organization', organization_profile_url: 'https://accounts.example.test/organization' },
  organization_settings: { enabled: true },
};

function setup(o: { token?: string | null; status?: number; items?: unknown; env?: unknown; issuer?: string | null; selected?: string } = {}) {
  const calls: Array<{ url: string; auth?: string }> = [];
  const opened: string[] = [];
  let selected = o.selected;
  const deps: WorkspaceDeps = {
    server: () => 'https://server.example.test/',
    token: async () => (o.token === undefined ? 'tok' : o.token),
    issuer: () => (o.issuer === undefined ? 'https://clerk.example.test/' : o.issuer),
    fetch: async (url, init) => {
      calls.push({ url, auth: init?.headers?.Authorization });
      if (url.endsWith('/v1/environment')) return { ok: true, status: 200, json: async () => o.env ?? ENV };
      const status = o.status ?? 200;
      return { ok: status < 400, status, json: async () => ({ items: o.items ?? [{ id: 'org_a', name: 'A', role: 'admin' }, { id: 'org_b', name: 'B', role: 'member' }] }) };
    },
    selected: () => selected,
    setSelected: (id) => {
      selected = id;
    },
    openExternal: async (url) => {
      opened.push(url);
    },
  };
  return { svc: new WorkspaceService(deps), calls, opened, selected: () => selected };
}

test('所属をサーバーで引き、残した id が無ければ最初の 1 つを今のものにする', async () => {
  const { svc, calls } = setup();
  const s = await svc.status();
  assert.equal(s.signedIn, true);
  assert.deepEqual(s.items.map((w) => w.id), ['org_a', 'org_b']);
  assert.equal(s.current, 'org_a');
  assert.deepEqual(s.portal, { enabled: true, create: ENV.display_config.create_organization_url, manage: ENV.display_config.organization_profile_url });
  const server = calls.find((c) => c.url === 'https://server.example.test/v1/workspaces');
  assert.equal(server?.auth, 'Bearer tok');
  assert.ok(calls.some((c) => c.url === 'https://clerk.example.test/v1/environment' && c.auth === undefined), '発行元にはトークンを送らない');
});

test('選んだワークスペースを残す。所属していない id は受けない', async () => {
  const { svc, selected } = setup();
  assert.equal((await svc.select('org_b')).current, 'org_b');
  assert.equal(selected(), 'org_b');
  assert.equal(await svc.current(), 'org_b');
  await assert.rejects(svc.select('org_x'));
  await assert.rejects(svc.select('../x'));
  assert.equal(selected(), 'org_b');
});

test('外れたワークスペースを残していても、所属の最初の 1 つに戻る', () => {
  assert.equal(currentOf([{ id: 'org_a', name: 'A', role: '' }], 'org_gone'), 'org_a');
  assert.equal(currentOf([], 'org_gone'), null);
});

test('サインインしていなければサーバーに聞かない', async () => {
  const { svc, calls } = setup({ token: null });
  const s = await svc.status();
  assert.deepEqual([s.signedIn, s.items, s.current], [false, [], null]);
  assert.ok(!calls.some((c) => c.url.includes('/v1/workspaces')));
});

test('サーバーの失敗は error に載せ、一覧は空', async () => {
  for (const status of [401, 404, 500]) {
    const s = await setup({ status }).svc.status();
    assert.equal(s.items.length, 0);
    assert.ok(s.error, String(status));
  }
});

test('応答の形が違えば読まない（id の文字を絞る）', () => {
  assert.throws(() => workspacesFrom({}));
  assert.throws(() => workspacesFrom({ items: [{ id: 'a/b', name: 'x', role: 'admin' }] }));
  assert.deepEqual(workspacesFrom({ items: [{ id: 'org_a', name: ' ', role: 1 }] }), [{ id: 'org_a', name: 'org_a', role: '' }]);
});

test('組織が無効なら開かない。https でない URL は使わない', async () => {
  const off = setup({ env: { ...ENV, organization_settings: { enabled: false } } });
  assert.equal((await off.svc.status()).portal?.enabled, false);
  await assert.rejects(off.svc.open('create'));
  assert.deepEqual(off.opened, []);
  assert.deepEqual(portalFrom({ display_config: { create_organization_url: 'http://x.test/c', organization_profile_url: 'javascript:alert(1)' }, organization_settings: { enabled: true } }), { enabled: true });
  assert.equal(portalFrom({ issuer: 'not clerk' }), null);
});

test('作る・管理するは Account Portal を既定のブラウザで開く', async () => {
  const { svc, opened } = setup();
  await svc.open('create');
  await svc.open('manage');
  await assert.rejects(svc.open('delete'));
  assert.deepEqual(opened, [ENV.display_config.create_organization_url, ENV.display_config.organization_profile_url]);
});

test('発行元が無ければ portal は null', async () => {
  assert.equal((await setup({ issuer: null }).svc.status()).portal, null);
});
