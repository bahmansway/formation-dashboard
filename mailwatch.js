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
  const First = first; // exactly as typed in the dashboard (e.g. "Tarana" → Tarana2026.)
  return pattern.replace('{First}', First).replace('{first}', first.toLowerCase());
}

// ---------- telegram ----------
async function telegram(text) {
  const token = env('TELEGRAM_BOT_TOKEN'), chat = env('TELEGRAM_CHAT_ID');
  if (!token || !chat) return { ok: false, error: 'TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set' };
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true, reply_markup: { inline_keyboard: [[{ text: '✅ Complete', callback_data: 'done' }]] } }),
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
  const all = [...urls].filter(u => /^https?:/i.test(u) && !/unsubscribe|facebook|twitter|linkedin|instagram|youtube|trustpilot|hubspotlinks|vimeo|\.png|\.jpg|privacy|cookie/i.test(u));
  // Most relevant first: verification / identity / code links
  const score = u => (/verif|identity|idv|onelogin|personal-code|account\.gov|yoti|onfido|kyc/i.test(u) ? 0 : 1);
  return all.sort((a, b) => score(a) - score(b)).slice(0, 5);
}
// Companies House personal code: 11 characters, letters and digits (shown in the email body)
function extractCode(mail) {
  const t = (mail.text || '').replace(/\s+/g, ' ');
  // Companies House format: "Your Companies House personal code: CYD-S3RN-2223"
  const m = t.match(/personal (?:verification )?code\s*(?:is)?\s*[:\-]?\s*([A-Z0-9]{3}-?[A-Z0-9]{4}-?[A-Z0-9]{4})\b/i);
  if (m && /\d/.test(m[1]) && /[A-Z]/i.test(m[1])) return m[1].toUpperCase();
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
          text: (mail.text || '').replace(/\s+/g, ' ').slice(0, 4000),
        });
      }
    } finally { lock.release(); }
  } finally { await client.logout().catch(() => {}); }
  return found;
}

// Telegram only for: PVC code, verification rejected, Onfido link to do (or redo), incorporation done.
function classify(m) {
  const from = String(m.from || ''), subj = String(m.subject || ''), text = String(m.text || '');
  const body = subj + ' ' + text.slice(0, 1500);
  const onfido = (m.links || []).find(u => /onfido/i.test(u));
  // 0. 1st Formations order-tracker one-time login code
  if (/1stformations/i.test(from) && /one[- ]time (password|passcode|code)|passcode|sign in(to)? .*order tracker|login code|\bOTP\b/i.test(body)) {
    const otp = (text.match(/\b(\d{6})\b/) || [])[1];
    if (otp) { m.otp = otp; return 'otp'; }
  }
  // 1. Companies House personal code
  if (m.code) return 'pvc';
  // 2. Document / identity rejected → client must redo
  if (/1stformations|onfido/i.test(from) && /reject|unable to accept|different document|could not (be )?verif|verification (has )?failed|not (been )?verified|resubmit|try again/i.test(body)) {
    m.onfido = onfido || (m.links || []).find(u => /sign-in|orders\.1stformations/i.test(u)) || null;
    return 'rejected';
  }
  // 3. Onfido link (first request or reminder) — but not the "we received your successful verification" email
  if (onfido && !/successful id verification|have received your successful|identity has been verified/i.test(body)) { m.onfido = onfido; return 'onfido'; }
  // 4. Company formed. Real signals seen so far:
  //   Companies House: "New registered email address for RUSLAN MIRISHOV LTD (17619824)"
  //   1st Formations:  "Order Ref. 6278048 Order Fulfilment" … "Congratulations! Your new company …"
  const chNum = /companieshouse|gov\.uk/i.test(from) && /registered email address for .+\(([A-Z]{0,2}\d{6,8})\)/i.exec(subj + ' ' + text.slice(0, 400));
  const fulfil = /1stformations/i.test(from) && (/order fulfil+ment/i.test(subj) || /congratulations!? your new company/i.test(text.slice(0, 1500)));
  const incSubj = /incorporated|incorporation (is )?complete|certificate of incorporation|is now registered|has been registered|company (is )?formed/i.test(subj);
  const incText = /(has been|was|successfully) incorporated|certificate of incorporation is attached|your company is now registered/i.test(text.slice(0, 1500));
  if (chNum || fulfil || (/1stformations|companieshouse/i.test(from) && !/order ref[^\n]*confirmed|welcome to|id verification|verification code/i.test(subj) && (incSubj || incText))) {
    const num = chNum ? chNum[1] : (text.match(/(?:company|registration) (?:registration )?(?:number|no\.?)[\s\S]{0,25}?\b((?:[A-Z]{2})?\d{6,8})\b/i) || [])[1];
    m.companyNumber = num ? (num.length < 8 && /^\d+$/.test(num) ? num.padStart(8, '0') : num) : null;
    return 'incorporated';
  }
  return null;
}

// Company formed: set status/number; return the Telegram text only when something new is known
async function incorporatedText(o, number) {
  const before = (await pool.query('SELECT status, company_number FROM orders WHERE id=$1', [o.id])).rows[0] || {};
  await pool.query(`UPDATE orders SET status='incorporated', incorporated_on=COALESCE(incorporated_on, CURRENT_DATE),
    company_number=COALESCE(company_number, $2), updated_at=now() WHERE id=$1`, [o.id, number || null]);
  const newStatus = before.status !== 'incorporated';
  const newNumber = number && !before.company_number;
  if (newStatus) await pool.query('INSERT INTO order_events(order_id, text) VALUES ($1,$2)', [o.id, 'Status → Incorporated (from email)']);
  if (!newStatus && !newNumber) return null;
  const num = number || before.company_number;
  return `✅ Company formed\n${o.company_name}\nCompany number: ${num || '(not in this email yet — will follow)'}\n${o.first_name} ${o.last_name} · ${o.email}${num ? '\nhttps://find-and-update.company-information.service.gov.uk/company/' + num : ''}${o.partner ? '\n\n🤝 Partner: ' + o.partner : ''}`;
}

// Status only moves forward
const ORDER = ['new', 'paid', 'submitted', 'id_check', 'link_received', 'id_verified', 'pvc_submitted', 'incorporated'];
async function advanceStatus(id, to, note) {
  const allowed = ORDER.slice(0, ORDER.indexOf(to));
  const r = await pool.query(`UPDATE orders SET status=$2, updated_at=now() WHERE id=$1 AND status = ANY($3) RETURNING id`, [id, to, allowed]);
  if (r.rows.length) await pool.query('INSERT INTO order_events(order_id, text) VALUES ($1,$2)', [id, note]);
}
// "ID verified" signals: Companies House "Your identity has been verified", or 1st Formations "received your successful ID verification"
function isVerified(m) {
  const t = String(m.subject || '') + ' ' + String(m.text || '').slice(0, 1500);
  return /your identity has been verified|received your successful id verification|id verification (was |has been )?successful|pvc collected/i.test(t);
}
async function markVerified(id) { await advanceStatus(id, 'id_verified', 'Status → PVC received (from email)'); }
// One-off on start: orders whose saved emails already show verification
async function backfillStatuses() {
  const { rows } = await pool.query(`SELECT DISTINCT o.id FROM orders o JOIN mail_seen m ON m.order_id=o.id
    WHERE o.status IN ('submitted','id_check','link_received') AND (m.code IS NOT NULL OR o.pvc IS NOT NULL
      OR m.subject ~* 'identity has been verified' OR m.snippet ~* '(received your successful id verification|identity has been verified)')`);
  for (const r of rows) await markVerified(r.id);
  // orders that already got their Onfido link
  const links = await pool.query(`SELECT DISTINCT o.id FROM orders o JOIN mail_seen m ON m.order_id=o.id
    WHERE o.status IN ('submitted','id_check') AND (m.snippet LIKE '[onfido]%' OR m.snippet LIKE '[rejected]%' OR m.links ~* 'onfido')`);
  for (const r of links.rows) await advanceStatus(r.id, 'link_received', 'Status → Verification link received (from earlier email)');
  // companies already formed (emails seen before this rule existed) → set number/status and announce once
  const formed = await pool.query(`SELECT o.*, m.subject FROM orders o JOIN mail_seen m ON m.order_id=o.id
    WHERE (o.status <> 'incorporated' OR o.company_number IS NULL)
      AND (m.subject ~* 'registered email address for .*\\([A-Z]{0,2}[0-9]{6,8}\\)' OR m.subject ~* 'order fulfil+ment')
    ORDER BY o.id, m.subject ~* 'registered email address' DESC`);
  const done = new Set();
  for (const r of formed.rows) {
    if (done.has(r.id)) continue;
    const num = (/\(([A-Z]{0,2}\d{6,8})\)/.exec(r.subject) || [])[1] || null;
    const t = await incorporatedText(r, num);
    if (num || !formed.rows.some(x => x.id === r.id && /registered email address/i.test(x.subject))) done.add(r.id);
    if (t) { const res = await telegram(t).catch(e => ({ ok: false, error: e.message })); console.log(`telegram incorporated (backfill) order #${r.id}: ${res.ok ? 'sent' : 'FAILED ' + res.error}`); }
  }
  return rows.length + links.rows.length;
}

let running = false;
async function checkAll(reason = 'schedule', onlyOrderId = null) {
  if (running) return { skipped: true };
  if (!onlyOrderId && process.env.ADM_API_TOKEN && process.env.PUBLIC_URL) {
    try { await require('./admtools').syncAllWebhooks(process.env.PUBLIC_URL); } catch (e) { console.error('webhook sync', e.message); }
  }
  running = true;
  const summary = { checked: 0, newMessages: 0, errors: [] };
  try {
    if (!env('MAIL_HOST')) throw new Error('MAIL_HOST not set');
    const { rows: orders } = onlyOrderId
      ? await pool.query('SELECT * FROM orders WHERE id=$1 AND email IS NOT NULL', [onlyOrderId])
      : await pool.query(`SELECT * FROM orders WHERE status IN ('submitted','id_check','link_received','id_verified','pvc_submitted') AND email IS NOT NULL`);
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
      const saved = decrypt(o.mailbox_password);
      // not saved yet: try the standard pattern, then the adm.tools fallback (first name + surname initial + 2026.)
      const tries = saved ? [saved] : [...new Set([patternPassword(o, st.mailbox_password_pattern),
        o.first_name && o.last_name ? `${String(o.first_name).trim()}${String(o.last_name).trim()[0].toUpperCase()}2026.` : null].filter(Boolean))];
      if (!tries.length) continue;
      let err = null;
      for (const pass of tries) {
        try {
          const msgs = await scanMailbox({ user: o.email, pass }, since, null);
          for (const m of msgs) results.push([o, m]);
          summary.checked++;
          if (!saved) {   // remember the password that worked, so it shows on the order page
            await pool.query('UPDATE orders SET mailbox_password=$2 WHERE id=$1 AND mailbox_password IS NULL', [o.id, encrypt(pass)]);
            await pool.query('INSERT INTO order_events(order_id, text) VALUES ($1,$2)', [o.id, 'Mailbox password saved on the order (login worked)']);
          }
          err = null; break;
        } catch (e) { err = e; }
      }
      if (err) summary.errors.push(`${o.email}: ${err.message}`);
    }
    for (const [o, m] of results) {
      const kind = classify(m);
      const ins = await pool.query(
        `INSERT INTO mail_seen (message_id, order_id, subject, links, code, snippet, received_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (message_id, order_id) DO NOTHING RETURNING id`,
        [m.messageId, o.id, m.subject, m.links.join('\n'), m.code, (kind ? '[' + kind + '] ' : '') + (m.text || '').slice(0, 300), m.date || new Date()]);
      if (!ins.rows.length) {
        // Seen before: if we can now read a code we missed earlier, save it and notify once.
        if (kind === 'pvc') {
          const upd = await pool.query(`UPDATE mail_seen SET code=$3 WHERE message_id=$1 AND order_id=$2 AND code IS NULL RETURNING id`, [m.messageId, o.id, m.code]);
          if (!upd.rows.length) continue;
        } else continue;
      }
      summary.newMessages++;
      await pool.query('INSERT INTO order_events(order_id, text) VALUES ($1,$2)', [o.id, `Email: ${m.subject}${kind ? ' [' + kind + ']' : ''}`]);
      if (kind === 'onfido') await advanceStatus(o.id, 'link_received', 'Status → Verification link received (from email)');
      if (isVerified(m) || kind === 'pvc') await markVerified(o.id);
      if (!kind) continue; // saved on the order, but not sent to Telegram
      const head = `${o.company_name}\n${o.first_name} ${o.last_name} · ${o.email}`;
      // address given to 1st Formations — the client must prove this address in the Onfido check
      const addr = [o.address_line1, o.address_line2, o.city, o.postcode, o.country].filter(Boolean).join(', ');
      const addrBlock = `\n\n🏠 Address on the application:\n${addr || '(no address on the order)'}`;
      let text;
      if (kind === 'otp') {
        await pool.query('UPDATE orders SET last_otp=$2, last_otp_at=now() WHERE id=$1', [o.id, m.otp]);
        text = `🔐 Login code: ${m.otp}\n${o.company_name} · ${o.email}\n(1st Formations order tracker, valid a few minutes)`;
      } else if (kind === 'rejected') {
        text = `❌ Verification NOT accepted — client must redo it\n${head}\n\nSubject: ${m.subject}${m.reason ? '\n' + m.reason.trim().slice(0, 300) : ''}${m.onfido ? '\n\n' + m.onfido : ''}\n\nSend this to the client again.${addrBlock}`;
      } else if (kind === 'onfido') {
        text = `🪪 ID verification link\n${head}\nSubject: ${m.subject}\n\n${m.onfido}\n\nForward this link to the client.${addrBlock}`;
      } else if (kind === 'pvc') {
        await pool.query('UPDATE orders SET pvc=$2, updated_at=now() WHERE id=$1', [o.id, m.code]);
        text = `🔑 Personal code (PVC) — identity verified\n${head}\n\n${m.code}\n\nEnter it in the client's 1st Formations account.`;
      } else if (kind === 'incorporated') {
        text = await incorporatedText(o, m.companyNumber);
        if (!text) continue; // already announced with this number
      }
      if (o.partner && !text.includes('🤝 Partner')) text += '\n\n🤝 Partner: ' + o.partner;
      // No repeats: 1st Formations re-sends the same verification email every day until the client finishes.
      // Onfido link / not-verified: only when it changes from the last one sent; PVC: once per order.
      if (['onfido', 'rejected', 'pvc'].includes(kind)) {
        const last = (await pool.query(
          "SELECT text FROM order_events WHERE order_id=$1 AND text = ANY($2) ORDER BY at DESC, id DESC LIMIT 1",
          [o.id, kind === 'pvc' ? ['Telegram ✓ pvc'] : ['Telegram ✓ onfido', 'Telegram ✓ rejected']])).rows[0];
        if (last && last.text === `Telegram ✓ ${kind}`) { console.log(`telegram ${kind} order #${o.id}: skipped (already sent)`); continue; }
      }
      let t;
      try { t = await telegram(text); } catch (e) { t = { ok: false, error: e.message }; }
      if (!t.ok) {
        // one retry after a short pause (Telegram/network hiccups)
        await new Promise(r => setTimeout(r, 3000));
        try { t = await telegram(text); } catch (e) { t = { ok: false, error: e.message }; }
      }
      console.log(`telegram ${kind} order #${o.id}: ${t.ok ? 'sent' : 'FAILED ' + t.error}`);
      await pool.query('INSERT INTO order_events(order_id, text) VALUES ($1,$2)', [o.id, t.ok ? `Telegram ✓ ${kind}` : `Telegram ✗ ${kind}: ${t.error}`]);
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
  backfillStatuses().then(n => n && console.log('mailwatch: marked', n, 'order(s) ID verified')).catch(e => console.error('backfill', e.message));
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
  const { rows } = await pool.query('SELECT id FROM orders WHERE lower(email)=$1 ORDER BY id DESC LIMIT 1', [mailbox]);
  if (!rows[0]) return { ignored: 'no order for ' + mailbox };
  // The webhook only carries a preview, so read the full email from that mailbox now (links, code).
  const id = rows[0].id;
  setTimeout(function retry(n = 0) {
    checkAll('webhook', id).then(r => { if (r && r.skipped && n < 10) setTimeout(() => retry(n + 1), 20000); }).catch(() => {});
  }, 15000);
  return { ok: true, order: id };
}

// Latest N emails of one mailbox (any sender) for the Telegram bot
async function latestEmails(user, pass, n = 6) {
  const client = new ImapFlow({ host: env('MAIL_HOST'), port: Number(env('MAIL_PORT', 993)), secure: env('MAIL_SECURE', 'true') !== 'false', auth: { user, pass }, logger: false, socketTimeout: 60000 });
  const out = [];
  await client.connect();
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      const total = client.mailbox.exists || 0;
      if (total) {
        for await (const msg of client.fetch(`${Math.max(1, total - n + 1)}:*`, { envelope: true, source: true })) {
          const parsed = await simpleParser(msg.source);
          const m = { from: (msg.envelope.from || []).map(a => a.address).join(','), subject: msg.envelope.subject || '(no subject)', date: msg.envelope.date,
            links: extractLinks(parsed), code: extractCode(parsed), text: (parsed.text || '').replace(/\s+/g, ' ').slice(0, 4000) };
          classify(m);
          out.push(m);
        }
      }
    } finally { lock.release(); }
  } finally { await client.logout().catch(() => {}); }
  return out.reverse();
}

// Search client mailboxes (every folder) for 1st Formations emails matching a text.
// statuses: order statuses to include (null = all); returns one row per order: hits, or the error.
async function searchMailboxes(re, statuses, sinceDate = new Date(Date.now() - 120 * 86400000)) {
  const st = await require('./db').getSettings();
  const orders = (await pool.query(`SELECT * FROM orders WHERE email IS NOT NULL AND email <> ''${statuses ? ' AND status = ANY($1)' : ''} ORDER BY id`, statuses ? [statuses] : [])).rows;
  const out = [];
  for (const o of orders) {
    const saved = decrypt(o.mailbox_password);
    const tries = saved ? [saved] : [...new Set([patternPassword(o, st.mailbox_password_pattern),
      o.first_name && o.last_name ? `${String(o.first_name).trim()}${String(o.last_name).trim()[0].toUpperCase()}2026.` : null].filter(Boolean))];
    let row = { id: o.id, company: o.company_name, name: `${o.first_name} ${o.last_name}`, email: o.email, status: o.status, archived: o.archived, partner: o.partner, hits: [], error: null };
    let ok = false;
    for (const pass of tries) {
      const client = new ImapFlow({ host: env('MAIL_HOST'), port: Number(env('MAIL_PORT', 993)), secure: env('MAIL_SECURE', 'true') !== 'false', auth: { user: o.email, pass }, logger: false, socketTimeout: 60000 });
      try {
        await client.connect();
        const boxes = (await client.list()).map(b => b.path);
        for (const box of boxes) {
          let lock;
          try { lock = await client.getMailboxLock(box); } catch (e) { continue; }
          try {
            const uids = await client.search({ since: sinceDate }, { uid: true });
            for (const uid of uids || []) {
              const msg = await client.fetchOne(uid, { source: true, envelope: true }, { uid: true });
              if (!msg) continue;
              const from = (msg.envelope.from || []).map(a => a.address).join(',');
              if (!/1stformations/i.test(from)) continue;
              const mail = await simpleParser(msg.source);
              const text = (msg.envelope.subject || '') + ' ' + (mail.text || '');
              if (re.test(text)) {
                const body = (mail.text || '').replace(/\s+/g, ' ');
                const at = body.search(/thank you|we kindly|we need|please/i);
                row.hits.push({ folder: box, date: msg.envelope.date, subject: msg.envelope.subject || '', from,
                  poaFailed: /proof of address submission was unsuccessful/i.test(body), idVerified: /ID has been successfully verified/i.test(body), poaAny: /proof of address|utility bill|bank statement|alternative document/i.test(body),
                  excerpt: body.slice(Math.max(0, at), Math.max(0, at) + 260) });
              }
            }
          } finally { lock.release(); }
        }
        ok = true;
      } catch (e) { row.error = e.authenticationFailed ? 'login failed' : (e.message || String(e)); }
      finally { await client.logout().catch(() => {}); }
      if (ok) { row.error = null; break; }
    }
    out.push(row);
  }
  return out;
}

module.exports = { searchMailboxes, backfillStatuses, advanceStatus, latestEmails, classify, patternPassword, start, checkAll, telegram, telegramFindChat, encrypt, decrypt, extractLinks, extractCode, handleWebhook };
