// Checks client mailboxes for 1st Formations / Companies House emails and sends links to Telegram.
// Two modes:
//  - Admin inbox (env MAIL_USER + MAIL_PASSWORD): one mailbox that receives all client mail (forward/catch-all);
//    messages are matched to orders by the recipient address.
//  - Per-order mailbox: the order's email + its stored (encrypted) mailbox password.
// Runs every 2 hours between MAIL_HOUR_FROM and MAIL_HOUR_TO (Asia/Baku, default 11:00 → 02:00) for open orders.
const crypto = require('crypto');
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const { pool } = require('./db');

const SENDERS = /1stformations|companieshouse|company-information\.service\.gov\.uk|gov\.uk/i;
const TZ = 'Asia/Baku';
const env = (k, d) => process.env[k] || d;

// ---------- encryption for stored mailbox passwords ----------
const KEY = crypto.createHash('sha256').update(env('SESSION_SECRET', '') + '|' + env('API_KEY', '') + '|mailbox').digest();
function encrypt(text) {
  if (!text) return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return [iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
}
function decrypt(blob) {
  if (!blob) return null;
  try {
    const [iv, tag, enc] = blob.split('.').map(s => Buffer.from(s, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
  } catch (e) { return null; }
}

function patternPassword(o, pattern) {
  if (!pattern || !o.first_name) return null;
  const first = String(o.first_name).trim().split(/\s+/)[0];
  const First = first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
  return pattern.replace('{First}', First).replace('{first}', first.toLowerCase());
}

// ---------- telegram ----------
async function telegram(text) {
  const token = env('TELEGRAM_BOT_TOKEN'), chat = env('TELEGRAM_CHAT_ID');
  if (!token || !chat) return { ok: false, error: 'TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set' };
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
  });
  const j = await r.json().catch(() => ({}));
  return j.ok ? { ok: true } : { ok: false, error: j.description || ('HTTP ' + r.status) };
}
// Find the chat id after the user has sent /start to the bot.
async function telegramFindChat() {
  const token = env('TELEGRAM_BOT_TOKEN');
  if (!token) return null;
  const r = await fetch(`https://api.telegram.org/bot${token}/getUpdates`);
  const j = await r.json().catch(() => ({}));
  const u = (j.result || []).reverse().find(x => x.message && x.message.chat);
  return u ? { id: u.message.chat.id, name: u.message.chat.first_name || u.message.chat.title || '' } : null;
}

// ---------- link extraction ----------
function extractLinks(mail) {
  const html = mail.html || '';
  const text = mail.text || '';
  const urls = new Set();
  for (const m of html.matchAll(/href="([^"]+)"/gi)) urls.add(m[1].replace(/&amp;/g, '&'));
  for (const m of text.matchAll(/https?:\/\/[^\s<>()"]+/gi)) urls.add(m[0]);
  const all = [...urls].filter(u => /^https?:/i.test(u) && !/unsubscribe|facebook|twitter|linkedin|instagram|youtube|trustpilot|\.png|\.jpg|privacy|cookie/i.test(u));
  // Most relevant first: verification / identity / code links
  const score = u => (/verif|identity|idv|onelogin|personal-code|account\.gov|yoti|onfido|kyc/i.test(u) ? 0 : 1);
  return all.sort((a, b) => score(a) - score(b)).slice(0, 5);
}
// Companies House personal code: 11 characters, letters and digits (shown in the email body)
function extractCode(mail) {
  const t = (mail.text || '').replace(/\s+/g, ' ');
  const m = t.match(/personal (?:verification )?code(?:\s+is)?\s*[:\-]?\s*([A-Z0-9]{11})\b/i);
  if (m) return m[1].toUpperCase();
  // fallback: an 11-character token with both letters and digits in a "personal code" email
  if (/personal (?:verification )?code/i.test(t)) {
    const tok = (t.match(/\b[A-Z0-9]{11}\b/g) || []).find(x => /[A-Z]/.test(x) && /\d/.test(x));
    if (tok) return tok.toUpperCase();
  }
  return null;
}

// ---------- mailbox scan ----------
async function scanMailbox({ user, pass }, sinceDate, filterTo) {
  const client = new ImapFlow({
    host: env('MAIL_HOST'), port: Number(env('MAIL_PORT', 993)), secure: env('MAIL_SECURE', 'true') !== 'false',
    auth: { user, pass }, logger: false, socketTimeout: 60000,
  });
  const found = [];
  await client.connect();
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      const uids = await client.search({ since: sinceDate }, { uid: true });
      for (const uid of (uids || []).slice(-200)) {
        const msg = await client.fetchOne(uid, { source: true, envelope: true }, { uid: true });
        if (!msg) continue;
        const from = (msg.envelope.from || []).map(a => a.address).join(',');
        if (!SENDERS.test(from)) continue;
        const to = [...(msg.envelope.to || []), ...(msg.envelope.cc || [])].map(a => (a.address || '').toLowerCase());
        if (filterTo && !to.some(a => filterTo.includes(a))) continue;
        const mail = await simpleParser(msg.source);
        found.push({
          messageId: msg.envelope.messageId || `${user}:${uid}`,
          from, to, subject: msg.envelope.subject || '', date: msg.envelope.date,
          links: extractLinks(mail), code: extractCode(mail),
        });
      }
    } finally { lock.release(); }
  } finally { await client.logout().catch(() => {}); }
  return found;
}

let running = false;
async function checkAll(reason = 'schedule') {
  if (running) return { skipped: true };
  running = true;
  const summary = { checked: 0, newMessages: 0, errors: [] };
  try {
    if (!env('MAIL_HOST')) throw new Error('MAIL_HOST not set');
    const { rows: orders } = await pool.query(`SELECT * FROM orders WHERE status IN ('submitted','id_check') AND email IS NOT NULL`);
    if (!orders.length) return summary;
    const since = new Date(Date.now() - 1000 * 60 * 60 * 24 * 21); // last 3 weeks
    const results = []; // [order, message]
    // Admin inbox mode
    if (env('MAIL_USER') && env('MAIL_PASSWORD')) {
      try {
        const emails = orders.map(o => o.email.toLowerCase());
        const msgs = await scanMailbox({ user: env('MAIL_USER'), pass: env('MAIL_PASSWORD') }, since, emails);
        for (const m of msgs) for (const o of orders) if (m.to.includes(o.email.toLowerCase())) results.push([o, m]);
        summary.checked++;
      } catch (e) { summary.errors.push('admin inbox: ' + e.message); }
    }
    // Per-order mailbox mode: stored password, otherwise the standard pattern (e.g. "{First}2026." → "Ruslan2026.")
    const { getSettings } = require('./db');
    const st = await getSettings();
    for (const o of orders) {
      const pass = decrypt(o.mailbox_password) || patternPassword(o, st.mailbox_password_pattern);
      if (!pass) continue;
      try {
        const msgs = await scanMailbox({ user: o.email, pass }, since, null);
        for (const m of msgs) results.push([o, m]);
        summary.checked++;
      } catch (e) { summary.errors.push(`${o.email}: ${e.message}`); }
    }
    for (const [o, m] of results) {
      const ins = await pool.query(
        `INSERT INTO mail_seen (message_id, order_id, subject, links, code, received_at) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (message_id, order_id) DO NOTHING RETURNING id`,
        [m.messageId, o.id, m.subject, m.links.join('\n'), m.code, m.date || new Date()]);
      if (!ins.rows.length) continue; // already handled
      summary.newMessages++;
      await pool.query('INSERT INTO order_events(order_id, text) VALUES ($1,$2)', [o.id, `Email: ${m.subject}${m.code ? ' (code found)' : ''}`]);
      if (m.code) await pool.query('UPDATE orders SET pvc=$2, updated_at=now() WHERE id=$1 AND pvc IS NULL', [o.id, m.code]);
      const lines = [`📩 ${o.company_name}`, `${o.first_name} ${o.last_name} · ${o.email}`, `Subject: ${m.subject}`];
      if (m.code) lines.push(`Personal code (PVC): ${m.code}`);
      if (m.links.length) lines.push('', ...m.links.slice(0, 3));
      const t = await telegram(lines.join('\n'));
      if (!t.ok) summary.errors.push('telegram: ' + t.error);
    }
    await pool.query("INSERT INTO settings(key,value) VALUES('mail_last_check',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value",
      [`${new Date().toLocaleString('en-GB', { timeZone: TZ })} Baku (${reason}) — ${summary.checked} mailbox(es), ${summary.newMessages} new${summary.errors.length ? ', errors: ' + summary.errors.join('; ') : ''}`]);
    return summary;
  } catch (e) {
    summary.errors.push(e.message);
    await pool.query("INSERT INTO settings(key,value) VALUES('mail_last_check',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value",
      [`${new Date().toLocaleString('en-GB', { timeZone: TZ })} Baku (${reason}) — error: ${e.message}`]).catch(() => {});
    return summary;
  } finally { running = false; }
}

// Every 10 minutes: run if inside the working hours and 2 hours have passed since the last run.
let lastRun = 0;
function start() {
  const from = Number(env('MAIL_HOUR_FROM', 11)), to = Number(env('MAIL_HOUR_TO', 2)), everyH = Number(env('MAIL_EVERY_HOURS', 2));
  // window may cross midnight (e.g. 11:00 → 02:00)
  const inWindow = h => from < to ? (h >= from && h < to) : (h >= from || h < to);
  setInterval(() => {
    const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: TZ }).format(new Date()));
    if (!inWindow(hour)) return;
    if (Date.now() - lastRun < everyH * 3600 * 1000 - 60000) return;
    lastRun = Date.now();
    checkAll('schedule').catch(e => console.error('mailwatch', e));
  }, 10 * 60 * 1000);
}


// ---------- adm.tools mail webhook (instant, no mailbox password needed) ----------
// Payload: { mailbox, uid, event, from, to, subject, snippet, message_id, ... }
async function handleWebhook(data) {
  if (!data || (data.event && data.event !== 'new')) return { ignored: 'event' };
  const from = String(data.from || '');
  if (!SENDERS.test(from)) return { ignored: 'sender' };
  const mailbox = String(data.mailbox || data.to || '').toLowerCase().trim();
  const { rows } = await pool.query('SELECT * FROM orders WHERE lower(email)=$1 ORDER BY id DESC LIMIT 1', [mailbox]);
  const o = rows[0];
  if (!o) return { ignored: 'no order for ' + mailbox };
  const snippet = String(data.snippet || '');
  const fake = { text: snippet, html: '' };
  const links = extractLinks(fake);
  const code = extractCode(fake);
  const ins = await pool.query(
    `INSERT INTO mail_seen (message_id, order_id, subject, links, code, snippet, received_at) VALUES ($1,$2,$3,$4,$5,$6,now())
     ON CONFLICT (message_id, order_id) DO NOTHING RETURNING id`,
    [data.message_id || `${mailbox}:${data.uid}`, o.id, data.subject || '', links.join('\n'), code, snippet.slice(0, 1000)]);
  if (!ins.rows.length) return { duplicate: true };
  await pool.query('INSERT INTO order_events(order_id, text) VALUES ($1,$2)', [o.id, `Email: ${data.subject || ''}`]);
  if (code) await pool.query('UPDATE orders SET pvc=$2, updated_at=now() WHERE id=$1 AND pvc IS NULL', [o.id, code]);
  const lines = [`📩 ${o.company_name}`, `${o.first_name} ${o.last_name} · ${o.email}`, `From: ${from}`, `Subject: ${data.subject || ''}`];
  if (code) lines.push(`Personal code (PVC): ${code}`);
  if (snippet) lines.push('', snippet.slice(0, 500));
  if (links.length) lines.push('', ...links.slice(0, 3));
  else lines.push('', 'Open the mailbox (WebMail) to click the link.');
  await telegram(lines.join('\n'));
  // If we can log in to this mailbox, fetch the full email for the real links shortly after.
  if (o.mailbox_password) setTimeout(() => checkAll('webhook').catch(() => {}), 30000);
  return { ok: true, order: o.id };
}

module.exports = { patternPassword, start, checkAll, telegram, telegramFindChat, encrypt, decrypt, extractLinks, extractCode, handleWebhook };
