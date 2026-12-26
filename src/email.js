// Sending the weekly summary by email through Gmail, with no packages: a small SMTP client over TLS
// (smtp.gmail.com, port 465). Gmail needs an app password (Google Account → Security →
// 2-Step Verification → App passwords), not the account's normal password.
import tls from 'node:tls';

export const EMAIL_OK = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]+$/;

/** A list of addresses from "a@x.com, b@y.com" or an array; throws on anything that isn't one. */
export function parseRecipients(v) {
  const list = (Array.isArray(v) ? v : String(v ?? '').split(/[,;\s]+/)).map(s => String(s).trim()).filter(Boolean);
  for (const a of list) if (!EMAIL_OK.test(a)) throw new Error(`"${a}" isn't an email address`);
  if (list.length > 20) throw new Error('At most 20 recipients');
  return [...new Set(list)];
}

const b64 = s => Buffer.from(s, 'utf8').toString('base64');
const header = s => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);

/** The message as sent: headers, then the body in base64 lines (no dot-stuffing needed). */
export function buildMessage({ from, to, subject, text, date = new Date() }) {
  if (/[\r\n]/.test(subject)) throw new Error('Bad subject');
  const body = b64(text.replace(/\r?\n/g, '\r\n')).replace(/.{1,76}/g, '$&\r\n');
  return [
    `From: Sound desk bridge <${from}>`,
    `To: ${to.join(', ')}`,
    `Subject: ${header(subject)}`,
    `Date: ${date.toUTCString()}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    body
  ].join('\r\n');
}

/**
 * Send one email. Resolves on success; rejects with a message a person can act on.
 * @param {object} o
 * @param {string} o.user    the Gmail address (also the sender)
 * @param {string} o.pass    its app password
 * @param {string[]} o.to
 * @param {string} o.subject
 * @param {string} o.text
 * @param {Function} [o.connect]  for tests: (opts, onConnect) => socket (default tls.connect)
 */
export function sendEmail({ user, pass, to, subject, text, host = 'smtp.gmail.com', port = 465, connect = tls.connect, timeoutMs = 20000 }) {
  if (!user || !pass) return Promise.reject(new Error('Save the Gmail address and app password in Settings first (Weekly summary email).'));
  if (!to?.length) return Promise.reject(new Error('Add at least one address to send to in Settings (Weekly summary email).'));
  const message = buildMessage({ from: user, to, subject, text });
  const appPass = String(pass).replace(/\s+/g, ''); // Google shows it in groups of four

  return new Promise((resolve, reject) => {
    let buf = '';
    let lines = [];
    let waiting = null;
    const replies = [];
    let done = false;
    const sock = connect({ host, port, servername: host }, () => {});
    const finish = err => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      // After QUIT, close politely so the server's goodbye isn't cut off; on an error, just drop it.
      if (err) sock.destroy(); else sock.end();
      err ? reject(err) : resolve({ ok: true });
    };
    const timer = setTimeout(() => finish(new Error("Gmail didn't answer in time. Check the Mac's internet connection.")), timeoutMs);
    sock.setEncoding('utf8');
    sock.on('error', e => finish(new Error(`Couldn't reach Gmail (${e.code || e.message}). Check the Mac's internet connection.`)));
    sock.on('close', () => finish(new Error('Gmail closed the connection before the email was sent.')));
    sock.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        lines.push(line);
        // A reply ends on a line whose 4th character is a space ("250 OK"); "250-" lines continue it.
        if (/^\d{3}( |$)/.test(line)) {
          const reply = { code: Number(line.slice(0, 3)), text: lines.join('\n') };
          lines = [];
          if (waiting) { const w = waiting; waiting = null; w(reply); } else replies.push(reply);
        }
      }
    });
    const read = () => (replies.length ? Promise.resolve(replies.shift()) : new Promise(r => { waiting = r; }));
    const cmd = async (line, ok, explain) => {
      if (line !== null) sock.write(line + '\r\n');
      const reply = await read();
      if (!ok.includes(reply.code)) throw new Error(explain ? explain(reply) : `Gmail said: ${reply.text.split('\n').pop()}`);
      return reply;
    };
    const authFail = r => (r.code === 535 || r.code === 534
      ? 'Gmail refused the sign-in. Use an app password for this Gmail account (Google Account → Security → 2-Step Verification → App passwords), not its normal password.'
      : `Gmail refused the sign-in: ${r.text.split('\n').pop()}`);

    (async () => {
      await cmd(null, [220]);
      await cmd('EHLO bridge.local', [250]);
      await cmd(`AUTH PLAIN ${Buffer.from(`\0${user}\0${appPass}`).toString('base64')}`, [235], authFail);
      await cmd(`MAIL FROM:<${user}>`, [250]);
      for (const a of to) await cmd(`RCPT TO:<${a}>`, [250, 251], r => `Gmail wouldn't send to ${a}: ${r.text.split('\n').pop()}`);
      await cmd('DATA', [354]);
      await cmd(message + '\r\n.', [250]);
      sock.write('QUIT\r\n');
      finish();
    })().catch(finish);
  });
}

/** Subject and body for a weekly summary from History.weeklySummary(). */
export function summaryEmail(summary) {
  const m = /^# What changed: (\S+) to (\S+)/.exec(summary.text || '');
  const span = m ? `${m[1]} to ${m[2]}` : 'this week';
  const n = summary.changes;
  return {
    subject: n ? `Sound desk: ${n} change${n === 1 ? '' : 's'}, ${span}` : `Sound desk: no changes, ${span}`,
    text: `${summary.text.trim()}\n\nCompared between the after-service snapshots of both X32s. The same list is on the bridge's History page.\n`
  };
}
