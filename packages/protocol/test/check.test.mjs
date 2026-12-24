import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { checkServer, validName, validTag, runRequestProblem, runTokenInputProblem, runResultProblem, vaultTokenInputProblem, vaultTokenAllows, DISCOVERY_PATH, PROTOCOL_VERSION, RUN_TOKEN_PREFIX, VAULT_TOKEN_PREFIX } from '../dist/index.js';

// 約束ごとどおりの最小のサーバー（メモリに置く）。break で 1 か所だけ壊せる
function referenceServer(brk = {}) {
  const users = { 'tok-a': 'user_a', 'tok-b': 'user_b', 'tok-m': 'user_m' };
  // ワークスペース → 所属（sub → role）。user_b はどこにも所属していない
  const memberships = { 'ws-a': { name: 'Team', members: { user_a: 'admin', user_m: 'member' } } };
  const deletions = []; // 消した跡 { ws, seq, name, size, by, deletedBy, deletedAt, reason }
  const projects = { 'proj-a': 'user_a', 'proj-off': 'user_a' }; // プロジェクト → 持ち主。proj-off はサーバーで回せない（契約）
  const blobs = new Map(); // `${sub}/${name}` → { data, generation, updated }
  const runTokens = new Map(); // id → { token, project, label, limitPerHour, createdAt, used: [時刻] }
  const runs = new Map(); // id → RunStatus
  const vaultTokens = new Map(); // id → { token, sub, device, label, createdAt }
  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };
  const readJson = async (req) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return undefined;
    }
  };
  const features = [...(brk.noBlobs ? [] : ['blobs']), ...(brk.noWorkspaces ? [] : ['workspaces', 'workspace-blobs']), ...(brk.noWebhook ? [] : ['webhook']), ...(brk.noVault ? [] : ['vault-tokens'])];
  return createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === DISCOVERY_PATH) return send(res, 200, { protocol: PROTOCOL_VERSION, features });
    if (url.pathname === '/health') return send(res, 200, { ok: true });
    const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];

    if (url.pathname.startsWith('/v1/runs/') && req.method === 'GET') {
      if (brk.hangAll) return;
      if (brk.hangBodyAll) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.write('{');
        return;
      }
    }

    // 実行トークンで来るもの（テストを始める・自分が始めた実行を読む）
    if (bearer?.startsWith(RUN_TOKEN_PREFIX) || brk.runTokenEverywhere) {
      const rt = [...runTokens.values()].find((t) => t.token === bearer);
      if (!rt && !brk.runTokenEverywhere) return send(res, 401, { error: 'unauthorized' });
      if (url.pathname === '/v1/runs' && req.method === 'POST') {
        const body = await readJson(req);
        const problem = brk.acceptAnything ? null : runRequestProblem(body);
        const now = Date.now();
        rt.used = rt.used.filter((t) => now - t < 3600_000);
        const over = rt.used.length >= rt.limitPerHour && !brk.noLimit;
        if (rt.project === 'proj-off' && !brk.noPlanCheck) return send(res, 403, { error: 'not_available' }); // 契約で回せない（始めるたびに確かめる）
        if (over && (!problem || brk.countRejected)) return send(res, 429, { error: 'rate_limited' }, { 'retry-after': String(Math.ceil((rt.used[0] + 3600_000 - now) / 1000)) });
        if (problem) {
          if (brk.countRejected) rt.used.push(now); // 約束違反: 400 で断った依頼も数える
          return send(res, 400, { error: 'bad_request', detail: problem });
        }
        rt.used.push(now);
        const id = randomBytes(8).toString('hex');
        const run = { id, project: rt.project, token: rt.id, state: 'queued', trigger: 'webhook', host: { kind: 'server' }, definition: { commit: body.commit, branch: body.branch }, label: body.label, createdAt: new Date(now).toISOString(), records: [] };
        runs.set(id, run);
        // 本物と同じく、始めた時点では queued。少し後に終わる（stuck なら終わらない）
        if (!brk.stuck) {
          setTimeout(() => {
            run.finishedAt = new Date().toISOString();
            if (brk.inconsistent) Object.assign(run, { state: 'finished', result: 'passed', records: [{ test: 'x', testTitle: 'x', status: 'skipped' }] });
            else Object.assign(run, { state: 'rejected', reason: 'no_tests', result: brk.noResult ? undefined : 'failed' });
          }, 50);
        }
        return send(res, 202, { id, state: 'queued' });
      }
      if (url.pathname.startsWith('/v1/runs/') && req.method === 'GET') {
        const run = runs.get(url.pathname.slice('/v1/runs/'.length));
        if (!run || run.token !== rt?.id) return send(res, 404, { error: 'not_found' });
        if (brk.hangBody) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.write('{');
          return;
        }
        if (brk.hang) return; // 返事を返さない（約束違反）
        const { token: _t, ...body } = run;
        if (brk.nullRecord) Object.assign(body, { state: 'finished', result: 'passed', records: [null] });
        if (brk.badDefinition) body.definition = brk.badDefinition;
        return send(res, 200, body);
      }
      if (brk.runTokenReadsBlobs && url.pathname.startsWith('/v1/blobs')) return send(res, 200, { items: [] }); // 約束違反
      return send(res, 401, { error: 'unauthorized' });
    }

    // 共有を読むトークン（vault/ の下の GET だけ）
    let vaultSub;
    if (bearer?.startsWith(VAULT_TOKEN_PREFIX)) {
      const vt = [...vaultTokens.values()].find((t) => t.token === bearer);
      if (!vt) return send(res, 401, { error: 'unauthorized' });
      const ok = brk.vaultEverywhere ? url.pathname.startsWith('/v1/blobs') : vaultTokenAllows(req.method, url.pathname, url.searchParams.get('prefix'), vt.box);
      if (!ok) return send(res, 401, { error: 'unauthorized' });
      vaultSub = vt.sub;
    }

    const sub = vaultSub ?? users[bearer] ?? (brk.noTokenAuth && url.pathname === '/v1/run-tokens' && req.method === 'POST' ? 'user_a' : undefined);
    if (!sub) return send(res, 401, { error: 'unauthorized' });
    if (url.pathname === '/v1/me') return send(res, 200, { sub });
    if (url.pathname === '/v1/vault-tokens' && req.method === 'POST') {
      const body = await readJson(req);
      const problem = vaultTokenInputProblem(body);
      if (problem) return send(res, 400, { error: 'bad_request', detail: problem });
      const id = randomBytes(6).toString('hex');
      const t = { id, token: `${VAULT_TOKEN_PREFIX}${randomBytes(24).toString('base64url')}`, sub, box: body.box, label: body.label, createdAt: new Date().toISOString() };
      vaultTokens.set(id, t);
      const { sub: _s, ...pub } = t;
      return send(res, 201, pub);
    }
    if (url.pathname === '/v1/vault-tokens' && req.method === 'GET') {
      return send(res, 200, { items: [...vaultTokens.values()].filter((t) => t.sub === sub).map(({ token: _t, sub: _s, ...pub }) => pub) });
    }
    if (url.pathname.startsWith('/v1/vault-tokens/') && req.method === 'DELETE') {
      const t = vaultTokens.get(url.pathname.slice('/v1/vault-tokens/'.length));
      if (!t || t.sub !== sub) return send(res, 404, { error: 'not_found' });
      if (!brk.vaultNoRevoke) vaultTokens.delete(t.id);
      res.writeHead(204).end();
      return;
    }
    if (url.pathname === '/v1/run-tokens' && req.method === 'POST') {
      const body = await readJson(req);
      const problem = runTokenInputProblem(body);
      if (problem) return send(res, 400, { error: 'bad_request', detail: problem });
      if (projects[body.project] !== sub) return send(res, 404, { error: 'not_found' });
      const id = randomBytes(6).toString('hex');
      const t = { id, token: `${brk.badPrefix ? 'tok_' : RUN_TOKEN_PREFIX}${randomBytes(24).toString('base64url')}`, project: body.project, label: body.label, limitPerHour: body.limitPerHour ?? 10, createdAt: new Date().toISOString(), used: [] };
      runTokens.set(id, t);
      const { used: _u, ...pub } = t;
      // created200: 作ったのに 201 でなく 200 を返す（約束違反）。'normal'（サインインして proj-a）・'noAuth'（サインイン無し）・'off'（回せないプロジェクト）で選ぶ
      const kind = !users[bearer] ? 'noAuth' : body.project === 'proj-off' ? 'off' : 'normal';
      return send(res, brk.created200?.includes(kind) ? 200 : 201, pub);
    }
    if (url.pathname === '/v1/run-tokens' && req.method === 'GET') {
      const project = url.searchParams.get('project');
      const items = [...runTokens.values()].filter((t) => projects[t.project] === sub && (!project || t.project === project)).map(({ token: _t, used: _u, ...pub }) => (brk.leakToken ? { ...pub, token: _t } : pub));
      return send(res, 200, { items });
    }
    if (url.pathname.startsWith('/v1/run-tokens/') && req.method === 'DELETE') {
      const t = runTokens.get(url.pathname.slice('/v1/run-tokens/'.length));
      if (!t || projects[t.project] !== sub) return send(res, 404, { error: 'not_found' });
      if (!brk.noRevoke) runTokens.delete(t.id);
      res.writeHead(204).end();
      return;
    }
    if (url.pathname.startsWith('/v1/runs/') && req.method === 'GET') {
      const run = runs.get(url.pathname.slice('/v1/runs/'.length));
      if (!run || projects[run.project] !== sub) return send(res, 404, { error: 'not_found' });
      const { token: _t, ...body } = run;
      return send(res, 200, body);
    }
    if (url.pathname === '/v1/usage') {
      const mine = [...blobs].filter(([k]) => k.startsWith(`${sub}/`));
      return send(res, 200, { bytes: mine.reduce((n, [, v]) => n + v.data.length, 0), limit: 0, objects: mine.length, maxObjects: 0 });
    }
    if (url.pathname === '/v1/workspaces' && req.method === 'GET') {
      return send(res, 200, { items: Object.entries(memberships).flatMap(([id, ws]) => (ws.members[sub] ? [{ id, name: ws.name, role: ws.members[sub] }] : [])) });
    }
    // ワークスペースの箱（所属していなければ何でも 404）
    const wsm = /^\/v1\/workspaces\/([^/]+)(\/.*)$/.exec(url.pathname);
    if (wsm) {
      const ws = memberships[wsm[1]];
      const role = ws?.members[sub];
      if (!role && !brk.wsLeak) return send(res, 404, { error: 'not_found' });
      const rest = wsm[2];
      const root = `ws:${wsm[1]}/`;
      if (rest === '/usage' && req.method === 'GET') {
        const mine = [...blobs].filter(([k]) => k.startsWith(root));
        const u = { bytes: mine.reduce((n, [, v]) => n + v.data.length, 0), limit: 1 << 20, objects: mine.length, contract: brk.noContract ? 'none' : 'active', plan: 'team', evidenceDays: 30 };
        if (brk.wsUsageNoContract) delete u.contract;
        return send(res, 200, u);
      }
      if (rest === '/deletions' && req.method === 'GET') {
        const prefix = (url.searchParams.get('prefix') ?? '').replace(/\/$/, '');
        const after = url.searchParams.get('after') ?? '';
        return send(res, 200, { items: deletions.filter((d) => d.ws === wsm[1] && (!prefix || d.name.startsWith(`${prefix}/`)) && d.seq > after).map(({ ws: _w, ...d }) => d) });
      }
      if (rest === '/blobs' || rest.startsWith('/blobs/')) return box(req, res, url, root, rest.slice('/blobs'.length), { sub, role: role ?? 'member', ws: wsm[1] });
      return send(res, 404, { error: 'not_found' });
    }
    if (url.pathname === '/v1/blobs' || url.pathname.startsWith('/v1/blobs/')) return box(req, res, url, `${sub}/`, url.pathname.slice('/v1/blobs'.length), null);
    send(res, 404, { error: 'not_found' });
  });

  // 箱の出し入れ。ユーザーの箱（ws が null）とワークスペースの箱で同じ。ワークスペースの箱は追記だけ・消すのは書いた本人か管理者
  async function box(req, res, url, root, rest, ws) {
    if (rest === '') {
      const prefix = `${root}${url.searchParams.get('prefix') ?? ''}/`;
      const after = url.searchParams.get('after');
      const items = [...blobs].filter(([k]) => k.startsWith(prefix) && (!after || k > `${root}${after}` || brk.ignoreAfter)).sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => ({ name: k.slice(root.length), generation: v.generation, size: v.data.length, updated: v.updated, ...(ws && !brk.wsNoBy ? { by: v.by } : {}) }));
      return send(res, 200, { items });
    }
    const name = decodeURIComponent(rest.slice(1));
    if (!validName(name)) return send(res, 400, { error: 'bad_name' });
    const key = `${root}${name}`;
    const cur = blobs.get(key);
    const ifMatch = /^"(\d+)"$/.exec(req.headers['if-match'] ?? '')?.[1];
    const create = req.headers['if-none-match'] === '*';
    if (req.method === 'GET') {
      if (!cur) return send(res, 404, { error: 'not_found' });
      res.writeHead(200, { etag: `"${cur.generation}"` });
      return res.end(cur.data);
    }
    if (req.method === 'PUT') {
      if (!ifMatch && !create && !brk.noPrecondition) return send(res, 428, { error: 'precondition_required' });
      if (ws && ifMatch && !brk.wsOverwrite) return send(res, 403, { error: 'forbidden', detail: 'append_only' });
      if (ws && brk.noContract) return send(res, 403, { error: 'not_available', detail: 'no_contract' });
      if ((create && cur && !brk.overwrite) || (ifMatch && ifMatch !== cur?.generation)) return send(res, 412, { error: 'conflict' });
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const generation = String(Number(cur?.generation ?? 0) + 1);
      blobs.set(key, { data: Buffer.concat(chunks), generation, updated: new Date().toISOString(), by: ws?.sub });
      return send(res, 200, { generation }, { etag: `"${generation}"` });
    }
    if (req.method === 'DELETE') {
      if (!ifMatch) return send(res, 428, { error: 'precondition_required' });
      const reason = url.searchParams.get('reason') ?? 'deleted';
      if (ws && !['deleted', 'quota'].includes(reason) && !brk.anyReason) return send(res, 400, { error: 'bad_request', detail: 'reason must be deleted or quota' });
      if (!cur) return send(res, 404, { error: 'not_found' });
      if (ifMatch !== cur.generation) return send(res, 412, { error: 'conflict' });
      if (ws && cur.by !== ws.sub && ws.role !== 'admin' && !brk.wsAnyDelete) return send(res, 403, { error: 'forbidden', detail: 'not_writer' });
      blobs.delete(key);
      if (ws && !brk.noDeletionTrail) deletions.push({ ws: ws.ws, seq: String(deletions.length + 1).padStart(20, '0'), name, size: cur.data.length, by: cur.by, deletedBy: ws.sub, deletedAt: new Date().toISOString(), reason });
      res.writeHead(204).end();
      return;
    }
    send(res, 405, { error: 'method_not_allowed' });
  }
}

async function check(brk, opts = {}) {
  const server = referenceServer(brk);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    return await checkServer({ url: `http://127.0.0.1:${server.address().port}/`, token: 'tok-a', waitMs: 2000, ...opts });
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

test('約束ごとどおりのサーバーは全部通り、後片付けもする', async () => {
  const results = await check({}, { otherToken: 'tok-b', project: 'proj-a', unavailableProject: 'proj-off', workspace: 'ws-a', memberToken: 'tok-m' });
  assert.deepEqual(results.filter((r) => !r.ok), []);
  for (const id of ['list.after', 'usage', 'workspaces.list', 'workspaces.isolation', 'workspace.put.create', 'workspace.put.appendOnly', 'workspace.list', 'workspace.list.after', 'workspace.usage', 'workspace.isolation', 'workspace.delete.reason', 'workspace.delete.notWriter', 'workspace.delete.ownByMember', 'workspace.delete', 'workspace.delete.quota', 'workspace.deletions', 'workspace.deletions.after']) {
    assert.ok(results.find((r) => r.id === id && r.ok && !r.skipped), id);
  }
  assert.ok(results.find((r) => r.id === 'isolation' && !r.skipped));
  assert.ok(results.some((r) => r.id === 'delete' && r.ok));
  for (const id of ['webhook.run.isolation', 'webhook.token.blobs', 'webhook.unavailable']) assert.ok(results.find((r) => r.id === id && !r.skipped), id);
  assert.ok(results.some((r) => r.id === 'webhook.token.revoke' && r.ok));
  assert.match(results.find((r) => r.id === 'webhook.run.status').detail, /state rejected（no_tests）・result failed/);
});

test('workspace-blobs: 後片付けで自分とメンバーが書いたものを残さない', async () => {
  const server = referenceServer({});
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const results = await checkServer({ url, token: 'tok-a', otherToken: 'tok-b', workspace: 'ws-a', memberToken: 'tok-m' });
    assert.deepEqual(results.filter((r) => !r.ok), []);
    const list = await (await fetch(`${url}/v1/workspaces/ws-a/blobs?prefix=echo-check`, { headers: { authorization: 'Bearer tok-a' } })).json();
    assert.deepEqual(list.items, []);
    const usage = await (await fetch(`${url}/v1/usage`, { headers: { authorization: 'Bearer tok-a' } })).json();
    assert.equal(usage.objects, 0);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('workspace-blobs: workspace が無ければ出し入れは飛ばし、申告しないサーバーも通る', async () => {
  const noWorkspace = await check({}, { otherToken: 'tok-b' });
  assert.deepEqual(noWorkspace.filter((r) => !r.ok), []);
  assert.ok(noWorkspace.find((r) => r.id === 'workspace-blobs' && r.skipped));
  assert.ok(noWorkspace.find((r) => r.id === 'workspaces.list' && r.ok && !r.skipped));
  const noFeature = await check({ noWorkspaces: true }, { workspace: 'ws-a' });
  assert.deepEqual(noFeature.filter((r) => !r.ok), []);
  assert.ok(noFeature.find((r) => r.id === 'workspaces' && r.skipped));
  assert.ok(noFeature.find((r) => r.id === 'workspace-blobs' && r.skipped));
});

test('workspace-blobs: メンバーのトークンが無ければ、他人のものを消せないかは飛ばす', async () => {
  const results = await check({}, { workspace: 'ws-a' });
  assert.deepEqual(results.filter((r) => !r.ok), []);
  assert.ok(results.find((r) => r.id === 'workspace.delete.notWriter' && r.skipped));
  // codeReview.memberToken が同じワークスペースのものなら、それを使う
  const viaCodeReview = await check({}, { workspace: 'ws-a', codeReview: { workspace: 'ws-a', memberToken: 'tok-m' } });
  assert.ok(viaCodeReview.find((r) => r.id === 'workspace.delete.notWriter' && r.ok && !r.skipped));
});

for (const [brk, failed] of [
  [{ wsOverwrite: true }, ['workspace.put.appendOnly']],
  [{ wsAnyDelete: true }, ['workspace.delete.notWriter']],
  [{ wsNoBy: true }, ['workspace.list']],
  [{ wsLeak: true }, ['workspace.isolation']],
  [{ noDeletionTrail: true }, ['workspace.deletions']],
  [{ anyReason: true }, ['workspace.delete.reason']],
  [{ wsUsageNoContract: true }, ['workspace.usage']],
  [{ ignoreAfter: true }, ['list.after', 'workspace.list.after']],
]) {
  test(`workspace-blobs: 約束と違うサーバー（${Object.keys(brk)[0]}）は落ちる`, async () => {
    const results = await check(brk, { otherToken: 'tok-b', workspace: 'ws-a', memberToken: 'tok-m' });
    // 最初に落ちるのはその約束の検査（消せてしまった・書き換えられてしまったものは、後の検査にも響いてよい）
    assert.deepEqual(results.filter((r) => !r.ok).map((r) => r.id).slice(0, failed.length), failed);
  });
}

test('workspace-blobs: 契約の無いワークスペースでは作れず、理由を出す', async () => {
  const bad = (await check({ noContract: true }, { workspace: 'ws-a', memberToken: 'tok-m' })).filter((r) => !r.ok);
  assert.deepEqual(bad.map((r) => r.id), ['workspace.put.create']);
  assert.match(bad[0].detail, /no_contract/);
});

test('webhook: project が無ければ飛ばす・申告しないサーバーも通る', async () => {
  const noProject = await check({});
  assert.ok(noProject.find((r) => r.id === 'webhook' && r.skipped));
  const noWebhook = await check({ noWebhook: true }, { project: 'proj-a' });
  assert.deepEqual(noWebhook.filter((r) => !r.ok), []);
  assert.ok(noWebhook.find((r) => r.id === 'webhook' && r.skipped));
});

test('webhook: 400 で断った依頼を回数に数えるサーバーは落ちる', async () => {
  const bad = (await check({ countRejected: true }, { project: 'proj-a' })).filter((r) => !r.ok).map((r) => r.id);
  assert.ok(bad.includes('webhook.run.start'), bad.join(', '));
});

test('webhook: 終わった実行に全体の判定が無いサーバーは落ちる', async () => {
  const bad = (await check({ noResult: true }, { project: 'proj-a' })).filter((r) => !r.ok).map((r) => r.id);
  assert.deepEqual(bad, ['webhook.run.status']);
});

test('webhook: 全体の判定が記録と合わないサーバー（全部 skipped なのに passed）は落ちる', async () => {
  const bad = (await check({ inconsistent: true }, { project: 'proj-a' })).filter((r) => !r.ok);
  assert.deepEqual(bad.map((r) => r.id), ['webhook.run.status']);
  assert.match(bad[0].detail, /expected incomplete/);
});

test('webhook: 時間内に終わらない実行は合格にしない', async () => {
  const bad = (await check({ stuck: true }, { project: 'proj-a', waitMs: 300 })).filter((r) => !r.ok);
  assert.deepEqual(bad.map((r) => r.id), ['webhook.run.status']);
  assert.match(bad[0].detail, /時間内に終わらない/);
});

for (const failure of ['hang', 'hangBody']) {
  test(`webhook: ${failure} でも waitMs で打ち切り、後の検査も続ける`, async () => {
    const t0 = Date.now();
    const results = await check({ [failure]: true }, { project: 'proj-a', waitMs: 300 });
    assert.ok(Date.now() - t0 < 3000);
    const bad = results.filter((r) => !r.ok);
    assert.deepEqual(bad.map((r) => r.id), ['webhook.run.status']);
    assert.match(bad[0].detail, /応答なし/);
    assert.ok(results.some((r) => r.id === 'webhook.token.revoke' && r.ok));
  });
}

for (const failure of ['hangAll', 'hangBodyAll']) {
  test(`webhook: 全認証経路で ${failure} でも検査結果を返し、トークンを取り消す`, async () => {
    const results = await check({ [failure]: true }, { project: 'proj-a', otherToken: 'tok-b', waitMs: 100 });
    assert.deepEqual(results.filter((r) => !r.ok).map((r) => r.id), ['webhook.run.status', 'webhook.run.status.user', 'webhook.run.isolation']);
    assert.ok(results.some((r) => r.id === 'webhook.token.revoke' && r.ok));
  });
}

test('webhook: 認証無しで誤発行されたトークンも取り消す', async () => {
  const server = referenceServer({ noTokenAuth: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const results = await checkServer({ url, token: 'tok-a', project: 'proj-a' });
    assert.deepEqual(results.filter((r) => !r.ok).map((r) => r.id), ['webhook.token.auth']);
    const list = await fetch(`${url}/v1/run-tokens`, { headers: { authorization: 'Bearer tok-a' } });
    assert.deepEqual((await list.json()).items, []);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('webhook: definition が配列や文字列以外の版を含むと不適合になる', async () => {
  for (const badDefinition of [[], { commit: 123 }, { branch: [] }]) {
    const bad = (await check({ badDefinition }, { project: 'proj-a' })).filter((r) => !r.ok);
    assert.deepEqual(bad.map((r) => r.id), ['webhook.run.status']);
  }
});

test('webhook: 記録に null や test の無いものが混ざるサーバーは、例外でなく不適合として落ちる', async () => {
  const bad = (await check({ nullRecord: true }, { project: 'proj-a' })).filter((r) => !r.ok);
  assert.deepEqual(bad.map((r) => r.id), ['webhook.run.status']);
  assert.match(bad[0].detail, /records\[0\]/);
});

test('webhook: 実行トークンで blobs を読めるサーバーは落ちる', async () => {
  const bad = (await check({ runTokenReadsBlobs: true }, { project: 'proj-a' })).filter((r) => !r.ok).map((r) => r.id);
  assert.deepEqual(bad, ['webhook.token.blobs']);
});

test('webhook: 回せないプロジェクトでも始められてしまうサーバーは落ちる', async () => {
  const bad = (await check({ noPlanCheck: true }, { project: 'proj-a', unavailableProject: 'proj-off' })).filter((r) => !r.ok).map((r) => r.id);
  assert.deepEqual(bad, ['webhook.unavailable']);
});

test('webhook: 返事が約束と違っても、作れた実行トークンは取り消す', async () => {
  const server = referenceServer({ badPrefix: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    const results = await checkServer({ url, token: 'tok-a', project: 'proj-a', waitMs: 2000 });
    assert.deepEqual(results.filter((r) => !r.ok).map((r) => r.id), ['webhook.token.create']);
    const list = await (await fetch(`${url}/v1/run-tokens?project=proj-a`, { headers: { authorization: 'Bearer tok-a' } })).json();
    assert.deepEqual(list.items, []);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('webhook: 作ったのに 201 以外を返すサーバーでも、作れた実行トークンは取り消す（通常・認証無し・回せないプロジェクト）', async () => {
  for (const [brk, opts, failed] of [
    [{ created200: ['normal'] }, {}, ['webhook.token.create']],
    [{ created200: ['noAuth'], noTokenAuth: true }, {}, ['webhook.token.auth']],
    [{ created200: ['off'] }, { unavailableProject: 'proj-off' }, ['webhook.unavailable']],
  ]) {
    const server = referenceServer(brk);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${server.address().port}`;
      const results = await checkServer({ url, token: 'tok-a', project: 'proj-a', waitMs: 2000, ...opts });
      assert.deepEqual(results.filter((r) => !r.ok).map((r) => r.id), failed, JSON.stringify(brk));
      const list = await (await fetch(`${url}/v1/run-tokens`, { headers: { authorization: 'Bearer tok-a' } })).json();
      assert.deepEqual(list.items, [], JSON.stringify(brk));
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }
});

test('全体の判定の検査', () => {
  const base = { id: 'r', project: 'p', trigger: 'webhook', host: { kind: 'server' }, definition: {}, createdAt: 'now' };
  const rec = (status) => ({ test: 't', testTitle: 't', status });
  assert.equal(runResultProblem({ ...base, state: 'queued', records: [] }), 'not finished');
  assert.equal(runResultProblem({ ...base, state: 'rejected', reason: 'no_tests', result: 'failed', records: [] }), null);
  assert.match(runResultProblem({ ...base, state: 'rejected', reason: 'no_tests', result: 'passed', records: [] }), /rejected/);
  assert.match(runResultProblem({ ...base, state: 'rejected', result: 'failed', records: [] }), /reason/);
  assert.equal(runResultProblem({ ...base, state: 'finished', result: 'passed', records: [rec('passed')] }), null);
  assert.equal(runResultProblem({ ...base, state: 'finished', result: 'failed', records: [rec('passed'), rec('failed')] }), null);
  assert.equal(runResultProblem({ ...base, state: 'finished', result: 'incomplete', records: [rec('passed'), rec('skipped')] }), null);
  assert.match(runResultProblem({ ...base, state: 'finished', result: 'passed', records: [rec('skipped')] }), /expected incomplete/);
  assert.match(runResultProblem({ ...base, state: 'finished', result: 'passed', records: [] }), /no records/);
  assert.match(runResultProblem({ ...base, state: 'finished', records: [rec('passed')] }), /result must be/);
  assert.match(runResultProblem({ ...base, state: 'finished', result: 'failed', records: [{ status: 'failed' }] }), /records\[0\]/);
  assert.match(runResultProblem({ ...base, state: 'finished', result: 'passed', records: [null] }), /records\[0\]/);
});

test('webhook: 1 時間あたりの上限が無いサーバーは落ちる', async () => {
  const bad = (await check({ noLimit: true }, { project: 'proj-a' })).filter((r) => !r.ok).map((r) => r.id);
  assert.deepEqual(bad, ['webhook.limit']);
});

test('webhook: 取り消しても使えてしまうサーバーは落ちる', async () => {
  const bad = (await check({ noRevoke: true }, { project: 'proj-a' })).filter((r) => !r.ok).map((r) => r.id);
  assert.deepEqual(bad, ['webhook.token.revoke']);
});

test('webhook: 知らない項目（開く URL など）を受けてしまうサーバーは落ちる', async () => {
  const bad = (await check({ acceptAnything: true }, { project: 'proj-a' })).filter((r) => !r.ok).map((r) => r.id);
  assert.ok(bad.includes('webhook.run.reject') && bad.includes('webhook.run.exclusive'), bad.join(', '));
});

test('webhook: 一覧にトークンそのものを出すサーバー・先頭が違うトークンを出すサーバーは落ちる', async () => {
  const leak = (await check({ leakToken: true }, { project: 'proj-a' })).filter((r) => !r.ok).map((r) => r.id);
  assert.deepEqual(leak, ['webhook.token.list']);
  const prefix = (await check({ badPrefix: true }, { project: 'proj-a' })).filter((r) => !r.ok).map((r) => r.id);
  assert.deepEqual(prefix, ['webhook.token.create']);
});

test('webhook の本文の検査', () => {
  assert.equal(runRequestProblem({}), null);
  assert.equal(runRequestProblem({ tags: ['smoke'], commit: 'abc1234', branch: 'main', label: 'deploy 12' }), null);
  assert.equal(runRequestProblem({ tests: ['login', 'checkout.v2'] }), null);
  assert.match(runRequestProblem({ tests: ['a'], tags: ['b'] }), /exclusive/);
  assert.match(runRequestProblem({ tags: [] }), /tags/);
  assert.match(runRequestProblem({ tags: ['Smoke'] }), /bad tag/);
  assert.match(runRequestProblem({ tests: ['../x'] }), /bad test id/);
  assert.match(runRequestProblem({ url: 'https://example.com' }), /unknown field: url/);
  assert.match(runRequestProblem({ baseUrl: 'x', env: {} }), /unknown field/);
  assert.match(runRequestProblem({ commit: 'main' }), /commit/);
  assert.match(runRequestProblem({ branch: 'a b' }), /branch/);
  assert.match(runRequestProblem([]), /object/);
  assert.equal(validTag('smoke-1_a'), true);
  assert.equal(validTag('スモーク'), false);
  assert.equal(validTag('a'.repeat(33)), false);
  assert.equal(runTokenInputProblem({ project: 'p' }), null);
  assert.match(runTokenInputProblem({}), /project/);
  assert.match(runTokenInputProblem({ project: 'p', limitPerHour: 0 }), /limitPerHour/);
  assert.match(runTokenInputProblem({ project: 'p', limitPerHour: 1000 }), /limitPerHour/);
  assert.match(runTokenInputProblem({ project: 'p', url: 'https://example.invalid' }), /unknown field: url/);
});

test('世代無しの書き込みを通してしまうサーバーは落ちる', async () => {
  const bad = (await check({ noPrecondition: true })).filter((r) => !r.ok).map((r) => r.id);
  assert.ok(bad.includes('put.precondition'));
});

test('有るものを上書きしてしまうサーバーは落ちる', async () => {
  const bad = (await check({ overwrite: true })).filter((r) => !r.ok).map((r) => r.id);
  assert.ok(bad.includes('put.create.conflict'));
});

test('通らないトークンなら me で止める', async () => {
  const results = await check({}, { token: 'nope' });
  assert.equal(results.at(-1).id, 'me');
  assert.equal(results.at(-1).ok, false);
});

test('blobs を申告しないサーバーは、その分を飛ばして通る（一部だけ作っても使える）', async () => {
  const results = await check({ noBlobs: true });
  assert.deepEqual(results.filter((r) => !r.ok), []);
  assert.ok(results.find((r) => r.id === 'blobs' && r.skipped));
});

test('接続できなければ discovery から落ちる', async () => {
  const results = await checkServer({ url: 'http://127.0.0.1:9', token: 'x' });
  assert.deepEqual(results.map((r) => [r.id, r.ok]), [['discovery', false]]);
});

test('名前の規則', () => {
  assert.equal(validName('settings/bookmarks.json'), true);
  assert.equal(validName('.hidden'), false);
  assert.equal(validName('a/../b'), false);
  assert.equal(validName('a/b.__gen'), false);
  assert.equal(validName('a/b/c/d/e/f/g/h/i'), false);
  assert.equal(validName(''), false);
});

test('vault-tokens: 共有を読むトークンは vault/ の GET だけ。書き込み・外・取り消し後は 401', async () => {
  const results = await check({});
  const vault = results.filter((r) => r.id.startsWith('vault.'));
  assert.ok(vault.length >= 12, JSON.stringify(vault));
  assert.deepEqual(vault.filter((r) => !r.ok), []);
  // 約束違反のサーバー: トークンで書けてしまう・取り消しが効かない
  const loose = await check({ vaultEverywhere: true });
  assert.ok(loose.some((r) => r.id === 'vault.token.noWrite' && !r.ok));
  assert.ok(loose.some((r) => r.id === 'vault.token.noOutside' && !r.ok));
  const sticky = await check({ vaultNoRevoke: true });
  assert.ok(sticky.some((r) => r.id === 'vault.token.revoke' && !r.ok));
  // 申告しないサーバーは飛ばす
  assert.ok((await check({ noVault: true })).some((r) => r.id === 'vault-tokens' && r.skipped));
});

test('vault-tokens: 本文の検査と、読んでよい要求の見分け', () => {
  assert.equal(vaultTokenInputProblem({ box: 'ci-1', label: 'GitHub Actions' }), null);
  assert.match(vaultTokenInputProblem({ box: 'ci 1' }), /box/);
  assert.match(vaultTokenInputProblem({ box: 'ci', scope: 'all' }), /scope/);
  assert.equal(vaultTokenInputProblem({ box: 'p1', scope: 'mobile' }), null);
  assert.match(vaultTokenInputProblem({ box: 'ci', owner: 'x' }), /unknown field/);
  assert.equal(vaultTokenAllows('GET', '/v1/blobs/vault/ci/b1/box.json', null, 'b1'), true);
  assert.equal(vaultTokenAllows('GET', '/v1/blobs', 'vault/ci/b1', 'b1'), true);
  assert.equal(vaultTokenAllows('GET', '/v1/blobs', 'vault/ci/b1/x', 'b1'), true);
  assert.equal(vaultTokenAllows('PUT', '/v1/blobs/vault/ci/b1/box.json', null, 'b1'), false);
  assert.equal(vaultTokenAllows('GET', '/v1/blobs/vault/ci/b2/box.json', null, 'b1'), false, 'ほかの箱');
  assert.equal(vaultTokenAllows('GET', '/v1/blobs', 'vault/ci/b10', 'b1'), false, '名前の頭が同じほかの箱');
  assert.equal(vaultTokenAllows('GET', '/v1/blobs/vault/items/ai.json', null, 'b1'), false, '共有の本体');
  assert.equal(vaultTokenAllows('GET', '/v1/blobs', 'vault', 'b1'), false);
  assert.equal(vaultTokenAllows('GET', '/v1/blobs/settings.json', null, 'b1'), false);
  assert.equal(vaultTokenAllows('GET', '/v1/blobs', null, 'b1'), false);
  assert.equal(vaultTokenAllows('GET', '/v1/blobs/vault/ci/b1/../b2/box.json', null, 'b1'), false);
  assert.equal(vaultTokenAllows('GET', '/v1/me', null, 'b1'), false);
  assert.equal(vaultTokenAllows('GET', '/v1/blobs/vault/ci/b1/%E0%A4%A', null, 'b1'), false);
  assert.equal(vaultTokenAllows('DELETE', '/v1/blobs/vault/ci/b1/box.json', null, 'b1'), false, 'ci は消せない');
  // スマホの箱: mobile/<box>/ の下だけ読み書き・消せる
  assert.equal(vaultTokenAllows('PUT', '/v1/blobs/mobile/p1/answers/a.json', null, 'p1', 'mobile'), true);
  assert.equal(vaultTokenAllows('DELETE', '/v1/blobs/mobile/p1/phone.json', null, 'p1', 'mobile'), true);
  assert.equal(vaultTokenAllows('GET', '/v1/blobs', 'mobile/p1/calls/', 'p1', 'mobile'), true);
  assert.equal(vaultTokenAllows('POST', '/v1/blobs/mobile/p1/a.json', null, 'p1', 'mobile'), false);
  assert.equal(vaultTokenAllows('PUT', '/v1/blobs', 'mobile/p1', 'p1', 'mobile'), false, '一覧は読むだけ');
  assert.equal(vaultTokenAllows('GET', '/v1/blobs/mobile/p2/a.json', null, 'p1', 'mobile'), false, 'ほかの箱');
  assert.equal(vaultTokenAllows('GET', '/v1/blobs', 'mobile/p10', 'p1', 'mobile'), false, '名前の頭が同じほかの箱');
  assert.equal(vaultTokenAllows('GET', '/v1/blobs/vault/ci/p1/box.json', null, 'p1', 'mobile'), false, 'mobile で CI の箱は読めない');
  assert.equal(vaultTokenAllows('PUT', '/v1/blobs/vault/items/totp.json', null, 'p1', 'mobile'), false, '共有の本体');
  assert.equal(vaultTokenAllows('PUT', '/v1/blobs/settings.json', null, 'p1', 'mobile'), false);
  assert.equal(vaultTokenAllows('GET', '/v1/blobs/mobile/p1/../p2/a.json', null, 'p1', 'mobile'), false);
});
