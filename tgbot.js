// Telegram bot commands (long polling). Only answers the owner's chat (TELEGRAM_CHAT_ID).
//  📊 Status  — all orders by status, open ones with their last email
//  📬 Mailbox — pick a client, see the latest emails in their mailbox (with Onfido link / PVC / login code)
const { pool, getSettings } = require('./db');
const mail = require('./mailwatch');

const env = k => process.env[k];
const STATUS = { new: 'New', paid: 'Paid', submitted: 'Details submitted', id_check: 'Waiting ID', link_received: '🪪 Link received', id_verified: '🔑 PVC received', pvc_submitted: '📨 PVC submitted', incorporated: 'Incorporated', cancelled: 'Cancelled' };
const KEYBOARD = { keyboard: [[{ text: '📊 Status' }, { text: '📬 Mailbox' }]], resize_keyboard: true };

async function call(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env('TELEGRAM_BOT_TOKEN')}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
  });
  return r.json().catch(() => ({}));
}
const DONE = [{ text: '✅ Complete', callback_data: 'done' }];
const send = async (text, extra = {}) => {
  const r = await call('sendMessage', { chat_id: String(env('TELEGRAM_CHAT_ID')).trim(), text: text.slice(0, 4000), disable_web_page_preview: true, ...extra });
  if (!r.ok) console.error('tgbot sendMessage:', r.description);
  return r;
};
const ago = d => { if (!d) return ''; const m = Math.round((Date.now() - new Date(d)) / 60000); return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };

async function statusText() {
  const { rows } = await pool.query(`SELECT o.*, (SELECT subject FROM mail_seen m WHERE m.order_id=o.id ORDER BY received_at DESC LIMIT 1) AS last_subject,
    (SELECT received_at FROM mail_seen m WHERE m.order_id=o.id ORDER BY received_at DESC LIMIT 1) AS last_at FROM orders o WHERE NOT o.archived ORDER BY o.id DESC LIMIT 200`);
  const counts = {};
  rows.forEach(o => { counts[o.status] = (counts[o.status] || 0) + 1; });
  const lines = ['📊 Orders: ' + Object.entries(counts).map(([k, n]) => `${STATUS[k] || k} ${n}`).join(' · ')];
  const open = rows.filter(o => !['incorporated', 'cancelled'].includes(o.status));
  if (open.length) lines.push('');
  open.slice(0, 25).forEach(o => {
    lines.push(`#${o.id} ${o.company_name} — ${STATUS[o.status] || o.status}${o.order_ref ? ' · 1F ' + o.order_ref : ''}${o.pvc ? ' · PVC ✓' : ''}${o.partner ? ' · 🤝 ' + o.partner : ''}`);
    if (o.last_subject) lines.push(`   ✉️ ${o.last_subject.slice(0, 70)} (${ago(o.last_at)})`);
  });
  const done = rows.filter(o => o.status === 'incorporated').slice(0, 5);
  if (done.length) { lines.push('', 'Latest incorporated:'); done.forEach(o => lines.push(`✅ ${o.company_name}${o.company_number ? ' · ' + o.company_number : ''}`)); }
  return lines.join('\n');
}

async function mailboxPicker() {
  const { rows } = await pool.query(`SELECT id, company_name, email, status FROM orders WHERE email IS NOT NULL AND NOT archived
    ORDER BY (status IN ('incorporated','cancelled')), id DESC LIMIT 30`);
  if (!rows.length) return send('No orders with a mailbox yet.');
  return send('📬 Whose mailbox?', {
    reply_markup: { inline_keyboard: [...rows.map(o => [{ text: `#${o.id} ${o.company_name.replace(/ LTD$/, '')} · ${STATUS[o.status] || o.status}`, callback_data: 'mb:' + o.id }]), DONE] },
  });
}

async function mailboxText(id) {
  const { rows } = await pool.query('SELECT * FROM orders WHERE id=$1', [id]);
  const o = rows[0];
  if (!o) return 'Order not found';
  const st = await getSettings();
  const pass = mail.decrypt(o.mailbox_password) || mail.patternPassword(o, st.mailbox_password_pattern);
  let list;
  try { list = await mail.latestEmails(o.email, pass, 6); }
  catch (e) { return `📬 ${o.email}\nCould not open the mailbox: ${e.message}`; }
  const lines = [`📬 ${o.company_name}`, o.email, ''];
  if (!list.length) lines.push('Mailbox is empty.');
  list.forEach(m => {
    lines.push(`• ${new Date(m.date).toLocaleString('en-GB', { timeZone: 'Asia/Baku', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} — ${m.subject}`);
    lines.push(`  from ${m.from}`);
    if (m.otp) lines.push(`  🔐 Login code: ${m.otp}`);
    if (m.code) lines.push(`  🔑 PVC: ${m.code}`);
    if (m.onfido) lines.push(`  🪪 ${m.onfido}`);
  });
  return lines.join('\n');
}

let offset = 0, started = false;
async function loop() {
  while (true) {
    try {
      const j = await call('getUpdates', { offset, timeout: 50, allowed_updates: ['message', 'callback_query'] });
      if (!j.ok) { console.error('tgbot getUpdates:', j.error_code, j.description); await new Promise(r => setTimeout(r, 10000)); continue; }
      if ((j.result || []).length) console.log('tgbot updates:', j.result.length);
      for (const u of j.result || []) {
        offset = u.update_id + 1;
        const chatId = String((u.message && u.message.chat.id) || (u.callback_query && u.callback_query.message.chat.id) || '');
        if (chatId !== String(env('TELEGRAM_CHAT_ID') || '').trim()) { console.log('tgbot: ignored chat', chatId); continue; } // only the owner
        if (u.callback_query) {
          const cq = u.callback_query, msg = cq.message;
          if (cq.data === 'done') {
            await call('answerCallbackQuery', { callback_query_id: cq.id, text: 'Done ✅' });
            const del = await call('deleteMessage', { chat_id: msg.chat.id, message_id: msg.message_id });
            // Telegram only lets bots delete messages younger than 48 h: older ones are folded to one line instead
            if (!del.ok) await call('editMessageText', { chat_id: msg.chat.id, message_id: msg.message_id, text: '✅ ' + String(msg.text || '').split('\n')[0].slice(0, 200) });
            continue;
          }
          await call('answerCallbackQuery', { callback_query_id: cq.id, text: 'Opening mailbox…' });
          const m = /^mb:(\d+)$/.exec(cq.data || '');
          if (m) await send(await mailboxText(m[1]), { reply_markup: { inline_keyboard: [DONE] } });
          continue;
        }
        const t = String(u.message.text || '').trim().toLowerCase();
        // keep the chat clean: remove the button press itself
        if (/status|mail/.test(t)) call('deleteMessage', { chat_id: u.message.chat.id, message_id: u.message.message_id }).catch(() => {});
        if (t.includes('status')) await send(await statusText(), { reply_markup: { inline_keyboard: [DONE] } });
        else if (t.includes('mail')) await mailboxPicker();
        else await send('Choose: 📊 Status or 📬 Mailbox', { reply_markup: KEYBOARD });
      }
    } catch (e) {
      console.error('tgbot', e.message);
      await new Promise(r => setTimeout(r, 5000));
    }
  }
}

function start() {
  if (started || !env('TELEGRAM_BOT_TOKEN') || !env('TELEGRAM_CHAT_ID')) return;
  started = true;
  console.log('tgbot: starting');
  // a webhook on the bot would block getUpdates
  call('deleteWebhook', { drop_pending_updates: false }).then(r => console.log('tgbot deleteWebhook:', r.ok, r.description || '')).catch(() => {});
  call('setMyCommands', { commands: [{ command: 'status', description: 'All orders and statuses' }, { command: 'mail', description: "Read a client's mailbox" }] }).catch(() => {});
  loop();
}

module.exports = { start, statusText, mailboxText };
