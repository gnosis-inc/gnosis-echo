// Isolated, repeatable SMTP → Mailpit/IMAP smoke test. Requires Docker and npm run build.
import { execFileSync } from 'node:child_process';
import net from 'node:net';
import assert from 'node:assert/strict';
import { readInbox, probeInbox } from '../packages/core/dist/index.js';
import { ImapFlow } from 'imapflow';

const containers = [];
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function start(label, image, ports, options = []) {
  const name = `echo-mail-smoke-${process.pid}-${label}`;
  docker('run', '--rm', '-d', '--name', name, ...ports.flatMap((port) => ['-p', `127.0.0.1:0:${port}`]), ...options, image);
  containers.push(name);
  return ports.map((port) => Number(docker('port', name, `${port}/tcp`).split(':').at(-1)));
}
async function smtp(port, to, subject) {
  await new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    const commands = ['EHLO echo.test', 'MAIL FROM:<sender@example.test>', `RCPT TO:<${to}>`, 'DATA', `From: sender@example.test\r\nTo: ${to}\r\nSubject: ${subject}\r\nDate: Mon, 01 Jan 2001 00:00:00 +0000\r\n\r\nLocal verification fixture.\r\n.`, 'QUIT'];
    let buffer = '';
    const fail = (e) => { socket.destroy(); reject(e); };
    socket.setTimeout(10000, () => fail(new Error('Fixture SMTP timeout')));
    socket.on('error', fail);
    socket.on('data', (data) => {
      buffer += data;
      while (buffer.includes('\r\n')) {
        const end = buffer.indexOf('\r\n'); const line = buffer.slice(0, end); buffer = buffer.slice(end + 2);
        if (!/^\d{3} /.test(line)) continue;
        if (Number(line.slice(0, 3)) >= 400) return fail(new Error('Fixture SMTP rejected delivery'));
        if (commands.length) socket.write(commands.shift() + '\r\n');
        else { socket.end(); resolve(); }
      }
    });
  });
}
async function ready(inbox) {
  const deadline = Date.now() + 30000;
  for (;;) {
    try { await readInbox(inbox, new Date(), 1, { timeoutMs: 1000 }); return; }
    catch { if (Date.now() >= deadline) throw new Error('Fixture did not start'); }
    await new Promise((r) => setTimeout(r, 100));
  }
}
try {
  const [pitSMTP, pitHTTP] = start('pit', 'axllent/mailpit@sha256:aef2aacc11f075ec0fb6874275ee4a421e688e11a96ebb296134d1735c7761ce', [1025, 8025]);
  const [imapSMTP, imapPort] = start('imap', 'greenmail/standalone:2.1.15', [3025, 3143], ['-e', 'GREENMAIL_OPTS=-Dgreenmail.setup.test.smtp -Dgreenmail.setup.test.imap -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.users=qa:fixture-password@example.test']);
  process.env.GNOSIS_ECHO_SECRET_SMOKE_IMAP = 'fixture-password';
  process.env.GNOSIS_ECHO_ORIGINS_SMOKE_IMAP = `imap://127.0.0.1:${imapPort}`;
  const imap = { id: 'imap', kind: 'imap', host: '127.0.0.1', port: imapPort, tls: 'plain', user: 'qa', passwordFrom: 'SMOKE_IMAP' };
  for (const [inbox, smtpPort] of [[{ id: 'pit', kind: 'mailpit', url: `http://127.0.0.1:${pitHTTP}` }, pitSMTP], [imap, imapSMTP]]) {
    await ready(inbox);
    assert.equal((await probeInbox(inbox)).ok, true);
    const since = new Date();
    await smtp(smtpPort, 'qa@example.test', `echo-${inbox.id}-smoke`);
    // IMAP INTERNALDATE has second precision; the sender's old Date must not be used.
    const messages = await readInbox(inbox, since);
    assert.equal(messages[0]?.subject, `echo-${inbox.id}-smoke`);
    assert.ok(messages[0].at.getTime() >= since.getTime() - 1000);
    console.log(`${inbox.kind}: SMTP delivery, authenticated read and connection probe passed`);
  }
  const client = new ImapFlow({ host: imap.host, port: imapPort, secure: false, doSTARTTLS: false, auth: { user: 'qa', pass: 'fixture-password' }, logger: false });
  try {
    await client.connect(); await client.mailboxOpen('INBOX');
    const message = await client.fetchOne('1', { flags: true });
    assert.ok(message && !message.flags.has('\\Seen'), 'Reading must not mark mail seen');
    await client.mailboxCreate('QA');
    await client.append('QA', 'From: sender@example.test\r\nTo: qa@example.test\r\nSubject: folder-smoke\r\n\r\nFixture');
    assert.equal((await readInbox({ ...imap, mailbox: 'QA' }, new Date(0)))[0].subject, 'folder-smoke');
    console.log('imap: read-only access and selected mailbox passed');
  } finally { client.close(); }
} finally {
  for (const name of containers.reverse()) { try { docker('rm', '-f', name); } catch {} }
}
