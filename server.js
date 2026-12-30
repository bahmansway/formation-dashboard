const express = require('express');
const crypto = require('crypto');
const path = require('path');
const AdmZip = require('adm-zip');
const { pool, init, getSettings, DEFAULT_SETTINGS, partnerName } = require('./db');
const V = require('./views');
const { generateKyc } = require('./wording');
const mail = require('./mailwatch');
const adm = require('./admtools');
const bot = require('./tgbot');

const app = express();
app.set('trust proxy', true);
app.use(express.urlencoded({ extended: false }));
app.use('/orders/from-passport', express.json({ limit: '25mb' }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '30d' }));

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin';
const API_KEY = process.env.API_KEY || 'dev-key';
const SECRET = process.env.SESSION_SECRET || ADMIN_PASSWORD + API_KEY;
const sign = v => crypto.createHmac('sha256', SECRET).update(v).digest('hex');
const SESSION = sign('admin-session');

const ORDER_FIELDS = ['company_name', 'sic_code', 'title', 'first_name', 'last_name', 'dob', 'email', 'phone', 'nationality',
  'address_line1', 'address_line2', 'city', 'postcode', 'country',
  'kyc_relationship', 'kyc_purpose', 'kyc_funding', 'kyc_countries', 'kyc_address_reason', 'kyc_trading_start',
  'order_ref', 'company_number', 'incorporated_on', 'price', 'cost', 'paid_on', 'notes', 'status', 'pvc', 'residence_card', 'partner'];
const NUMERIC = ['price', 'cost'];
const DATES = ['dob', 'incorporated_on', 'paid_on'];
const STATUS_KEYS = V.STATUSES.map(s => s[0]);

function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(p => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
}
function auth(req, res, next) {
  if (cookies(req).fd_session === SESSION) return next();
  res.redirect('/login');
}
function apiAuth(req, res, next) {
  const key = req.get('x-api-key') || '';
  const a = Buffer.from(key), b = Buffer.from(API_KEY);
  if (a.length === b.length && crypto.timingSafeEqual(a, b)) return next();
  res.status(401).json({ error: 'bad api key' });
}
const baseUrl = req => process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;

function clean(body) {
  const o = {};
  for (const f of ORDER_FIELDS) {
    if (!(f in body)) continue;
    let v = typeof body[f] === 'string' ? body[f].trim() : body[f];
    if (v === '') v = null;
    if (v !== null && NUMERIC.includes(f)) v = Number(v);
    if (v !== null && NUMERIC.includes(f) && !isFinite(v)) v = null;
    if (v !== null && DATES.includes(f) && !/^\d{4}-\d{2}-\d{2}$/.test(v)) v = null;
    if (f === 'status' && !STATUS_KEYS.includes(v)) continue;
    o[f] = v;
  }
  if (o.first_name !== undefined || o.last_name !== undefined) {
    if (!o.company_name && (o.first_name || o.last_name)) {
      o.company_name = `${o.first_name || ''} ${o.last_name || ''} LTD`.replace(/\s+/g, ' ').trim().toUpperCase();
    }
  }
  if (o.company_name) o.company_name = o.company_name.toUpperCase();
  if (o.partner) o.partner = partnerName(o.partner);
  if ('residence_card' in body) o.residence_card = [].concat(body.residence_card).includes('yes') ? 'yes' : 'no';
  return o;
}

async function withDefaults(o) {
  const s = await getSettings();
  const kyc = generateKyc(s); // fresh, sensible wording for every order
  for (const k of Object.keys(kyc)) if (o[k] == null) o[k] = kyc[k];
  if (o.sic_code == null) o.sic_code = s.default_sic;
  if (o.cost == null && s.default_cost) o.cost = Number(s.default_cost);
  if (o.price == null && s.default_price) o.price = Number(s.default_price);
  return o;
}

async function insertOrder(o, source) {
  const keys = Object.keys(o);
  const { rows } = await pool.query(
    `INSERT INTO orders (source, ${keys.join(',')}) VALUES ($1, ${keys.map((_, i) => '$' + (i + 2)).join(',')}) RETURNING id`,
    [source, ...keys.map(k => o[k])]);
  await logEvent(rows[0].id, source === 'client' ? 'Client submitted the form' : 'Order created');
  return rows[0].id;
}
async function updateOrder(id, o) {
  const keys = Object.keys(o);
  if (!keys.length) return;
  const before = await getOrder(id);
  await pool.query(`UPDATE orders SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')}, updated_at=now() WHERE id=$1`, [id, ...keys.map(k => o[k])]);
  if (before && o.status && o.status !== before.status) await logEvent(id, `Status → ${V.statusLabel(o.status)}`);
}
async function getOrder(id) {
  const { rows } = await pool.query('SELECT * FROM orders WHERE id=$1', [id]);
  return safe(rows[0]);
}
function safe(o) {
  if (!o) return o;
  const { mailbox_password, ...rest } = o;
  rest.has_mailbox_password = !!mailbox_password;
  return rest;
}
const logEvent = (id, text) => pool.query('INSERT INTO order_events(order_id, text) VALUES ($1,$2)', [id, text]);

app.param('id', (req, res, next, id) => /^\d+$/.test(id) ? next() : res.status(404).send('Not found'));

// ---------- auth ----------
app.get('/login', (req, res) => res.send(V.loginPage()));
app.post('/login', (req, res) => {
  if ((req.body.password || '') !== ADMIN_PASSWORD) return res.status(401).send(V.loginPage('Wrong password'));
  res.setHeader('Set-Cookie', `fd_session=${SESSION}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${req.secure ? '; Secure' : ''}`);
  res.redirect('/');
});
app.get('/logout', (req, res) => { res.setHeader('Set-Cookie', 'fd_session=; Path=/; Max-Age=0'); res.redirect('/login'); });

// ---------- public client form ----------
app.get('/apply', async (req, res) => res.send(V.applyPage({}, null, await getSettings())));
app.post('/apply', async (req, res, next) => {
  try {
    const body = { ...req.body };
    delete body.status; delete body.price; delete body.cost; delete body.order_ref; delete body.company_number; delete body.notes;
    const o = clean(body);
    const st = await getSettings();
    const required = ['partner', 'title', 'first_name', 'last_name', 'dob', 'nationality'];
    o.residence_card = [].concat(req.body.residence_card || []).includes('yes') ? 'yes' : 'no';
    if (o.residence_card === 'yes' && ['address_line1', 'address_line2', 'city', 'postcode', 'country'].some(k => !o[k])) {
      return res.status(400).send(V.applyPage(req.body, 'Ünvanı tam doldurun / Fill in the full address', st));
    }
    if (o.residence_card !== 'yes') ['address_line1', 'address_line2', 'city', 'postcode', 'country'].forEach(k => { delete o[k]; });
    if (required.some(k => !o[k])) return res.status(400).send(V.applyPage(req.body, 'Bütün vacib xanaları doldurun / Fill in all required fields', st));
    await insertOrder(await withDefaults(o), 'client');
    res.send(V.thanksPage(st));
  } catch (e) { next(e); }
});

// ---------- admin pages ----------
// Manual status steps (only where the step is done by hand): PVC received → PVC submitted
const MANUAL_NEXT = { id_verified: 'pvc_submitted' };
app.post('/orders/:id/next-status', auth, async (req, res, next) => {
  try {
    const o = (await pool.query('SELECT status FROM orders WHERE id=$1', [req.params.id])).rows[0];
    const to = o && MANUAL_NEXT[o.status];
    if (to) {
      await pool.query('UPDATE orders SET status=$2, updated_at=now() WHERE id=$1', [req.params.id, to]);
      await pool.query('INSERT INTO order_events(order_id, text) VALUES($1,$2)', [req.params.id, 'Status → PVC submitted to 1st Formations (marked by hand)']);
    }
    res.redirect('/orders/' + req.params.id);
  } catch (e) { next(e); }
});
app.post('/orders/:id/archive', auth, async (req, res, next) => {
  try {
    const on = req.body.archived === '1';
    await pool.query('UPDATE orders SET archived=$2 WHERE id=$1', [req.params.id, on]);
    await pool.query('INSERT INTO order_events(order_id, text) VALUES($1,$2)', [req.params.id, on ? 'Completed — archived' : 'Restored from archive']);
    if (req.get('X-Fd')) return res.json({ ok: true, archived: on });
    const back = String(req.body.back || '/');
    res.redirect(back.startsWith('/') && !back.startsWith('//') ? back : '/');
  } catch (e) { next(e); }
});
app.get('/', auth, async (req, res, next) => {
  try {
    const q = (req.query.q || '').trim();
    const status = STATUS_KEYS.includes(req.query.status) ? req.query.status : '';
    const archived = req.query.archived === '1';
    const where = [archived ? 'archived' : 'NOT archived'], args = [];
    if (status && !archived) { args.push(status); where.push(`status=$${args.length}`); }
    const partner = (req.query.partner || '').trim();
    if (partner) { args.push(partner); where.push(`partner=$${args.length}`); }
    if (q) { args.push('%' + q + '%'); where.push(`(company_name ILIKE $${args.length} OR first_name ILIKE $${args.length} OR last_name ILIKE $${args.length} OR email ILIKE $${args.length} OR order_ref ILIKE $${args.length})`); }
    const { rows } = await pool.query(`SELECT * FROM orders ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 500`, args);
    const c = await pool.query('SELECT status, count(*)::int n FROM orders WHERE NOT archived GROUP BY status');
    const ac = (await pool.query('SELECT count(*)::int n FROM orders WHERE archived')).rows[0].n;
    const counts = Object.fromEntries(c.rows.map(r => [r.status, r.n]));
    const pl = (await pool.query("SELECT DISTINCT partner FROM orders WHERE partner IS NOT NULL AND partner <> '' ORDER BY 1")).rows.map(r => r.partner);
    res.send(V.dashboard(rows, counts, q, status, partner, pl, archived, ac));
  } catch (e) { next(e); }
});

// Passport photo → new order (reads the MRZ lines). Phone gets a random 9-digit placeholder.
app.post('/orders/from-passport', auth, async (req, res) => {
  try {
    const m = /^data:image\/[a-z]+;base64,(.+)$/i.exec(String(req.body.image || ''));
    if (!m) return res.status(400).json({ error: 'No image received' });
    const P = require('./passport');
    const p = await P.readPassport(Buffer.from(m[1], 'base64'));
    if (!p || !p.surname || !p.given) return res.json({ error: 'Could not read the passport. Make sure the two lines with <<< at the bottom are sharp and fully in the photo.' });
    const f = P.toOrder(p);
    const dup = (await pool.query('SELECT id FROM orders WHERE lower(first_name)=lower($1) AND lower(last_name)=lower($2) AND dob=$3 LIMIT 1', [f.first_name, f.last_name, f.dob])).rows[0];
    if (dup) return res.json({ id: dup.id, duplicate: true, name: `${f.first_name} ${f.last_name}` });
    const id = await insertOrder(await withDefaults(clean({ ...f, status: 'new' })), 'passport');
    await logEvent(id, `Read from passport photo: ${f.first_name} ${f.last_name}, born ${f.dob}, ${p.nationalityCode}${p.checks.doc ? '' : ' (check digits did not all match — check the details)'} · phone is a random placeholder`);
    res.json({ id, name: `${f.first_name} ${f.last_name}`, warn: !p.checks.doc || !f.nationality });
  } catch (e) { console.error('passport', e.message); res.status(500).json({ error: 'Reading failed: ' + e.message }); }
});
const partnersFor = async () => (await pool.query("SELECT DISTINCT partner FROM orders WHERE partner IS NOT NULL AND partner <> '' ORDER BY 1")).rows.map(r => r.partner);
app.get('/orders/new', auth, async (req, res) => { const o = await withDefaults({ status: 'new' }); o.__partners = await partnersFor(); res.send(V.orderForm(o, true)); });
function newMailboxPassword() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ', a = 'abcdefghijkmnopqrstuvwxyz', d = '23456789', sym = '!@#%';
  const pick = set => set[crypto.randomInt(set.length)];
  const chars = [pick(A), pick(A), pick(a), pick(a), pick(a), pick(a), pick(d), pick(d), pick(d), pick(sym), pick(a), pick(A)];
  for (let i = chars.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('');
}
async function saveMailboxPassword(id, body) {
  if (body.generate_mailbox_password) {
    await pool.query('UPDATE orders SET mailbox_password=$2 WHERE id=$1', [id, mail.encrypt(newMailboxPassword())]);
    return;
  }
  if (body.mailbox_password && body.mailbox_password.trim()) {
    await pool.query('UPDATE orders SET mailbox_password=$2 WHERE id=$1', [id, mail.encrypt(body.mailbox_password.trim())]);
  }
  if (body.clear_mailbox_password) await pool.query('UPDATE orders SET mailbox_password=NULL WHERE id=$1', [id]);
}
app.post('/orders', auth, async (req, res, next) => {
  try {
    const id = await insertOrder(await withDefaults(clean(req.body)), 'admin');
    await saveMailboxPassword(id, req.body);
    if (req.body.create_mailbox && !(req.body.email || '').trim()) {
      try { await createMailbox(id, req); } catch (e) { await logEvent(id, 'Mailbox not created: ' + e.message); }
    }
    res.redirect('/orders/' + id);
  } catch (e) { next(e); }
});
app.get('/orders/:id', auth, async (req, res, next) => {
  try {
    const o = await getOrder(req.params.id);
    if (!o) return res.status(404).send(V.layout('Not found', '<h1>Order not found</h1>'));
    o.events = (await pool.query('SELECT * FROM order_events WHERE order_id=$1 ORDER BY at DESC', [o.id])).rows;
    o.mails = (await pool.query('SELECT * FROM mail_seen WHERE order_id=$1 ORDER BY received_at DESC', [o.id])).rows;
    o.__partners = await partnersFor();
    const pw = (await pool.query('SELECT mailbox_password FROM orders WHERE id=$1', [o.id])).rows[0];
    o.mailbox_password_plain = mail.decrypt(pw && pw.mailbox_password) || '';
    res.send(V.orderForm(o, false));
  } catch (e) { next(e); }
});
app.get('/orders/:id/sheet', auth, async (req, res, next) => {
  try { const o = await getOrder(req.params.id); if (!o) return res.redirect('/'); res.send(V.sheet(o)); } catch (e) { next(e); }
});
app.post('/orders/:id', auth, async (req, res, next) => {
  try {
    await updateOrder(req.params.id, clean(req.body));
    await saveMailboxPassword(req.params.id, req.body);
    res.redirect('/orders/' + req.params.id);
  } catch (e) { next(e); }
});
app.post('/orders/:id/money', auth, async (req, res, next) => {
  try {
    const o = clean({ price: req.body.price ?? '', cost: req.body.cost ?? '' });
    await updateOrder(req.params.id, o);
    res.redirect('/finance');
  } catch (e) { next(e); }
});
app.get('/orders/:id/mailbox-password', auth, async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT mailbox_password, first_name FROM orders WHERE id=$1', [req.params.id]);
    const o = rows[0];
    res.json({ password: o ? (mail.decrypt(o.mailbox_password) || mail.patternPassword(o, (await getSettings()).mailbox_password_pattern)) : null });
  } catch (e) { next(e); }
});
async function createMailbox(id, req) {
  const o = await getOrder(id);
  const st = await getSettings();
  const r = await adm.createMailboxForOrder(o, baseUrl(req), x => mail.patternPassword(x, st.mailbox_password_pattern));
  await pool.query('UPDATE orders SET email=$2, updated_at=now() WHERE id=$1', [id, r.email]);
  // the password that adm.tools accepted is saved on the order and also used for the 1st Formations account
  await pool.query('UPDATE orders SET mailbox_password=$2 WHERE id=$1', [id, mail.encrypt(r.password)]);
  await logEvent(id, `Mailbox created: ${r.email} (webhook ${r.webhook})${r.patternUsed ? '' : ' — password variant used (see “Copy password”)'}`);
  return r;
}
app.post('/orders/:id/create-mailbox', auth, async (req, res) => {
  try { await createMailbox(req.params.id, req); }
  catch (e) { await logEvent(req.params.id, 'Mailbox not created: ' + e.message); }
  res.redirect('/orders/' + req.params.id);
});
app.post('/adm/check', auth, async (req, res) => {
  let note;
  try { note = (await adm.diagnose()).join(' · '); } catch (e) { note = 'adm.tools error: ' + e.message; }
  res.redirect('/settings?mail=' + encodeURIComponent(note) + '#mail');
});
app.post('/adm/sync-webhooks', auth, async (req, res) => {
  let note;
  try { note = 'Webhooks: ' + (await adm.syncAllWebhooks(baseUrl(req))).join(' · '); } catch (e) { note = 'adm.tools error: ' + e.message; }
  res.redirect('/settings?mail=' + encodeURIComponent(note) + '#mail');
});
app.post('/orders/:id/rewording', auth, async (req, res, next) => {
  try {
    const kyc = generateKyc(await getSettings());
    await updateOrder(req.params.id, kyc);
    await logEvent(req.params.id, 'New KYC wording generated');
    res.redirect('/orders/' + req.params.id);
  } catch (e) { next(e); }
});
app.post('/orders/:id/delete', auth, async (req, res, next) => {
  // Delete no longer erases: the order goes to 🗄 Archived, where it can be restored
  try {
    await pool.query('UPDATE orders SET archived=true WHERE id=$1', [req.params.id]);
    await pool.query('INSERT INTO order_events(order_id, text) VALUES($1,$2)', [req.params.id, 'Deleted — moved to Archived (can be restored)']);
    res.redirect('/');
  } catch (e) { next(e); }
});

// Excel export: every order (active, archived, cancelled, deleted-to-archive)
app.get('/export.xlsx', auth, async (req, res, next) => {
  try {
    const ExcelJS = require('exceljs');
    const { rows } = await pool.query('SELECT * FROM orders ORDER BY id');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Orders', { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = [
      { header: '#', key: 'id', width: 6 },
      { header: 'First name', key: 'first_name', width: 16 },
      { header: 'Last name', key: 'last_name', width: 18 },
      { header: 'Partner', key: 'partner', width: 16 },
      { header: 'Status', key: 'status', width: 28 },
      { header: 'On dashboard', key: 'where', width: 13 },
      { header: 'Company', key: 'company_name', width: 34 },
      { header: 'Company number', key: 'company_number', width: 15 },
      { header: '1F order', key: 'order_ref', width: 11 },
      { header: 'Email', key: 'email', width: 32 },
      { header: 'Created', key: 'created', width: 12 },
    ];
    for (const o of rows) ws.addRow({ ...o, status: V.statusLabel(o.status), where: o.archived ? 'Archived' : 'Yes',
      created: o.created_at ? new Date(o.created_at).toISOString().slice(0, 10) : '' });
    const h = ws.getRow(1); h.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D1D1F' } };
    ws.autoFilter = { from: 'A1', to: 'K1' };
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="orders-${new Date().toISOString().slice(0, 10)}.xlsx"`);
    await wb.xlsx.write(res); res.end();
  } catch (e) { next(e); }
});
app.get('/stats', auth, async (req, res, next) => {
  try {
    const period = ['30', '90', 'month', 'all'].includes(req.query.period) ? req.query.period : 'all';
    const partner = (req.query.partner || '').trim();
    const where = [], args = [];
    if (period === '30' || period === '90') where.push(`o.created_at >= now() - interval '${period} days'`);
    if (period === 'month') where.push(`o.created_at >= date_trunc('month', now())`);
    if (partner) { args.push(partner); where.push(`o.partner = $${args.length}`); }
    const W = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const orders = (await pool.query(`SELECT o.id, o.status, o.partner, o.archived, o.price, o.cost, o.created_at, o.incorporated_on, o.company_name, o.first_name, o.last_name,
      (SELECT max(at) FROM order_events e WHERE e.order_id=o.id AND e.text LIKE 'Status →%') AS status_at
      FROM orders o ${W} ORDER BY o.id`, args)).rows;
    const ids = orders.map(o => o.id);
    const events = ids.length ? (await pool.query(`SELECT order_id, at, text FROM order_events WHERE order_id = ANY($1) AND text LIKE 'Status →%' ORDER BY at`, [ids])).rows : [];
    const partners = (await pool.query("SELECT DISTINCT partner FROM orders WHERE partner IS NOT NULL AND partner <> '' ORDER BY 1")).rows.map(r => r.partner);
    res.send(V.stats({ orders, events, partners, partner, period }));
  } catch (e) { next(e); }
});
app.get('/finance', auth, async (req, res, next) => {
  try {
    const from = /^\d{4}-\d{2}$/.test(req.query.from || '') ? req.query.from : '';
    const to = /^\d{4}-\d{2}$/.test(req.query.to || '') ? req.query.to : '';
    const args = [], where = ["status <> 'cancelled'"];
    const dateExpr = "COALESCE(paid_on, created_at::date)";
    if (from) { args.push(from + '-01'); where.push(`${dateExpr} >= $${args.length}::date`); }
    if (to) { args.push(to + '-01'); where.push(`${dateExpr} < ($${args.length}::date + interval '1 month')`); }
    const W = 'WHERE ' + where.join(' AND ');
    const rows = (await pool.query(`SELECT * FROM orders ${W} ORDER BY ${dateExpr} DESC, id DESC`, args)).rows;
    const months = (await pool.query(`SELECT to_char(${dateExpr}, 'YYYY-MM') AS month, count(*)::int AS count,
      COALESCE(sum(price),0)::float AS revenue, COALESCE(sum(cost),0)::float AS cost FROM orders ${W} GROUP BY 1 ORDER BY 1 DESC`, args)).rows;
    const totals = months.reduce((t, m) => ({ count: t.count + m.count, revenue: t.revenue + m.revenue, cost: t.cost + m.cost }), { count: 0, revenue: 0, cost: 0 });
    res.send(V.finance(rows, months, totals, from, to));
  } catch (e) { next(e); }
});

app.get('/settings', auth, async (req, res) => {
  const mailStatus = {
    host: process.env.MAIL_HOST || '', adminInbox: process.env.MAIL_USER || '',
    telegram: !!process.env.TELEGRAM_BOT_TOKEN, telegramChat: process.env.TELEGRAM_CHAT_ID || '',
    hours: `${process.env.MAIL_HOUR_FROM || 11}:00–${String(process.env.MAIL_HOUR_TO || 2).padStart(2, '0')}:00 Baku, every ${process.env.MAIL_EVERY_HOURS || 2} h`,
    note: req.query.mail || '',
  };
  const st = await getSettings();
  st.__partnerCounts = Object.fromEntries((await pool.query("SELECT partner, count(*)::int n FROM orders WHERE partner IS NOT NULL AND partner <> '' GROUP BY 1 ORDER BY 1")).rows.map(r => [r.partner, r.n]));
  res.send(V.settingsPage(st, baseUrl(req), API_KEY, req.query.saved, [1, 2, 3].map(() => generateKyc()), mailStatus));
});
app.post('/mail/check', auth, async (req, res) => {
  const r = await mail.checkAll('manual');
  const note = r.skipped ? 'A check is already running' : `Checked ${r.checked} mailbox(es), ${r.newMessages} new email(s)${r.errors.length ? '. Errors: ' + r.errors.join('; ') : ''}`;
  res.redirect('/settings?mail=' + encodeURIComponent(note) + '#mail');
});
app.post('/mail/telegram-test', auth, async (req, res) => {
  let note;
  if (!process.env.TELEGRAM_CHAT_ID) {
    const chat = await mail.telegramFindChat().catch(() => null);
    note = chat ? `Your chat id is ${chat.id} (${chat.name}). Put it in Railway as TELEGRAM_CHAT_ID.` : 'No chat found. Open your bot in Telegram, press Start / send any message, then try again.';
  } else {
    const r = await mail.telegram('✅ Formation Desk is connected. Verification links will arrive here.');
    note = r.ok ? 'Test message sent to Telegram.' : 'Telegram error: ' + r.error;
  }
  res.redirect('/settings?mail=' + encodeURIComponent(note) + '#mail');
});
const setSetting = (k, v) => pool.query('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value', [k, v]);
app.post('/settings/partners', auth, async (req, res, next) => {
  try {
    const olds = [].concat(req.body.partner_old || []), news = [].concat(req.body.partner_new || []);
    for (let i = 0; i < olds.length; i++) {
      const o = String(olds[i] || '').trim(), n = partnerName(news[i]) || '';
      if (o && n && o !== n) {
        const r = await pool.query('UPDATE orders SET partner=$2 WHERE partner=$1 RETURNING id', [o, n]);
        for (const { id } of r.rows) await pool.query('INSERT INTO order_events(order_id, text) VALUES($1,$2)', [id, `Partner renamed: ${o} → ${n}`]);
      }
    }
    res.redirect('/settings?saved=1#partners');
  } catch (e) { next(e); }
});
app.post('/settings/form', auth, async (req, res, next) => {
  try {
    for (const [k, v] of Object.entries(req.body)) {
      if (!/^form_[a-z_]+$/.test(k)) continue;
      const val = [].concat(v).includes('1') && /^form_(show|require)_/.test(k) ? '1' : (/^form_(show|require)_/.test(k) ? '0' : String([].concat(v)[0] || '').trim());
      await setSetting(k, val);
    }
    res.redirect('/settings?saved=1#clientform');
  } catch (e) { next(e); }
});
app.post('/settings', auth, async (req, res, next) => {
  try {
    for (const k of Object.keys(DEFAULT_SETTINGS)) {
      if (k in req.body) await pool.query('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value', [k, String(req.body[k]).trim()]);
    }
    res.redirect('/settings?saved=1');
  } catch (e) { next(e); }
});

// Extension download, pre-configured with this dashboard's address and key.
app.get('/extension.zip', auth, (req, res) => {
  const zip = new AdmZip();
  zip.addLocalFolder(path.join(__dirname, 'extension'), 'formation-desk-filler');
  zip.addFile('formation-desk-filler/config.js', Buffer.from(
    `self.FD_CONFIG = ${JSON.stringify({ baseUrl: baseUrl(req), apiKey: API_KEY })};\n`));
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="formation-desk-filler.zip"');
  res.send(zip.toBuffer());
});

// ---------- API for the Chrome filler ----------
app.get('/api/orders', apiAuth, async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT * FROM orders WHERE status NOT IN ('incorporated','cancelled') ORDER BY id DESC LIMIT 100`);
    res.json(rows.map(safe));
  } catch (e) { next(e); }
});
app.get('/api/orders/:id', apiAuth, async (req, res, next) => {
  try {
    const o = await getOrder(req.params.id);
    if (!o) return res.status(404).json({ error: 'not found' });
    // 1st Formations account password = same pattern as the mailbox (e.g. Tarana2026.)
    const { rows } = await pool.query('SELECT mailbox_password FROM orders WHERE id=$1', [o.id]);
    o.account_password = mail.decrypt(rows[0].mailbox_password) || mail.patternPassword(o, (await getSettings()).mailbox_password_pattern);
    const fresh = o.last_otp_at && (Date.now() - new Date(o.last_otp_at).getTime()) < 10 * 60 * 1000;
    o.otp = fresh ? o.last_otp : null;
    o.otp_at = fresh ? o.last_otp_at : null;
    res.json(o);
  } catch (e) { next(e); }
});
app.post('/api/orders/:id/check-mail', apiAuth, async (req, res) => {
  const r = await mail.checkAll('filler', req.params.id).catch(e => ({ error: e.message }));
  res.json(r || {});
});
app.post('/api/orders/:id', apiAuth, async (req, res, next) => {
  try {
    const allowed = ['status', 'order_ref'];
    const o = clean(Object.fromEntries(Object.entries(req.body || {}).filter(([k]) => allowed.includes(k))));
    await updateOrder(req.params.id, o);
    if (req.body && req.body.event) await logEvent(req.params.id, String(req.body.event).slice(0, 300));
    res.json(await getOrder(req.params.id));
  } catch (e) { next(e); }
});

app.get('/health', (req, res) => res.send('ok'));

// adm.tools asks for this file to confirm we own the webhook URL (content = hosting account ID)
app.get('/webhook-confirm.txt', (req, res) => res.type('text/plain').send(process.env.ADM_ACCOUNT_ID || ''));

// adm.tools mail webhook → Telegram
app.post('/hooks/mail', async (req, res) => {
  // One webhook per mail domain → several tokens, comma separated
  const learned = (await getSettings()).webhook_tokens || '';
  const tokens = (process.env.MAIL_WEBHOOK_TOKEN + ',' + learned).split(',').map(t => t.trim()).filter(t => t && t !== 'undefined');
  const got = req.get('x-webhook-token') || '';
  const ok = tokens.some(t => t.length === got.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(t)));
  if (!ok) return res.status(401).json({ ok: false, error: 'bad token' });
  try { res.json(await mail.handleWebhook(req.body)); }
  catch (e) { console.error('webhook', e); res.status(500).json({ ok: false }); }
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).send(V.layout('Error', `<h1>Something went wrong</h1><p class="err">${String(err.message).replace(/</g, '&lt;')}</p>`));
});

const PORT = process.env.PORT || 3000;
init().then(async () => {
  // one-off: bring back order #113 (ARDA NECMETTIN ESENLER LTD), deleted by mistake on 14 Dec
  try {
    const done = (await pool.query("SELECT value FROM settings WHERE key='recovered_113'")).rows[0];
    if (!done) {
      const r = await require('./recover').recoverOrder(113);
      console.log('recover #113', JSON.stringify(r));
      if (r.restored || r.already) await pool.query("INSERT INTO settings(key,value) VALUES('recovered_113', now()::text) ON CONFLICT (key) DO NOTHING");
    }
  } catch (e) { console.error('recover #113 failed', e.message); }
}).then(() => {
  require('child_process').execFile('tesseract', ['--version'], (e, out, err) => console.log('passport reader:', e ? 'tesseract NOT installed (' + e.code + ')' : String(out || err).split('\n')[0]));
}).then(async () => {
  // one-off (30 Dec): refund emails from 1st Formations in mailboxes of orders not formed yet
  try {
    if (!(await pool.query("SELECT 1 FROM settings WHERE key='refund_search_1230'")).rows.length) {
      const rows = await mail.searchMailboxes(/refund/i, ['new', 'paid', 'submitted', 'id_check', 'link_received', 'id_verified', 'pvc_submitted']);
      for (const r of rows) console.log('REFUND-SEARCH', JSON.stringify(r));
      console.log('REFUND-SEARCH done', rows.length, 'mailboxes,', rows.filter(r => r.hits.length).length, 'with refund mail,', rows.filter(r => r.error).length, 'could not be opened');
      await pool.query("INSERT INTO settings(key,value) VALUES('refund_search_1230', now()::text) ON CONFLICT (key) DO NOTHING");
    }
  } catch (e) { console.error('REFUND-SEARCH failed', e.message); }
}).then(() => { mail.start(); bot.start(); app.listen(PORT, () => console.log('Formation Desk on :' + PORT)); })
  .catch(e => { console.error('DB init failed', e); process.exit(1); });
