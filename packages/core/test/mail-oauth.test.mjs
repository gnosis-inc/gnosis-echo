import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createMailOAuth, Inbox } from '../dist/index.js';

const inbox = { id: 'qa', kind: 'gmail', label: 'INBOX', workspace: 'org_paid', user: 'qa@example.test', oauth: 'google' };
function setup(t, handler) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-mail-oauth-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const entries = new Map();
  const oauth = createMailOAuth({ read: (k) => entries.get(k) ?? null, write: (k, v) => entries.set(k, v), remove: (k) => entries.delete(k) }, handler, async () => {});
  return { root, oauth, entries };
}
const reply = (value, status = 200) => new Response(JSON.stringify(value), { status });
async function callback(raw, wrongState = false) {
  const auth = new URL(raw);
  const target = new URL(auth.searchParams.get('redirect_uri'));
  // Microsoft redirects to localhost, but the test explicitly reaches the IPv4 listener.
  target.hostname = '127.0.0.1';
  target.search = new URLSearchParams({ state: wrongState ? 'wrong' : auth.searchParams.get('state'), code: 'test-authorization-code' }).toString();
  return fetch(target);
}

test('Google: loopback/state/PKCE, refresh and project/config binding', async (t) => {
  let authorization; let calls = 0;
  const { root, oauth, entries } = setup(t, async (url, opts) => {
    assert.equal(url, 'https://oauth2.googleapis.com/token');
    assert.equal(opts.redirect, 'error');
    const b = opts.body;
    calls++;
    if (b.get('grant_type') === 'authorization_code') {
      assert.equal(crypto.createHash('sha256').update(b.get('code_verifier')).digest('base64url'), authorization.searchParams.get('code_challenge'));
      assert.equal(b.get('redirect_uri'), authorization.searchParams.get('redirect_uri'));
      return reply({ access_token: 'first-access', refresh_token: 'first-refresh', expires_in: 1 });
    }
    assert.equal(b.get('refresh_token'), 'first-refresh');
    return reply({ access_token: 'next-access', refresh_token: 'rotated-refresh', expires_in: 3600 });
  });
  await oauth.connect(inbox, root, { clientId: 'desktop-client', clientSecret: 'test-client-secret' }, async (url) => {
    authorization = new URL(url);
    assert.equal(authorization.origin, 'https://accounts.google.com');
    assert.equal(authorization.searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.readonly');
    assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
    assert.equal((await callback(url, true)).status, 400);
    assert.equal((await callback(url)).status, 200);
  });
  assert.equal(oauth.connected(inbox, root), true);
  assert.equal(await oauth.accessToken(inbox, root), 'next-access');
  assert.equal(await oauth.accessToken(inbox, root), 'next-access');
  assert.equal(calls, 2);
  assert.match([...entries.values()][0], /rotated-refresh/);
  for (const changed of [{ ...inbox, user: 'other@example.test' }, { ...inbox, label: 'Archive' }, { ...inbox, id: 'other' }]) {
    await assert.rejects(oauth.accessToken(changed, root), /not connected/);
  }
  await assert.rejects(oauth.accessToken({ ...inbox, kind: 'imap', oauth: 'microsoft', host: 'attacker.invalid' }, root), /provider IMAP host/);
  const other = path.join(root, 'other'); fs.mkdirSync(other);
  await assert.rejects(oauth.accessToken(inbox, other), /not connected/);
  oauth.disconnect(inbox, root);
  assert.ok([...entries.values()].every((v) => !JSON.parse(v).credential));
  await assert.rejects(oauth.accessToken(inbox, root), /not connected/);
});

test('Microsoft uses its own endpoints/scopes; provider errors never echo secrets', async (t) => {
  const microsoft = { ...inbox, kind: 'imap', host: 'outlook.office365.com', oauth: 'microsoft' };
  const { root, oauth, entries } = setup(t, async (url) => {
    assert.equal(url, 'https://login.microsoftonline.com/organizations/oauth2/v2.0/token');
    return reply({ error_description: 'provider echoed private-refresh and code 314159' }, 400);
  });
  await assert.rejects(oauth.connect(microsoft, root, { clientId: 'ms-app', tenant: 'organizations' }, async (url) => {
    const auth = new URL(url);
    assert.equal(auth.searchParams.get('scope'), 'https://outlook.office.com/IMAP.AccessAsUser.All offline_access');
    assert.equal(new URL(auth.searchParams.get('redirect_uri')).hostname, 'localhost');
    await callback(url);
  }), (e) => { assert.doesNotMatch(e.message, /private-refresh|314159/); return true; });
  assert.ok([...entries.values()].every((v) => !JSON.parse(v).credential));
});

test('disconnect during refresh cannot restore credentials', async (t) => {
  let finish; let started;
  const began = new Promise((r) => { started = r; });
  const { root, oauth, entries } = setup(t, async (_url, opts) => {
    if (opts.body.get('grant_type') === 'authorization_code') return reply({ access_token: 'expired-access', refresh_token: 'initial-refresh', expires_in: 1 });
    started(); return new Promise((r) => { finish = r; });
  });
  await oauth.connect(inbox, root, { clientId: 'client' }, callback);
  const access = oauth.accessToken(inbox, root);
  await began;
  oauth.disconnect(inbox, root);
  finish(reply({ access_token: 'late-access', refresh_token: 'late-refresh', expires_in: 3600 }));
  await assert.rejects(access, /changed/);
  assert.ok([...entries.values()].every((v) => !JSON.parse(v).credential));
});

test('consent timeout and invalid configuration never write credentials', async (t) => {
  const { root, oauth, entries } = setup(t, async () => { throw new Error('must not exchange'); });
  await assert.rejects(oauth.connect(inbox, root, { clientId: 'client' }, () => {}, 30), /timed out/);
  assert.ok([...entries.values()].every((v) => !JSON.parse(v).credential));
  assert.equal(Inbox.safeParse({ ...inbox, passwordFrom: 'PASSWORD' }).success, false);
  assert.equal(Inbox.safeParse({ ...inbox, workspace: undefined }).success, false);
});

test('two processes: disconnect cancels an already authorized but unfinished connect', { timeout: 10000 }, async (t) => {
  const { spawn } = await import('node:child_process');
  const { root } = setup(t, async () => {});
  const worker = `
    const fs = require('node:fs');
    const { createMailOAuth } = require(process.env.ECHO_TEST_CORE + '/mail-oauth.js');
    const { withMailOAuthLock } = require(process.env.ECHO_TEST_CORE + '/mail-oauth-lock.js');
    const root = process.env.ECHO_TEST_ROOT;
    const file = root + '/store.json';
    const store = {
      read: () => fs.existsSync(file) ? fs.readFileSync(file,'utf8') : null,
      write: (_k,v) => fs.writeFileSync(file,v), remove: () => {},
      atomic: (key,fn) => withMailOAuthLock(key,fn,root+'/locks')
    };
    const inbox = ${JSON.stringify(inbox)};
    let finish;
    const oauth = createMailOAuth(store, async () => {
      process.send('exchanging');
      return new Promise(resolve => { finish = () => resolve(new Response(JSON.stringify({access_token:'late-access',refresh_token:'late-refresh',expires_in:3600}))); });
    }, async () => {});
    process.on('message', m => { if(m === 'finish') finish(); });
    (async()=>{
      if(process.env.ECHO_TEST_ACTION === 'disconnect') { oauth.disconnect(inbox,root); process.send('disconnected'); process.exit(0); }
      try {
        await oauth.connect(inbox,root,{clientId:'test-client'},async raw => {
          const u = new URL(raw); const target = new URL(u.searchParams.get('redirect_uri'));
          target.search = new URLSearchParams({state:u.searchParams.get('state'),code:'fixture'});
          await fetch(target);
        });
        process.send('unexpected-save');
      } catch(e) { process.send(e.message.includes('changed') ? 'cancelled' : 'other-error'); }
      process.exit(0);
    })();
  `;
  const core = fileURLToPath(new URL('../dist', import.meta.url));
  const launch = (action) => spawn(process.execPath, ['-e', worker], { env: { ...process.env, ECHO_TEST_ROOT: root, ECHO_TEST_CORE: core, ECHO_TEST_ACTION: action }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  const first = launch('connect');
  t.after(() => first.kill());
  const next = (child) => new Promise((resolve, reject) => { child.once('message', resolve); child.once('error', reject); });
  assert.equal(await next(first), 'exchanging');
  const second = launch('disconnect');
  t.after(() => second.kill());
  assert.equal(await next(second), 'disconnected');
  const finished = next(first); first.send('finish');
  assert.equal(await finished, 'cancelled');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root,'store.json'),'utf8')).credential, undefined);
});


test('editing/removing an inbox revokes its previous connection before configuration changes', async (t) => {
  const { Project, saveInbox, removeInbox, mailOAuth } = await import('../dist/index.js');
  const { root, oauth } = setup(t, async () => reply({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 }));
  const project = new Project(root);
  project.writeConfig({ name: 'mail', baseUrl: 'http://localhost:3000', accounts: [] });
  const original = mailOAuth.disconnect;
  mailOAuth.disconnect = (box, dir) => oauth.disconnect(box, dir);
  t.after(() => { mailOAuth.disconnect = original; });
  saveInbox(project, inbox);
  await oauth.connect(inbox, root, { clientId: 'client' }, callback);
  saveInbox(project, { ...inbox, label: 'Archive' });
  saveInbox(project, inbox);
  assert.equal(oauth.connected(inbox, root), false);
  await oauth.connect(inbox, root, { clientId: 'client' }, callback);
  removeInbox(project, inbox.id);
  saveInbox(project, inbox);
  assert.equal(oauth.connected(inbox, root), false);
});

test('malformed callback requests do not crash or consume the pending consent', async (t) => {
  const { request } = await import('node:http');
  const { root, oauth } = setup(t, async () => reply({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 }));
  await oauth.connect(inbox, root, { clientId: 'client' }, async (raw) => {
    const target = new URL(new URL(raw).searchParams.get('redirect_uri'));
    const status = await new Promise((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port: target.port, path: 'http://[' }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject); req.end();
    });
    assert.equal(status, 400);
    assert.equal((await callback(raw)).status, 200);
  });
  assert.equal(oauth.connected(inbox, root), true);
});

test('cancelled, timed-out or failed reconnect preserves the working credential', async (t) => {
  const { root, oauth, entries } = setup(t, async () => reply({ access_token: 'access', refresh_token: 'working-refresh', expires_in: 3600 }));
  await oauth.connect(inbox, root, { clientId: 'working-client' }, callback);
  for (const open of [
    () => { throw new Error('browser unavailable'); },
    () => {},
    async (raw) => { const auth = new URL(raw); const target = new URL(auth.searchParams.get('redirect_uri')); target.search = new URLSearchParams({ state: auth.searchParams.get('state'), error: 'access_denied' }); await fetch(target); },
  ]) {
    await assert.rejects(oauth.connect(inbox, root, { clientId: 'replacement-client' }, open, 30));
    assert.equal(oauth.connected(inbox, root), true);
    assert.equal(JSON.parse([...entries.values()][0]).credential.clientId, 'working-client');
    assert.equal(await oauth.accessToken(inbox, root), 'access');
  }
});

test('refresh during consent does not cancel the pending reconnect', async (t) => {
  const { root, oauth } = setup(t, async (_url, opts) => reply({ access_token: opts.body.get('client_id'), refresh_token: 'refresh', expires_in: 3600 }));
  await oauth.connect(inbox, root, { clientId: 'first-client' }, callback);
  await oauth.connect(inbox, root, { clientId: 'replacement-client' }, async (url) => {
    assert.equal(await oauth.accessToken(inbox, root), 'first-client');
    await callback(url);
  });
  assert.equal(await oauth.accessToken(inbox, root), 'replacement-client');
});
