import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { Inbox, readInbox, probeInbox, waitMessage, inboxDestination, inboxSecretName } from '../dist/index.js';

async function serve(t, handler) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}
const secret = 'TEST_MAILPIT_AUTH';

test('authenticated Mailpit: destination permission, read, empty probe and redirect protection', async (t) => {
  let calls = 0;
  let redirect = false;
  const url = await serve(t, (req, res) => {
    calls++;
    assert.equal(req.headers.authorization, `Basic ${Buffer.from('qa:test-password').toString('base64')}`);
    if (redirect) return res.writeHead(302, { location: '/leak' }).end();
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.url.startsWith('/api/v1/messages?') ? { messages: [{ ID: 'm/1', Created: new Date().toISOString(), Subject: 'verification code 314159', To: [{ Address: 'qa@test.invalid' }] }] } : { Text: 'Private message code 314159' }));
  });
  process.env[`GNOSIS_ECHO_SECRET_${secret}`] = 'test-password';
  process.env[`GNOSIS_ECHO_ORIGINS_${secret}`] = 'https://elsewhere.invalid';
  t.after(() => { delete process.env[`GNOSIS_ECHO_SECRET_${secret}`]; delete process.env[`GNOSIS_ECHO_ORIGINS_${secret}`]; });
  const inbox = Inbox.parse({ id: 'dev', kind: 'mailpit', url, user: 'qa', passwordFrom: secret });
  assert.equal(inboxDestination(inbox), url);
  assert.equal(inboxSecretName(inbox), secret);
  await assert.rejects(readInbox(inbox, new Date(0)));
  assert.equal(calls, 0);
  process.env[`GNOSIS_ECHO_ORIGINS_${secret}`] = url;
  const got = await readInbox(inbox, new Date(0));
  assert.equal(got[0].text, 'Private message code 314159');
  const result = await probeInbox(inbox);
  assert.equal(result.ok, true);
  assert.doesNotMatch(JSON.stringify(result), /314159|test-password|Private/);
  redirect = true;
  const before = calls;
  assert.equal((await probeInbox(inbox)).ok, false);
  assert.equal(calls, before + 1, 'never follows a redirect');
});

test('invalid URLs, paired credentials and remote plaintext fail before authentication', async () => {
  for (const url of ['http://user:pass@localhost:8025', 'ftp://localhost', 'http://localhost/?token=secret']) assert.equal(Inbox.safeParse({ id: 'dev', kind: 'mailpit', url }).success, false);
  assert.equal(Inbox.safeParse({ id: 'dev', kind: 'mailpit', url: 'http://localhost', user: 'qa' }).success, false);
  await assert.rejects(readInbox({ id: 'dev', kind: 'imap', host: 'remote.invalid', tls: 'plain', user: 'qa', passwordFrom: 'NONE' }, new Date()), /loopback/);
  await assert.rejects(readInbox({ id: 'dev', kind: 'mailpit', url: 'http://remote.invalid', user: 'qa', passwordFrom: 'NONE' }, new Date()), /HTTPS/);
});

test('unresponsive Mailpit is bounded by the wait deadline', async (t) => {
  const url = await serve(t, () => {});
  const start = Date.now();
  await assert.rejects(waitMessage({ id: 'dev', kind: 'mailpit', url }, {}, new Date(), 100));
  assert.ok(Date.now() - start < 2000);
});

test('IMAP requires STARTTLS before sending credentials and hides raw server errors', async (t) => {
  const commands = [];
  const sockets = new Set();
  const server = net.createServer((s) => {
    sockets.add(s); s.on('close', () => sockets.delete(s));
    s.write('* OK ready\r\n');
    let pending = '';
    s.on('data', (chunk) => {
      pending += chunk;
      while (pending.includes('\r\n')) {
        const at = pending.indexOf('\r\n'); const line = pending.slice(0, at); pending = pending.slice(at + 2); commands.push(line);
        const [tag, command] = line.split(' ');
        if (command === 'CAPABILITY') s.write(`* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n${tag} OK capability\r\n`);
        else s.write(`${tag} NO server-secret-314159\r\n`);
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { for (const s of sockets) s.destroy(); server.close(); });
  const port = server.address().port;
  process.env.GNOSIS_ECHO_SECRET_TEST_IMAP = 'private-password';
  process.env.GNOSIS_ECHO_ORIGINS_TEST_IMAP = `imap://127.0.0.1:${port}`;
  t.after(() => { delete process.env.GNOSIS_ECHO_SECRET_TEST_IMAP; delete process.env.GNOSIS_ECHO_ORIGINS_TEST_IMAP; });
  await assert.rejects(readInbox({ id: 'imap', kind: 'imap', host: '127.0.0.1', port, user: 'qa', passwordFrom: 'TEST_IMAP' }, new Date()), (e) => {
    assert.doesNotMatch(e.message, /server-secret|private-password/); return true;
  });
  assert.ok(commands.length);
  assert.ok(commands.every((c) => !/LOGIN |AUTHENTICATE /.test(c)), commands.join('\n'));
});


test('wait failure omits unrelated email content', async (t) => {
  const url = await serve(t, (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.url.startsWith('/api/v1/messages?') ? { messages: [{ ID: '1', Created: new Date().toISOString(), Subject: 'verification code 314159' }] } : { Text: 'private content' }));
  });
  await assert.rejects(waitMessage({ id: 'dev', kind: 'mailpit', url }, { subject: 'absent' }, new Date(0), 50), (e) => {
    assert.doesNotMatch(e.message, /314159|private content|verification/); return true;
  });
});


test('blocked destinations fail in the shared reader before any connection', async () => {
  await assert.rejects(readInbox({ id: 'dev', kind: 'mailpit', url: 'https://www.paypal.com' }, new Date()), /blocked/);
});


test('malformed provider JSON never appears in the error', async (t) => {
  const url = await serve(t, (_req, res) => res.end('private content code 314159'));
  await assert.rejects(readInbox({ id: 'dev', kind: 'mailpit', url }, new Date()), (e) => {
    assert.doesNotMatch(e.message, /314159|private content/); return true;
  });
});


test('probe distinguishes an empty Mailpit inbox from an unrelated JSON endpoint', async (t) => {
  let body = {};
  const url = await serve(t, (_req, res) => res.end(JSON.stringify(body)));
  const inbox = { id: 'dev', kind: 'mailpit', url };
  for (body of [{}, null, { messages: 'private-code-314159' }, { messages: [{ ID: 'a', Created: 'invalid' }] }]) {
    const result = await probeInbox(inbox);
    assert.equal(result.ok, false);
    assert.doesNotMatch(JSON.stringify(result), /314159/);
  }
  body = { messages: [] };
  assert.equal((await probeInbox(inbox)).ok, true);
});


test('assembled Mailpit request paths are checked before fetching', async () => {
  await assert.rejects(readInbox({ id: 'dev', kind: 'mailpit', url: 'https://amazon.com/ap' }, new Date()), /blocked/);
});

test('invalid HTML character references cannot leak through conversion errors', async (t) => {
  const url = await serve(t, (req, res) => res.end(JSON.stringify(req.url.startsWith('/api/v1/messages?') ? { messages: [{ ID: 'one', Created: new Date().toISOString() }] } : { HTML: '&#31415926;' })));
  const messages = await readInbox({ id: 'dev', kind: 'mailpit', url }, new Date(0));
  assert.equal(messages[0].text, '\uFFFD');
});
