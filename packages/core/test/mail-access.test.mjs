import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchMailAccess, fetchMailWorkspaces, inboxPreview, readGmail, createMailOAuth, Inbox } from '../dist/index.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const request = { workspace: 'org_paid', provider: 'google' };
const inbox = Inbox.parse({ id: 'qa', kind: 'gmail', user: 'qa@example.test', workspace: 'org_paid' });
const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });

test('paid access uses workspace membership endpoint and never includes server errors', async () => {
  const approved = await fetchMailAccess(request, 'https://echo.test', 'session', async (url, options) => {
    assert.equal(url, 'https://echo.test/v1/workspaces/org_paid/mail/connectors/google');
    assert.equal(options.headers.Authorization, 'Bearer session');
    assert.equal(options.redirect, 'error');
    return reply({ clientId: 'registered' });
  });
  assert.equal(approved.clientId, 'registered');
  for (const status of [401,403,404,500]) await assert.rejects(fetchMailAccess(request, 'https://echo.test', 'session', async () => reply({ error: 'private-token-mail' }, status)), e => !e.message.includes('private-token-mail'));
  await assert.rejects(fetchMailAccess(request, 'https://echo.test', null), /Sign in/);
  await assert.rejects(fetchMailAccess({ ...request, workspace: '../evil' }, 'https://echo.test', 'session'), /Invalid/);
  await assert.rejects(fetchMailAccess(request, 'http://remote.test', 'session'), /Invalid/);
  await assert.rejects(fetchMailAccess(request, 'https://echo.test', 'session', async () => reply({ clientId: 'x'.repeat(70000) })), /Invalid/);
  await assert.rejects(fetchMailAccess(request, 'https://echo.test', 'session', async () => { throw new Error('private-token-mail'); }), /server could not/);
  assert.deepEqual(await fetchMailWorkspaces('https://echo.test', 'session', async () => reply({items:[{id:'org_paid', name:'Team', role:'member'}]})), [{id:'org_paid',name:'Team',role:'member'}]);
});

test('Gmail verifies account before mail access and reads precise dates without modifying mail', async () => {
  const calls = [];
  const since = new Date('2026-11-09T01:00:00.750Z');
  const raw = Buffer.from('From: sender@example.test\r\nTo: qa@example.test\r\nSubject: Verification\r\n\r\nCode 314159').toString('base64url');
  const messages = await readGmail(inbox, since, 2, {}, {
    accessToken: async () => 'access',
    fetcher: async (url, options) => {
      calls.push(url); assert.equal(options.redirect, 'error'); assert.equal(options.method, undefined);
      assert.equal(options.headers.Authorization, 'Bearer access');
      assert.match(url, /^https:\/\/gmail.googleapis.com\/gmail\/v1\/users\/me\//);
      if (url.endsWith('profile')) return reply({ emailAddress: 'QA@example.test' });
      if (url.includes('messages?')) { assert.equal(new URL(url).searchParams.get('labelIds'), 'INBOX'); return reply({ messages:[{id:'old'},{id:'new'}] }); }
      return reply({ internalDate: String(since.getTime() + (url.includes('/old?') ? -1 : 1)), raw });
    },
  });
  assert.equal(messages.length, 1); assert.match(messages[0].text, /314159/); assert.equal(calls.length, 4);
  let reads = 0;
  await assert.rejects(readGmail(inbox, since, 1, {}, { accessToken: async () => 'access', fetcher: async () => { reads++; return reply({emailAddress:'wrong@example.test'}); } }), /does not match/);
  assert.equal(reads, 1);
  await assert.rejects(readGmail(inbox, since, 1, {}, { accessToken: async () => { throw new Error('paid denied'); }, fetcher: async () => { throw new Error('must not fetch'); } }), /paid denied/);
});

test('cached provider tokens still require active paid access and current app registration', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'echo-mail-paid-')); t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const entries = new Map(); let allowed = true; let clientId = 'registered'; let tokenCalls=0;
  const oauth = createMailOAuth({read:k=>entries.get(k)??null,write:(k,v)=>entries.set(k,v),remove:k=>entries.delete(k)}, async (_url, options)=>{
    tokenCalls++; assert.equal(options.body.get('client_id'),'registered');
    return reply({access_token:'cached',refresh_token:'refresh',expires_in:3600});
  }, async ()=>{if(!allowed)throw new Error('paid denied');return {clientId};});
  await oauth.connect(inbox,root,{clientId:'unapproved-local-app'},async raw=>{
    const url=new URL(raw); assert.equal(url.searchParams.get('client_id'),'registered');
    const cb=new URL(url.searchParams.get('redirect_uri')); cb.search=new URLSearchParams({state:url.searchParams.get('state'),code:'fixture'}); await fetch(cb);
  }, 3000, ['https://app.test']);
  assert.deepEqual(oauth.allowedOrigins(inbox, root), ['https://app.test']);
  await assert.rejects(oauth.connect(inbox, root, {clientId:'registered'}, () => {}, 20, ['https://changed.test']), /timed out/);
  assert.deepEqual(oauth.allowedOrigins(inbox, root), ['https://app.test']);
  assert.equal(await oauth.accessToken(inbox,root),'cached');
  allowed=false; await assert.rejects(oauth.accessToken(inbox,root),/paid denied/);
  await assert.rejects(oauth.connect(inbox,root,{clientId:'registered'},()=>{throw new Error('must not open');}),/paid denied/);
  allowed=true;clientId='new-registration';await assert.rejects(oauth.accessToken(inbox,root),/registration changed/);
  assert.equal(tokenCalls,2);
});


test('paid provider previews never expose arbitrary mail text, addresses or alphanumeric codes', () => {
  const preview=inboxPreview({from:'private-from',to:'private-to',subject:'code AB12CD',text:'confidential text',at:new Date('2026-11-09')},inbox);
  assert.deepEqual(preview,{from:'[mail]',to:'[mail]',subject:'[mail]',excerpt:'[mail]',at:'2026-11-09T00:00:00.000Z'});
});

test('reasons separate not-yet-available, no subscription and retryable failures without server text', async () => {
  const { MailAccessError, mailAccessReason } = await import('../dist/index.js');
  const reason = async (data, status) => {
    try { await fetchMailAccess(request, 'https://echo.test', 'session', async () => reply(data, status)); }
    catch (e) { assert.ok(e instanceof MailAccessError); assert.ok(!e.message.includes('private-token-mail')); return mailAccessReason(e); }
    assert.fail('must reject');
  };
  assert.equal(await reason({ error: 'not_available', detail: 'provider_unavailable' }, 403), 'provider_unavailable');
  assert.equal(await reason({ error: 'not_available', detail: 'no_contract' }, 403), 'no_contract');
  assert.equal(await reason({ error: 'not_available', detail: 'no_credits' }, 403), 'no_credits');
  // 500 や届かないときを「契約がありません」と見せない（購入へ誘わない）
  assert.equal(await reason({ error: 'private-token-mail', detail: 'no_contract' }, 500), 'unreachable');
  assert.equal(await reason('not json private-token-mail', 403), 'invalid');
  assert.equal(await reason({ detail: 'private-token-mail' }, 403), 'invalid');
  assert.equal(await reason({}, 401), 'signin');
  assert.equal(await reason({}, 404), 'not_member');
  assert.equal(mailAccessReason(new Error('Mail OAuth consent was not granted')), 'cancelled');
  assert.equal(mailAccessReason(new Error('anything else')), 'invalid');
});

test('mailDestination reduces to an origin and refuses blocked sites', async () => {
  const { mailDestination, MailDestinationError } = await import('../dist/index.js');
  assert.equal(mailDestination(' https://app.test/login?x=1 '), 'https://app.test');
  assert.throws(() => mailDestination(''), MailDestinationError);
  assert.throws(() => mailDestination('https://u:p@app.test'), MailDestinationError);
  assert.throws(() => mailDestination('https://www.paypal.com'), (e) => e.code === 'blocked');
});

test('status tells a changed inbox from a never-connected one, and cancel keeps an earlier connection', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-mail-status-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const entries = new Map();
  const oauth = createMailOAuth({ read: (k) => entries.get(k) ?? null, write: (k, v) => entries.set(k, v), remove: (k) => entries.delete(k) },
    async () => reply({ access_token: 'a', refresh_token: 'r', expires_in: 3600 }), async () => ({ clientId: 'registered' }));
  assert.equal(oauth.status(inbox, root).status, 'none');
  const consent = async (raw) => {
    const url = new URL(raw); const cb = new URL(url.searchParams.get('redirect_uri'));
    cb.search = new URLSearchParams({ state: url.searchParams.get('state'), code: 'fixture' }); await fetch(cb);
  };
  await oauth.connect(inbox, root, { clientId: '' }, consent, 3000, ['https://app.test']);
  assert.deepEqual(oauth.status(inbox, root), { status: 'connected', origins: ['https://app.test'] });
  assert.equal(oauth.status(Inbox.parse({ ...inbox, label: 'Other' }), root).status, 'stale');
  // 入れてよいサイトの無い接続・開かせないサイトは許さない
  await assert.rejects(oauth.connect(inbox, root, { clientId: '' }, () => { throw new Error('must not open'); }, 3000, ['javascript:alert(1)']), /HTTP\(S\)/);
  let opened;
  const waiting = oauth.connect(inbox, root, { clientId: '' }, (url) => { opened = url; }, 5000, ['https://app.test']);
  while (!opened) await new Promise((r) => setTimeout(r, 5));
  oauth.cancel(inbox, root);
  await assert.rejects(waiting, /cancelled/);
  assert.equal(oauth.status(inbox, root).status, 'connected');
  assert.deepEqual(oauth.allowedOrigins(inbox, root), ['https://app.test']);
});
