// adm.tools API: create client mailboxes and keep the "Formation Desk" webhook of each mail domain up to date.
// Token: env ADM_API_TOKEN (adm.tools → Account → API → Activate token). Docs: adm.tools/user/api/#/tab-sandbox
const { pool, getSettings } = require('./db');

const BASE = process.env.ADM_API_BASE || 'https://adm.tools/action/';
const HOOK_PATH = '/hooks/mail';

async function api(method, params = {}) {
  const token = process.env.ADM_API_TOKEN;
  if (!token) throw new Error('ADM_API_TOKEN is not set in Railway');
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (Array.isArray(v)) v.forEach(x => body.append(`${k}[]`, String(x)));
    else if (v !== undefined && v !== null) body.append(k, String(v));
  }
  const r = await fetch(BASE + method + '/', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const text = await r.text();
  let j; try { j = JSON.parse(text); } catch (e) { throw new Error(`adm.tools ${method}: HTTP ${r.status} ${text.slice(0, 150)}`); }
  const failed = j.result === false || j.status === 'error' || j.success === false;
  if (!r.ok || failed) {
    const msg = JSON.stringify(j.messages || j.error || j.errors || j).slice(0, 300);
    throw new Error(`adm.tools ${method}: ${msg}`);
  }
  return j;
}

// Find the first array of objects anywhere in a response (list endpoints wrap lists differently).
function findList(obj, depth = 0) {
  if (!obj || depth > 5) return [];
  if (Array.isArray(obj)) return obj.filter(x => x && typeof x === 'object');
  if (typeof obj === 'object') {
    // object keyed by id → values
    const vals = Object.values(obj);
    if (vals.length && vals.every(v => v && typeof v === 'object' && !Array.isArray(v)) && vals.some(v => 'id' in v || 'domain' in v || 'login' in v || 'name' in v)) return vals;
    for (const k of ['response', 'data', 'list', 'items', 'result']) { const l = findList(obj[k], depth + 1); if (l.length) return l; }
    for (const v of vals) { const l = findList(v, depth + 1); if (l.length) return l; }
  }
  return [];
}
const pick = (o, keys) => { for (const k of keys) if (o && o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]; return undefined; };

async function listDomains() {
  const out = [];
  for (let page = 1; page <= 5; page++) {
    const items = findList(await api('mail/list', { page }));
    items.forEach(d => {
      const name = String(pick(d, ['domain', 'name', 'mail', 'title']) || '');
      const id = Number(pick(d, ['id', 'mail_id']));
      if (name && id && !out.some(x => x.id === id)) out.push({ id, domain: name.replace(/^@/, '') });
    });
    if (items.length < 20) break;
  }
  return out;
}
async function listBoxes(mailId, search = '') {
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const items = findList(await api('mail/box/list', { mail_id: mailId, search, page }));
    items.forEach(b => {
      const id = Number(pick(b, ['id', 'box_id', 'mail_box_id']));
      const email = String(pick(b, ['email', 'box', 'address', 'login', 'name']) || '');
      if (id && !out.some(x => x.id === id)) out.push({ id, email });
    });
    if (items.length < 20) break;
  }
  return out;
}
async function listWebhooks(mailId) {
  return findList(await api('mail/webhook/list', { mail_id: mailId })).map(w => ({
    id: Number(pick(w, ['id', 'webhook_id'])),
    url: String(pick(w, ['url']) || ''),
    token: pick(w, ['token', 'secret', 'secret_token']),
    events: String(pick(w, ['events']) || 'new').split(/[,\s]+/).filter(Boolean),
    boxIds: (pick(w, ['mail_box_ids', 'boxes', 'mailboxes', 'mail_boxes']) || []).map(x => Number(typeof x === 'object' ? pick(x, ['id', 'box_id']) : x)).filter(Boolean),
  }));
}

// Remember webhook tokens the dashboard learns from the API (so no copying into Railway is needed).
async function rememberTokens(tokens) {
  const s = await getSettings();
  const have = new Set(String(s.webhook_tokens || '').split(',').map(t => t.trim()).filter(Boolean));
  tokens.filter(Boolean).forEach(t => have.add(String(t)));
  await pool.query("INSERT INTO settings(key,value) VALUES('webhook_tokens',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [[...have].join(',')]);
}

// Make sure the domain's Formation Desk webhook includes boxId.
async function ensureWebhook(mailId, boxId, baseUrl) {
  // The list API does not return which mailboxes a webhook covers, so we always send ALL mailboxes of the domain.
  const url = baseUrl.replace(/\/$/, '') + HOOK_PATH;
  const ids = [...new Set([...(await listBoxes(mailId)).map(b => b.id), boxId])];
  const ours = (await listWebhooks(mailId)).find(h => h.url.includes(HOOK_PATH));
  if (ours) {
    await api('mail/webhook/edit/send', { webhook_id: ours.id, name: 'Formation Desk', mail_box_ids: ids, url, events: ours.events.length ? ours.events : ['new'], ssl_verification: 1 });
  } else {
    await api('mail/webhook/create/send', { mail_id: mailId, name: 'Formation Desk', mail_box_ids: ids, url, events: ['new'], ssl_verification: 1 });
  }
  const after = await listWebhooks(mailId);
  await rememberTokens(after.filter(h => h.url.includes(HOOK_PATH)).map(h => h.token));
  return { webhook: ours ? 'updated' : 'created' };
}

// Azerbaijani/Turkish/Russian-friendly ASCII slug for the mailbox login
function slug(s) {
  const map = { 'ə': 'e', 'Ə': 'e', 'ı': 'i', 'I': 'i', 'İ': 'i', 'ö': 'o', 'Ö': 'o', 'ü': 'u', 'Ü': 'u', 'ş': 's', 'Ş': 's', 'ç': 'c', 'Ç': 'c', 'ğ': 'g', 'Ğ': 'g' };
  return String(s || '').trim().split(/\s+/)[0].replace(/[əƏıIİöÖüÜşŞçÇğĞ]/g, c => map[c]).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

async function createMailboxForOrder(order, baseUrl, passwordFor) {
  const s = await getSettings();
  const allowed = String(s.client_mail_domains || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
  let domains = await listDomains();
  if (allowed.length) domains = domains.filter(d => allowed.includes(d.domain.toLowerCase()));
  if (!domains.length) throw new Error('No mail domains available (check Settings → client mail domains)');
  const domain = domains[Math.floor(Math.random() * domains.length)];
  const base = `${slug(order.first_name)}.${slug(order.last_name)}`.replace(/^\.|\.$/g, '');
  if (!base || base === '.') throw new Error('First and last name are needed');
  // pick a free login
  const existing = (await listBoxes(domain.id, base)).map(b => b.email.toLowerCase().split('@')[0]);
  let login = base; let n = 2;
  while (existing.includes(login)) login = base + n++;
  const base0 = passwordFor(order);
  if (!base0) throw new Error('No mailbox password (set the pattern in Settings)');
  // adm.tools rejects passwords found in leaked-password lists (e.g. "Name2026."): try safer variants
  const first = String(order.first_name || '').trim().split(/\s+/)[0];
  const L = slug(order.last_name).charAt(0).toUpperCase() || 'X';
  const candidates = [base0, `${first}${L}2026.`, `${first}${L}2026.${Math.floor(10 + Math.random() * 89)}`];
  let password = null, lastErr = null;
  for (const pw of candidates) {
    try { await api('mail/box/create/save', { mail_id: domain.id, login, password: pw, check_spam_level: 'medium' }); password = pw; break; }
    catch (e) { lastErr = e; if (!/compromised|password/i.test(e.message)) throw e; }
  }
  if (!password) throw lastErr;
  const email = `${login}@${domain.domain}`;
  // the new box can take a moment to appear in the list
  let box = null;
  for (let i = 0; i < 6 && !box; i++) {
    if (i) await new Promise(r => setTimeout(r, 2000));
    box = (await listBoxes(domain.id)).find(b => b.email.toLowerCase() === email || b.email.toLowerCase().split('@')[0] === login);
  }
  let hook = { webhook: 'skipped (box id not found)' };
  if (box) {
    try { hook = await ensureWebhook(domain.id, box.id, baseUrl); }
    catch (e) { hook = { webhook: 'error: ' + e.message }; }
  }
  return { email, domain: domain.domain, password, patternUsed: password === base0, ...hook };
}

// Settings page helper: show what the API returns
async function diagnose() {
  const domains = await listDomains();
  const rows = [];
  for (const d of domains) {
    let boxes = '?', hook = '?';
    try { boxes = (await listBoxes(d.id)).length; } catch (e) { boxes = 'err'; }
    try { const h = (await listWebhooks(d.id)).find(w => w.url.includes(HOOK_PATH)); hook = h ? `yes (events: ${h.events.join('/')}, token ${h.token ? 'known' : 'missing'})` : 'no'; } catch (e) { hook = 'err'; }
    rows.push(`${d.domain}: ${boxes} mailboxes, webhook ${hook}`);
  }
  // field names of one webhook item (no values) to adapt parsing
  try {
    const d = domains.find(x => x.domain === 'brevian.uk') || domains[0];
    const raw = findList(await api('mail/webhook/list', { mail_id: d.id }))[0] || {};
    const shape = Object.entries(raw).map(([k, v]) => k + ':' + (Array.isArray(v) ? 'array[' + v.length + ']' + (v[0] && typeof v[0] === 'object' ? '{' + Object.keys(v[0]).join('/') + '}' : '') : typeof v)).join(', ');
    rows.push('webhook fields → ' + shape);
  } catch (e) { rows.push('webhook fields: ' + e.message); }
  return rows;
}

// Add every mailbox of every domain to its webhook (and learn the tokens).
async function syncAllWebhooks(baseUrl) {
  const res = [];
  for (const d of await listDomains()) {
    const boxes = await listBoxes(d.id);
    if (!boxes.length) { res.push(`${d.domain}: no mailboxes`); continue; }
    const url = baseUrl.replace(/\/$/, '') + HOOK_PATH;
    const ours = (await listWebhooks(d.id)).find(h => h.url.includes(HOOK_PATH));
    const ids = boxes.map(b => b.id);
    if (ours) {
      await api('mail/webhook/edit/send', { webhook_id: ours.id, name: 'Formation Desk', mail_box_ids: ids, url, events: ours.events.length ? ours.events : ['new'], ssl_verification: 1 });
      res.push(`${d.domain}: ${ids.length} mailboxes`);
    } else {
      await api('mail/webhook/create/send', { mail_id: d.id, name: 'Formation Desk', mail_box_ids: ids, url, events: ['new'], ssl_verification: 1 });
      res.push(`${d.domain}: webhook created (${ids.length} mailboxes)`);
    }
    const after = await listWebhooks(d.id);
    await rememberTokens(after.filter(h => h.url.includes(HOOK_PATH)).map(h => h.token));
  }
  return res;
}

module.exports = { api, listDomains, listBoxes, listWebhooks, createMailboxForOrder, diagnose, syncAllWebhooks, slug };
