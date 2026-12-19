// The weekly summary email: the SMTP conversation with Gmail (against a fake server), the message
// format, and the Settings and send routes.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { sendEmail, buildMessage, parseRecipients, summaryEmail } from '../src/email.js';
import { createServer } from '../src/server.js';
import { History } from '../src/history.js';
import { hashPin } from '../src/config.js';

/** A fake SMTP server speaking just enough of the protocol; `pass` is the app password it accepts. */
async function fakeSmtp({ pass = 'abcdefghijklmnop', rejectRcpt = '' } = {}) {
  const got = { commands: [], data: '' };
  const server = net.createServer(sock => {
    sock.setEncoding('utf8');
    sock.on('error', () => {}); // the client may hang up as soon as it has sent QUIT
    let buf = '';
    let inData = false;
    sock.write('220 smtp.fake ESMTP\r\n');
    sock.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (inData) {
          if (line === '.') { inData = false; sock.write('250 2.0.0 OK queued\r\n'); } else got.data += line + '\r\n';
          continue;
        }
        got.commands.push(line);
        if (line.startsWith('EHLO')) sock.write('250-smtp.fake at your service\r\n250-AUTH LOGIN PLAIN\r\n250 SMTPUTF8\r\n');
        else if (line.startsWith('AUTH PLAIN ')) {
          const [, , pw] = Buffer.from(line.slice(11), 'base64').toString().split('\0');
          sock.write(pw === pass ? '235 2.7.0 Accepted\r\n' : '535-5.7.8 Username and Password not accepted.\r\n535 5.7.8 Learn more\r\n');
        } else if (line.startsWith('MAIL FROM')) sock.write('250 OK\r\n');
        else if (line.startsWith('RCPT TO')) sock.write(rejectRcpt && line.includes(rejectRcpt) ? '550 5.1.1 No such user\r\n' : '250 OK\r\n');
        else if (line === 'DATA') { inData = true; sock.write('354 Go ahead\r\n'); } else if (line === 'QUIT') { sock.write('221 Bye\r\n'); sock.end(); }
      }
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const connect = (opts, cb) => net.connect({ host: '127.0.0.1', port: server.address().port }, cb);
  return { got, connect, close: () => server.close() };
}

test('sends through SMTP: signs in with the app password, one RCPT per recipient, base64 body', async () => {
  const smtp = await fakeSmtp();
  try {
    await sendEmail({ user: 'sound@gmail.com', pass: 'abcd efgh ijkl mnop', to: ['a@x.com', 'b@y.com'], subject: 'Sound desk: 2 changes', text: 'Line one\nCh 5 → Joji, −10 dB → −6 dB\n', connect: smtp.connect });
    assert.ok(smtp.got.commands.includes('MAIL FROM:<sound@gmail.com>'));
    assert.deepEqual(smtp.got.commands.filter(c => c.startsWith('RCPT')), ['RCPT TO:<a@x.com>', 'RCPT TO:<b@y.com>']);
    const [head, body] = smtp.got.data.split('\r\n\r\n');
    assert.match(head, /Subject: Sound desk: 2 changes/);
    assert.match(head, /To: a@x.com, b@y.com/);
    assert.equal(Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString(), 'Line one\r\nCh 5 → Joji, −10 dB → −6 dB\r\n');
  } finally { smtp.close(); }
});

test('a wrong password says to use an app password; a refused recipient is named', async () => {
  const smtp = await fakeSmtp({ rejectRcpt: 'nobody@x.com' });
  try {
    await assert.rejects(sendEmail({ user: 's@gmail.com', pass: 'normal-password', to: ['a@x.com'], subject: 'x', text: 'x', connect: smtp.connect }), /app password/);
    await assert.rejects(sendEmail({ user: 's@gmail.com', pass: 'abcdefghijklmnop', to: ['nobody@x.com'], subject: 'x', text: 'x', connect: smtp.connect }), /nobody@x\.com/);
    await assert.rejects(sendEmail({ user: '', pass: '', to: ['a@x.com'], subject: 'x', text: 'x' }), /Settings/);
    await assert.rejects(sendEmail({ user: 's@gmail.com', pass: 'p', to: [], subject: 'x', text: 'x' }), /address to send to/);
  } finally { smtp.close(); }
});

test('recipients and headers refuse anything that could smuggle in extra headers', () => {
  assert.deepEqual(parseRecipients('a@x.com, b@y.com; a@x.com'), ['a@x.com', 'b@y.com']);
  assert.throws(() => parseRecipients('a@x.com\r\nBcc: evil@z.com'), /isn't an email address/);
  assert.throws(() => parseRecipients('not-an-address'), /isn't an email address/);
  assert.throws(() => buildMessage({ from: 'a@x.com', to: ['b@y.com'], subject: 'Hi\r\nBcc: z@z.com', text: '' }), /Bad subject/);
  assert.match(buildMessage({ from: 'a@x.com', to: ['b@y.com'], subject: 'Ch 5 → Joji', text: '' }), /Subject: =\?UTF-8\?B\?/);
});

test('the summary email names the dates and the number of changes', () => {
  const s = summaryEmail({ text: '# What changed: 2026-12-13 to 2026-12-20\n\n## Faders\n\n- FOH X32: Ch 5, 0 dB → -3 dB\n', changes: 1, file: 'x' });
  assert.equal(s.subject, 'Sound desk: 1 change, 2026-12-13 to 2026-12-20');
  assert.match(s.text, /Ch 5, 0 dB → -3 dB/);
  assert.equal(summaryEmail({ text: '# What changed: 2026-12-13 to 2026-12-20\n\nNo settings changed between these two services.', changes: 0, file: 'x' }).subject, 'Sound desk: no changes, 2026-12-13 to 2026-12-20');
});

test('Settings saves the Gmail details without ever showing the password; test and summary need the PIN', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-email-'));
  const config = {
    port: 0,
    consoles: { foh: { label: 'FOH X32', host: '' }, mon: { label: 'Monitor X32', host: '' } },
    pins: { team: hashPin('1234') },
    companion: { url: 'http://127.0.0.1:1', buttons: { loadSunday: '', englishEars: '', malayalamEars: '', waves: '' } },
    safety: { foh: {}, mon: {} },
    ai: { provider: 'none', backup: 'none', models: { groq: '', gemini: '' }, keys: { groq: '', gemini: '' } },
    email: { user: '', pass: '', to: [] }
  };
  const sent = [];
  const server = createServer({ config, dataDir: dir, clients: new Map(), history: new History({ dir }), applier: {}, takeSnapshot: () => ({}), restartClients: () => {}, events: new EventEmitter(), sendEmail: async m => { sent.push(m); } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
  try {
    assert.equal((await post('/api/setup', { currentPin: '1234', email: { user: 'not an address' } })).status, 400);
    assert.equal((await post('/api/setup', { currentPin: '1234', email: { to: 'a@x.com, oops' } })).status, 400);
    assert.equal((await post('/api/setup', { currentPin: '1234', email: { user: 'sound@gmail.com', pass: 'abcd efgh ijkl mnop', to: 'a@x.com, b@y.com' } })).status, 200);
    const page = await fetch(base + '/api/setup').then(r => r.text());
    assert.ok(!page.includes('abcdefghijklmnop'));
    assert.deepEqual(JSON.parse(page).email, { user: 'sound@gmail.com', to: ['a@x.com', 'b@y.com'], hasPassword: true });
    // A blank password keeps the saved one.
    assert.equal((await post('/api/setup', { currentPin: '1234', email: { user: 'sound@gmail.com', to: 'a@x.com' } })).status, 200);
    assert.equal(config.email.pass, 'abcdefghijklmnop');
    assert.equal(fs.statSync(path.join(dir, 'config.json')).mode & 0o777, 0o600);

    assert.equal((await post('/api/email/test', { pin: '0000' })).status, 403);
    const t = await post('/api/email/test', { pin: '1234' });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    assert.deepEqual(sent[0].to, ['a@x.com']);
    assert.equal(sent[0].pass, 'abcdefghijklmnop');
    assert.match(sent[0].subject, /test email/);
    // No snapshots yet, so there's no summary to send.
    const s = await post('/api/email/summary', { pin: '1234' });
    assert.equal(s.status, 409);
    assert.match(s.body.error, /two Sundays/);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
