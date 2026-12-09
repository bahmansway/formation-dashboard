// Server-rendered HTML views (no framework).
const LISTS = require('./lists');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = v => (v === null || v === undefined || v === '') ? '—' : '£' + Number(v).toFixed(2);
const day = d => d ? new Date(d).toISOString().slice(0, 10) : '';

const STATUSES = [
  ['new', 'New'],
  ['paid', 'Paid at 1st Formations'],
  ['submitted', 'Details submitted'],
  ['id_check', 'Waiting ID verification'],
  ['link_received', 'Verification link received'],
  ['id_verified', 'PVC received'],
  ['pvc_submitted', 'PVC submitted to 1st Formations'],
  ['incorporated', 'Incorporated'],
  ['cancelled', 'Cancelled'],
];
const statusLabel = s => (STATUSES.find(x => x[0] === s) || [s, s])[1];
const badge = s => `<span class="badge b-${esc(s)}">${esc(statusLabel(s))}</span>`;

const TITLES = ['Mr', 'Mrs', 'Ms', 'Miss', 'Dr'];
const TRADING = ['Immediately', 'Within 1 month', 'In 1 to 3 months', 'In 3 to 6 months', 'In 6 to 12 months', 'In more than 12 months', "I don't plan to trade (e.g. holding company or protecting a name)", 'Not sure yet'];

const ASSET_V = Date.now().toString(36);
function layout(title, body, { nav = true, active = '' } = {}) {
  const link = (href, label, key) => `<a href="${href}" class="${active === key ? 'on' : ''}">${label}</a>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#f5f5f7"><title>${esc(title)} · Formation Desk</title><link rel="stylesheet" href="/style.css?v=${ASSET_V}"><script src="/app.js?v=${ASSET_V}" defer></script></head><body>
${nav ? `<header class="top"><div class="brand">Formation Desk</div><nav>
${link('/', 'Orders', 'orders')}${link('/orders/new', '+ New order', 'new')}${link('/finance', 'Cost &amp; Profit', 'finance')}${link('/settings', 'Settings', 'settings')}
<a href="/logout" class="muted">Log out</a></nav></header>` : ''}
<main>${body}</main></body></html>`;
}

function loginPage(error) {
  return layout('Log in', `<div class="card narrow"><h1>Formation Desk</h1>
<form method="post" action="/login"><label>Password<input type="password" name="password" autofocus required></label>
${error ? `<p class="err">${esc(error)}</p>` : ''}<button>Log in</button></form></div>`, { nav: false });
}

function dashboard(orders, counts, q, status, partner = '', partners = [], archived = false, archivedCount = 0) {
  const keep = `${q ? '&q=' + encodeURIComponent(q) : ''}${partner ? '&partner=' + encodeURIComponent(partner) : ''}`;
  const tabs = [['', 'All'], ...STATUSES].map(([k, l]) =>
    `<a class="tab ${!archived && status === k ? 'on' : ''}" data-k="${k}" href="/?status=${k}${keep}">${l}${k ? ` <b>${counts[k] || 0}</b>` : ''}</a>`).join('')
    + `<a class="tab ${archived ? 'on' : ''}" data-k="archived" href="/?archived=1${keep}">🗄 Archived <b>${archivedCount}</b></a>`;
  const stop = 'onclick="event.stopPropagation()"';
  const actions = o => {
    const b = [];
    if (!archived && o.pvc && o.order_ref && ['link_received', 'id_verified', 'id_check', 'submitted'].includes(o.status)) {
      b.push(`<a class="btn" target="_blank" rel="noopener" ${stop.slice(0, -1)};try{navigator.clipboard.writeText(${esc(JSON.stringify(o.email || ''))})}catch(e){}" href="https://orders.1stformations.co.uk/sign-in?orderId=${esc(o.order_ref)}&email=${encodeURIComponent(o.email || '')}&fd_order=${o.id}" title="Opens the 1F tracker and copies ${esc(o.email || '')}">Submit PVC →</a>`);
      b.push(`<button type="button" class="btn ghost" ${stop.slice(0, -1)};navigator.clipboard.writeText(${esc(JSON.stringify(o.pvc))});this.textContent='Copied ✓'">Copy PVC</button>`);
    }
    b.push(`<form method="post" action="/orders/${o.id}/archive" class="js-archive" data-on="${archived ? '0' : '1'}" style="margin:0" ${stop}><input type="hidden" name="back" value="${archived ? '/?archived=1' : '/?status=' + esc(status)}${esc(keep)}">${archived ? '<button class="btn ghost">↩ Restore</button>' : '<input type="hidden" name="archived" value="1"><button class="btn ghost" title="Hide from the dashboard (see 🗄 Archived)">✅ Complete</button>'}</form>`);
    return `<div class="row-actions">${b.join('')}</div>`;
  };
  const rows = orders.map(o => `<tr data-href="/orders/${o.id}" data-status="${esc(o.status)}" onclick="if(!window.fetch)location='/orders/${o.id}'">
<td>#${o.id}</td><td><b>${esc(o.company_name)}</b><div class="sub">${esc(o.first_name)} ${esc(o.last_name)}${o.email ? ' · ' + esc(o.email) : ''}${o.partner ? ` · <span class="badge" style="font-size:11px;padding:1px 7px">🤝 ${esc(o.partner)}</span>` : ''}</div></td>
<td>${badge(o.status)}${o.pvc ? `<div class="sub">PVC ${esc(o.pvc)}</div>` : ''}</td><td class="r">${actions(o)}</td></tr>`).join('');
  return layout('Orders', `<div class="row-between"><h1>Orders</h1>
<form class="search">${archived ? '<input type="hidden" name="archived" value="1">' : `<input type="hidden" name="status" value="${esc(status)}">`}
<select name="partner" onchange="this.form.requestSubmit ? this.form.requestSubmit() : this.form.submit()" style="width:auto"><option value="">All partners</option>${partners.map(p => `<option ${partner === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>
<input name="q" placeholder="Search name, email, company…" value="${esc(q)}"></form></div>
<div class="tabs">${tabs}</div>
<div class="card flush"><table class="list"><thead><tr><th>#</th><th>Company / client</th><th>Status</th><th></th></tr></thead>
<tbody>${rows || `<tr><td colspan="4" class="empty">${archived ? 'Nothing archived.' : 'No orders yet. Click “+ New order” or send clients your form link (Settings).'}</td></tr>`}</tbody></table></div>`, { active: 'orders' });
}

function field(name, label, o, { type = 'text', required = false, hint = '', attrs = '' } = {}) {
  let v = o[name];
  if (type === 'date') v = day(v);
  return `<label><span>${label}${required ? ' *' : ''}</span><input type="${type}" name="${name}" value="${esc(v)}" ${required ? 'required' : ''} ${attrs}>${hint ? `<small>${hint}</small>` : ''}</label>`;
}
function select(name, label, options, o, required = false) {
  return `<label><span>${label}${required ? ' *' : ''}</span><select name="${name}" ${required ? 'required' : ''}><option value="">—</option>${options.map(x => `<option ${o[name] === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>`;
}

function listSelect(name, label, all, top, o, required = false, placeholder = '—') {
  const cur = o[name] || '';
  const sel = x => cur && x.toLowerCase() === String(cur).toLowerCase() ? 'selected' : '';
  const known = all.some(x => x.toLowerCase() === String(cur).toLowerCase());
  return `<label><span>${label}${required ? ' *' : ''}</span><select name="${name}" ${required ? 'required' : ''}>
<option value="">${placeholder}</option>${cur && !known ? `<option selected>${esc(cur)}</option>` : ''}
<optgroup label="Most used">${top.map(x => `<option ${sel(x)}>${esc(x)}</option>`).join('')}</optgroup>
<optgroup label="All">${all.map(x => `<option ${top.includes(x) ? '' : sel(x)}>${esc(x)}</option>`).join('')}</optgroup></select></label>`;
}

// Date of birth: type it (DD.MM.YYYY) or pick it from the calendar. Saves as YYYY-MM-DD in "dob".
function dobField(label, o) {
  const iso = o.dob ? String(o.dob).slice(0, 10) : '';
  const shown = iso ? iso.split('-').reverse().join('.') : '';
  return `<label><span>${label} *</span>
<div class="dob">
<input type="text" class="dob-text" inputmode="numeric" placeholder="DD.MM.YYYY" value="${esc(shown)}" autocomplete="bday" required maxlength="10">
<button type="button" class="dob-cal" title="Calendar">📅</button>
<input type="date" class="dob-pick" value="${esc(iso)}" tabindex="-1" aria-hidden="true">
<input type="hidden" name="dob" value="${esc(iso)}">
</div><small class="dob-msg"></small></label>
<script>(function(){var s=document.currentScript.previousElementSibling,t=s.querySelector('.dob-text'),p=s.querySelector('.dob-pick'),h=s.querySelector('input[name=dob]'),b=s.querySelector('.dob-cal'),m=s.querySelector('.dob-msg');
function fromText(){var d=t.value.replace(/[^0-9]/g,'');
 if(d.length>2&&t.value.length<=10){var f=d.slice(0,2)+(d.length>2?'.'+d.slice(2,4):'')+(d.length>4?'.'+d.slice(4,8):'');if(document.activeElement===t&&!/[^0-9.]/.test(t.value))t.value=f;}
 var x=/^(\\d{2})\\.(\\d{2})\\.(\\d{4})$/.exec(t.value);
 if(x){var dt=new Date(+x[3],+x[2]-1,+x[1]);var ok=dt.getFullYear()==+x[3]&&dt.getMonth()==+x[2]-1&&dt.getDate()==+x[1]&&+x[3]>1900&&dt<new Date();
  if(ok){h.value=x[3]+'-'+x[2]+'-'+x[1];p.value=h.value;t.setCustomValidity('');m.textContent='';}else{h.value='';t.setCustomValidity('Invalid date');m.textContent='Invalid date';}}
 else{h.value='';t.setCustomValidity(t.value?'DD.MM.YYYY':'');}}
t.addEventListener('input',fromText);t.addEventListener('blur',fromText);
p.addEventListener('change',function(){if(p.value){h.value=p.value;t.value=p.value.split('-').reverse().join('.');t.setCustomValidity('');m.textContent='';}});
b.addEventListener('click',function(){try{p.showPicker();}catch(e){p.focus();p.click();}});})();</script>`;
}

function textarea(name, label, o, { min = 0, hint = '' } = {}) {
  return `<label><span>${label}</span><textarea name="${name}" rows="2" ${min ? `minlength="${min}"` : ''}>${esc(o[name])}</textarea>${hint ? `<small>${hint}</small>` : ''}</label>`;
}

// Shared person + KYC fields. az=true shows Azerbaijani labels for the public form.
// Client form texts — editable in Settings → Client form (stored as settings "form_<key>")
const FORM_TEXTS = [
  ['heading', 'Heading', 'UK şirkət qeydiyyatı', 'UK company registration'],
  ['intro', 'Intro line', 'Formu doldurun, biz sizinlə əlaqə saxlayacağıq.', 'Fill in the form and we will contact you.'],
  ['partner', 'Partner field', 'Partnyor', 'Partner'],
  ['partner_hint', 'Partner hint', 'Sizi kim yönləndirib?', 'Who referred you?'],
  ['person', 'Person section', 'Direktor / səhmdar', 'Director / shareholder'],
  ['person_hint', 'Person hint', 'Adları pasportda olduğu kimi yazın.', 'Write names exactly as on the passport.'],
  ['title', 'Title', 'Müraciət', 'Title'],
  ['first_name', 'First name', 'Ad', 'First name(s)'],
  ['last_name', 'Last name', 'Soyad', 'Last name(s)'],
  ['dob', 'Date of birth', 'Doğum tarixi', 'Date of birth'],
  ['nationality', 'Nationality', 'Vətəndaşlıq', 'Nationality'],
  ['residence', 'Residence card tick box', 'Yaşayış kartım var (Azərbaycandan kənarda)', 'I have a residence card (outside Azerbaijan)'],
  ['address', 'Address section', 'Yaşayış ünvanı', 'Home address'],
  ['business', 'Business section', 'Biznes', 'Business'],
  ['business_q', 'Business question', 'Nə ilə məşğul olacaqsınız?', 'What will the business do?'],
  ['consent', 'Confirm tick box', 'Məlumatların düzgün olduğunu təsdiq edirəm', 'I confirm the details are correct'],
  ['submit', 'Submit button', 'Göndər', 'Submit'],
  ['thanks', 'Thank-you heading', 'Təşəkkürlər!', 'Thank you!'],
  ['thanks_text', 'Thank-you text', 'Məlumatlarınız qəbul edildi. Növbəti addımlar e-poçtunuza göndəriləcək.', 'Your details were received. Next steps will be sent to your email.'],
];
const FORM_SWITCHES = [
  ['show_business', 'Show the business question', '1'],
  ['require_business', 'Business question is required', '0'],
  ['show_residence', 'Show the residence card tick box (address appears when ticked)', '1'],
  ['show_english', 'Show English next to Azerbaijani', '1'],
];
function formCfg(s = {}) {
  const c = {};
  FORM_TEXTS.forEach(([k, , az, en]) => { c[k + '_az'] = s['form_' + k + '_az'] != null && s['form_' + k + '_az'] !== '' ? s['form_' + k + '_az'] : az; c[k + '_en'] = s['form_' + k + '_en'] != null && s['form_' + k + '_en'] !== '' ? s['form_' + k + '_en'] : en; });
  FORM_SWITCHES.forEach(([k, , d]) => { c[k] = (s['form_' + k] != null && s['form_' + k] !== '' ? s['form_' + k] : d) === '1'; });
  return c;
}
const partnerList = s => String(s.partners || '').split('\n').map(x => x.trim()).filter(Boolean);

function personFields(o, az, cfg = formCfg()) {
  const L = (en, a) => az ? `${esc(a)}${cfg.show_english ? ` <span class="en">/ ${esc(en)}</span>` : ''}` : en;
  const C = k => L(cfg[k + '_en'], cfg[k + '_az']);
  return `
<h2>${az ? C('person') : 'Director / shareholder'}</h2>
<p class="hint">${az ? C('person_hint') : 'Write names exactly as on the passport.'}</p>
<div class="grid">
${select('title', az ? C('title') : 'Title', TITLES, o, true)}
${field('first_name', az ? C('first_name') : 'First name(s)', o, { required: true })}
${field('last_name', az ? C('last_name') : 'Last name(s)', o, { required: true })}
${dobField(az ? C('dob') : 'Date of birth', o)}
${listSelect('nationality', az ? C('nationality') : 'Nationality', LISTS.NATIONALITIES, LISTS.TOP_NATIONALITIES, o, true)}
${az ? '' : field('email', 'Email', o, { type: 'email', hint: o.id ? 'Empty? Use “Create mailbox” above.' : 'Leave empty to create name.surname@ one of your domains' })}
${!az && !o.id ? `<label class="check" style="align-self:end"><input type="checkbox" name="create_mailbox" checked> Create mailbox in adm.tools</label>` : ''}
${az ? '' : field('phone', 'Phone', o, { required: true })}
</div>
${(() => {
  const addr = `<h2>${az ? C('address') : 'Home address (used everywhere)'}</h2>
<p class="hint">${L('Must be the real residential address.', 'Həqiqi yaşadığınız ünvan olmalıdır.')}</p>
<div class="grid">
${field('address_line1', L('House / flat number', 'Ev / mənzil nömrəsi'), o, { required: true, attrs: 'placeholder="23/4"' })}
${field('address_line2', L('Street', 'Küçə'), o, { required: true, attrs: 'placeholder="Lobzowska"' })}
${field('city', L('City', 'Şəhər'), o, { required: true })}
${field('postcode', L('Postcode', 'Poçt indeksi'), o, { required: true })}
${listSelect('country', L('Country', 'Ölkə'), LISTS.COUNTRIES, LISTS.TOP_COUNTRIES, o, true)}
</div>`;
  const tick = `<input type="hidden" name="residence_card" value="no">
<label class="check"><input type="checkbox" id="rc-tick" name="residence_card" value="yes" ${o.residence_card === 'yes' ? 'checked' : ''}> ${az ? C('residence') : 'I have a residence card (outside Azerbaijan)'}</label>`;
  if (!az) return addr + tick;
  if (!cfg.show_residence) return '';
  // Client form: address only when the residence card is ticked
  return tick + `<div id="rc-address" style="display:${o.residence_card === 'yes' ? 'block' : 'none'}">${addr}</div>
<script>(function(){var t=document.getElementById('rc-tick'),box=document.getElementById('rc-address');
function upd(){box.style.display=t.checked?'block':'none';box.querySelectorAll('input,select').forEach(function(e){if(t.checked){if(e.dataset.req)e.required=true;}else{if(e.required){e.dataset.req='1';e.required=false;}}});}
box.querySelectorAll('input[required],select[required]').forEach(function(e){e.dataset.req='1';});t.addEventListener('change',upd);upd();})();</script>`;
})()}`;
}

function kycFields(o) {
  return `<h2>KYC answers (1st Formations last page)</h2><p class="hint">Fresh wording for this order. Edit freely, or click “New KYC wording”.</p>
<div class="grid">
${textarea('kyc_relationship', 'Relationship to the company (min 5)', o, { min: 5 })}
${textarea('kyc_purpose', 'Intended purpose of business (min 50)', o, { min: 50 })}
${textarea('kyc_funding', 'Source of funding — amount, country, loan/investment/savings (min 50)', o, { min: 50 })}
${field('kyc_countries', 'Trading countries (max 3, comma separated)', o)}
${textarea('kyc_address_reason', 'Why use address services (min 5)', o, { min: 5 })}
${select('kyc_trading_start', 'When start trading', TRADING, o)}
</div>`;
}

function orderForm(o, isNew) {
  return layout(isNew ? 'New order' : o.company_name, `
<div class="row-between"><h1>${isNew ? 'New order' : esc(o.company_name)} ${isNew ? '' : badge(o.status)}</h1>
${isNew ? '' : `<div class="actions" style="margin:0">${!o.email ? `<form method="post" action="/orders/${o.id}/create-mailbox" style="margin:0"><button type="submit">Create mailbox</button></form>` : ''}${(() => {
  if (!(o.status === 'new' || o.status === 'paid')) return '';
  const need = [['email', 'email'], ['phone', 'phone'], ['address_line1', 'house number'], ['address_line2', 'street'], ['city', 'city'], ['postcode', 'postcode'], ['country', 'country'], ['dob', 'date of birth'], ['nationality', 'nationality']].filter(([k]) => !o[k]).map(([, l]) => l);
  return need.length
    ? `<span class="badge b-id_check" title="Fill these in and save first">Missing for checkout: ${need.join(', ')}</span>`
    : `<a class="btn" target="_blank" rel="noopener" href="https://www.1stformations.co.uk/buy/privacy-package/?fd_order=${o.id}">Pay at 1st Formations →</a>`;
})()}${o.order_ref && ['id_check', 'link_received', 'id_verified', 'submitted'].includes(o.status) ? `<a class="btn ghost" target="_blank" rel="noopener" href="https://orders.1stformations.co.uk/sign-in?orderId=${esc(o.order_ref)}&email=${encodeURIComponent(o.email || '')}&fd_order=${o.id}" onclick="try{navigator.clipboard.writeText(${esc(JSON.stringify(o.email || ''))})}catch(e){}" title="Also copies ${esc(o.email || '')} — paste it into the email box">Enter PVC at 1st Formations → <small>(email copied)</small></a>
${o.pvc ? `<button type="button" class="btn ghost" onclick="navigator.clipboard.writeText(${esc(JSON.stringify(o.pvc))});this.textContent='PVC copied ✓'">Copy PVC</button>` : ''}` : ''}${o.status === 'id_verified' ? `<form method="post" action="/orders/${o.id}/next-status" style="margin:0"><button class="btn" title="Use after you have entered the PVC at 1st Formations">✓ PVC entered → mark “PVC submitted”</button></form>` : ''}<form method="post" action="/orders/${o.id}/rewording" style="margin:0"><button class="btn ghost" type="submit">New KYC wording</button></form><a class="btn ghost" href="/orders/${o.id}/sheet">Copy sheet</a></div>`}</div>
<form method="post" action="${isNew ? '/orders' : '/orders/' + o.id}" class="card">
<h2>Company</h2><div class="grid">
<label><span>Partner</span><input name="partner" list="partner-list" value="${esc(o.partner)}" placeholder="who referred the client"><datalist id="partner-list">${(o.__partners || []).map(p => `<option value="${esc(p)}">`).join('')}</datalist></label>
${field('company_name', 'Company name', o, { hint: 'Leave empty → “FIRST LAST LTD”' })}
${field('sic_code', 'SIC code', o)}
</div>
${personFields(o, false)}
${kycFields(o)}
<h2>Order &amp; money</h2><div class="grid">
<label>Status<select name="status">${STATUSES.map(([k, l]) => `<option value="${k}" ${o.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
${field('order_ref', '1st Formations order ref', o)}
${field('company_number', 'Company number', o)}
${field('pvc', 'Personal Verification Code (PVC)', o, { hint: 'Filled automatically if found in email' })}
<label><span>Client mailbox password</span>${o.mailbox_password_plain ? `<div class="pw-row"><input readonly value="${esc(o.mailbox_password_plain)}" onclick="this.select()" style="font-family:ui-monospace,Menlo,monospace"><button type="button" class="btn ghost" onclick="navigator.clipboard.writeText(${esc(JSON.stringify(o.mailbox_password_plain))});this.textContent='Copied ✓'">Copy</button></div>` : ''}
<input type="password" name="mailbox_password" autocomplete="new-password" placeholder="${o.mailbox_password_plain ? 'type a new one to replace' : 'not saved yet — saved automatically at the next mail check'}">
<small>Same password is used for the client's 1st Formations account. Stored encrypted.${o.id ? ` · <label class="check" style="display:inline-flex;margin:0"><input type="checkbox" name="generate_mailbox_password"> generate new</label>` : ''}</small></label>
${field('incorporated_on', 'Incorporated on', o, { type: 'date' })}
${field('price', 'Price charged to client (£)', o, { type: 'number', attrs: 'step="0.01"' })}
${field('cost', 'Cost (£)', o, { type: 'number', attrs: 'step="0.01"' })}
${field('paid_on', 'Client paid on', o, { type: 'date' })}
</div>
${textarea('notes', 'Notes', o)}
<div class="actions"><button>${isNew ? 'Create order' : 'Save'}</button><a class="btn ghost" href="/">Cancel</a></div>
</form>
${isNew ? '' : `<form method="post" action="/orders/${o.id}/delete" onsubmit="return confirm('Delete this order?')" class="danger-zone"><button class="danger">Delete order</button></form>`}
${o.mails && o.mails.length ? `<div class="card"><h2>Emails found</h2>${o.mails.map(m => `<div class="sample"><p><b>${esc(m.subject)}</b> <span class="hint">${m.received_at ? new Date(m.received_at).toISOString().slice(0, 16).replace('T', ' ') : ''}</span></p>${m.snippet ? `<p class="hint">${esc(m.snippet.slice(0, 300))}</p>` : ''}${m.code ? `<p>PVC: <code>${esc(m.code)}</code></p>` : ''}${(m.links || '').split('\n').filter(Boolean).map(l => `<p><a href="${esc(l)}" target="_blank" rel="noopener">${esc(l.length > 90 ? l.slice(0, 90) + '…' : l)}</a></p>`).join('')}</div>`).join('')}</div>` : ''}
${o.events && o.events.length ? `<div class="card"><h2>History</h2><ul class="events">${o.events.map(e => `<li><span>${new Date(e.at).toISOString().slice(0, 16).replace('T', ' ')}</span> ${esc(e.text)}</li>`).join('')}</ul></div>` : ''}
`, { active: isNew ? 'new' : 'orders' });
}

function sheet(o) {
  const line = (k, v) => `<tr><th>${k}</th><td><code>${esc(v)}</code></td></tr>`;
  return layout('Sheet', `<h1>${esc(o.company_name)}</h1><p class="hint">Click a value to copy it.</p>
<div class="card"><table class="sheet" onclick="if(event.target.tagName==='CODE'){navigator.clipboard.writeText(event.target.textContent);event.target.classList.add('copied')}">
${line('Company name', o.company_name)}${line('SIC', o.sic_code)}${line('Title', o.title)}${line('First name', o.first_name)}${line('Last name', o.last_name)}
${line('Date of birth', day(o.dob))}${line('Nationality', o.nationality)}${line('Email', o.email)}${line('Phone', o.phone)}
${line('House no.', o.address_line1)}${line('Street', o.address_line2)}${line('City', o.city)}${line('Postcode', o.postcode)}${line('Country', o.country)}
${line('Relationship', o.kyc_relationship)}${line('Purpose', o.kyc_purpose)}${line('Funding', o.kyc_funding)}${line('Countries', o.kyc_countries)}
${line('Address reason', o.kyc_address_reason)}${line('Trading start', o.kyc_trading_start)}
</table></div><a class="btn ghost" href="/orders/${o.id}">Back</a>`);
}

function finance(rows, months, totals, from, to) {
  return layout('Cost & Profit', `<div class="row-between"><h1>Cost &amp; Profit</h1>
<form class="search"><input type="month" name="from" value="${esc(from)}"> → <input type="month" name="to" value="${esc(to)}"><button>Filter</button></form></div>
<div class="kpis">
<div class="kpi"><span>Companies</span><b>${totals.count}</b></div>
<div class="kpi"><span>Revenue</span><b>${money(totals.revenue)}</b></div>
<div class="kpi"><span>Cost</span><b>${money(totals.cost)}</b></div>
<div class="kpi good"><span>Profit</span><b>${money(totals.revenue - totals.cost)}</b></div>
</div>
<div class="card flush"><h2 class="pad">By month</h2><table class="list"><thead><tr><th>Month</th><th class="r">Companies</th><th class="r">Revenue</th><th class="r">Cost</th><th class="r">Profit</th></tr></thead><tbody>
${months.map(m => `<tr><td>${m.month}</td><td class="r">${m.count}</td><td class="r">${money(m.revenue)}</td><td class="r">${money(m.cost)}</td><td class="r"><b>${money(m.revenue - m.cost)}</b></td></tr>`).join('') || '<tr><td colspan="5" class="empty">No data</td></tr>'}
</tbody></table></div>
<div class="card flush"><h2 class="pad">Per company <small>(edit price/cost and press Enter)</small></h2><table class="list"><thead><tr><th>Date</th><th>Company</th><th>Status</th><th class="r">Price</th><th class="r">Cost</th><th class="r">Profit</th></tr></thead><tbody>
${rows.map(o => `<tr><td>${day(o.paid_on || o.created_at)}</td><td><a href="/orders/${o.id}">${esc(o.company_name)}</a></td><td>${badge(o.status)}</td>
<td class="r"><form method="post" action="/orders/${o.id}/money" class="inline"><input type="number" step="0.01" name="price" value="${esc(o.price)}" placeholder="price"><input type="hidden" name="cost" value="${esc(o.cost)}"></form></td>
<td class="r"><form method="post" action="/orders/${o.id}/money" class="inline"><input type="hidden" name="price" value="${esc(o.price)}"><input type="number" step="0.01" name="cost" value="${esc(o.cost)}"></form></td>
<td class="r"><b>${o.price != null ? money(o.price - (o.cost || 0)) : '—'}</b></td></tr>`).join('') || '<tr><td colspan="6" class="empty">No orders</td></tr>'}
</tbody></table></div>
<p class="hint">Cancelled orders are not counted. Date = “client paid on”, or the order date if empty.</p>`, { active: 'finance' });
}

function settingsPage(s, baseUrl, apiKey, saved, samples = [], m = {}) {
  return layout('Settings', `<h1>Settings</h1>${saved ? '<p class="ok">Saved.</p>' : ''}
<div class="card"><h2>Client form link</h2><p>Send this to clients. Their answers arrive here as “New” orders.</p>
<p><code class="big">${esc(baseUrl)}/apply</code></p></div>
<div class="card"><h2>Chrome filler</h2>
<p>1. <a class="btn" href="/extension.zip">Download filler extension</a> and unzip it.<br>
2. Chrome → <code>chrome://extensions</code> → turn on <b>Developer mode</b> → <b>Load unpacked</b> → choose the unzipped folder.
(Updating? Remove the old one first.)<br>
3. On 1st Formations a “Formation Desk” panel appears: pick the order and click <b>Fill this page</b> on each page. It never types passwords or card numbers and never clicks Pay/Submit.</p></div>
<div class="card" id="mail"><h2>Mail check → Telegram</h2>
${m.note ? `<p class="ok">${esc(m.note)}</p>` : ''}
<p>Checks client mailboxes for 1st Formations / Companies House emails (${esc(m.hours || '')}) for orders in “Details submitted” or “Waiting ID verification”, saves links and codes on the order, and sends them to Telegram.</p>
<table class="sheet">
<tr><th>Mail server (MAIL_HOST)</th><td>${m.host ? esc(m.host) : '<span class="err">not set</span>'}</td></tr>
<tr><th>Admin inbox (MAIL_USER)</th><td>${m.adminInbox ? esc(m.adminInbox) : '— (using per-order mailbox passwords)'}</td></tr>
<tr><th>Telegram bot</th><td>${m.telegram ? 'set' : '<span class="err">TELEGRAM_BOT_TOKEN not set</span>'}${m.telegram && !m.telegramChat ? ' · chat id missing' : ''}</td></tr>
<tr><th>Last check</th><td>${esc(s.mail_last_check || 'never')}</td></tr>
</table>
<div class="actions"><form method="post" action="/mail/check" style="margin:0"><button>Check mail now</button></form>
<form method="post" action="/adm/check" style="margin:0"><button class="btn ghost" type="submit">Check adm.tools API</button></form>
<form method="post" action="/adm/sync-webhooks" style="margin:0"><button class="btn ghost" type="submit">Add all mailboxes to webhooks</button></form>
<form method="post" action="/mail/telegram-test" style="margin:0"><button class="btn ghost" type="submit">${m.telegramChat ? 'Send Telegram test' : 'Find my Telegram chat id'}</button></form></div>
<p><b>All domains → one place:</b> in adm.tools create one webhook per mail domain (Mail → domain → Webhooks → Create): URL <code>${esc(baseUrl)}/hooks/mail</code>, all mailboxes, event “New email in mailbox”. Put every webhook token in Railway as MAIL_WEBHOOK_TOKEN, comma separated. Emails then arrive here and in Telegram instantly; with the mailbox password saved on the order, the full link is fetched too.</p>
<p class="hint">Railway variables: MAIL_HOST (mail.adm.tools), MAIL_PORT (993), MAIL_USER + MAIL_PASSWORD (only for one admin inbox), TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, MAIL_WEBHOOK_TOKEN, ADM_ACCOUNT_ID.</p></div>
<form method="post" action="/settings" class="card"><h2>Defaults for new orders</h2><div class="grid">
<label>Default cost (£)<input name="default_cost" type="number" step="0.01" value="${esc(s.default_cost)}"></label>
<label>Default price (£)<input name="default_price" type="number" step="0.01" value="${esc(s.default_price)}"></label>
<label>Default SIC code<input name="default_sic" value="${esc(s.default_sic)}"></label>
<label>SIC label<input name="default_sic_label" value="${esc(s.default_sic_label)}"></label>
<label>KYC trading countries<input name="kyc_countries" value="${esc(s.kyc_countries)}"></label>
<label>Mailbox password pattern<input name="mailbox_password_pattern" value="${esc(s.mailbox_password_pattern)}"><small>{First} = first name exactly as typed on the order</small></label>
<label>Client mail domains<input name="client_mail_domains" value="${esc(s.client_mail_domains)}" placeholder="empty = all domains"><small>Comma separated, e.g. brevian.uk, kinetra.online. New mailboxes go to a random one.</small></label>
<label>KYC trading start<select name="kyc_trading_start">${TRADING.map(x => `<option ${s.kyc_trading_start === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
</div><div class="actions"><button>Save settings</button></div></form>
<div class="card"><h2>KYC wording (new for every order)</h2>
<p class="hint">Each order gets its own wording of the same story: sole director · home furniture and outdoor tools sold online through marketplaces · personal savings from years of employment · no UK address. Three examples (refresh for more):</p>
${samples.map(k => `<div class="sample"><p><b>Relationship:</b> ${esc(k.kyc_relationship)}</p><p><b>Purpose:</b> ${esc(k.kyc_purpose)}</p><p><b>Funding:</b> ${esc(k.kyc_funding)}</p><p><b>Address services:</b> ${esc(k.kyc_address_reason)}</p></div>`).join('')}
</div>
<form method="post" action="/settings/partners" class="card" id="partners"><h2>Partners</h2>
<p class="hint">Names typed by clients on the form. Fix or rename a name here and all its orders follow (type the same name on two rows to merge them).</p>
${(() => { const counts = s.__partnerCounts || {}; const names = Object.keys(counts); return names.length ? names.map(p => `<div class="row-between" style="justify-content:flex-start;gap:8px;margin-bottom:6px"><input type="hidden" name="partner_old" value="${esc(p)}"><input name="partner_new" value="${esc(p)}" style="max-width:320px"><span class="hint" style="margin:0">${counts[p]} order(s)</span></div>`).join('') + '<div class="actions"><button>Save partners</button></div>' : '<p class="hint">No partners yet.</p>'; })()}
</form>
<form method="post" action="/settings/form" class="card" id="clientform"><h2>Client form</h2>
<p class="hint">Edit what clients see at <code>${esc(baseUrl)}/apply</code>. Empty a box to go back to the default text.</p>
<div class="grid">${FORM_SWITCHES.map(([k, l]) => `<label class="check"><input type="hidden" name="form_${k}" value="0"><input type="checkbox" name="form_${k}" value="1" ${formCfg(s)[k] ? 'checked' : ''}> ${esc(l)}</label>`).join('')}</div>
<table class="sheet" style="width:100%;margin-top:10px"><tr><th></th><th>Azərbaycan</th><th>English</th></tr>
${FORM_TEXTS.map(([k, l]) => `<tr><th>${esc(l)}</th><td><input name="form_${k}_az" value="${esc(formCfg(s)[k + '_az'])}"></td><td><input name="form_${k}_en" value="${esc(formCfg(s)[k + '_en'])}"></td></tr>`).join('')}
</table>
<div class="actions"><button>Save client form</button><a class="btn ghost" href="/apply" target="_blank">Open the form →</a></div></form>`, { active: 'settings' });
}

function applyPage(o, error, s = {}) {
  const cfg = formCfg(s);
  const L = (az, en) => `${esc(az)}${cfg.show_english ? ` <span class="en">/ ${esc(en)}</span>` : ''}`;
  const C = k => L(cfg[k + '_az'], cfg[k + '_en']);
  const partnerInput = `<input name="partner" required value="${esc(o.partner)}" autocomplete="off">`;
  return layout(cfg.heading_az, `<div class="narrow-wide"><h1>${C('heading')}</h1>
<p class="hint">${C('intro')}</p>
${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post" action="/apply" class="card">
<div class="partner-box"><label><span>${C('partner')} *</span>${partnerInput}<small>${C('partner_hint')}</small></label></div>
${personFields(o, true, cfg)}
${cfg.show_business ? `<h2>${C('business')}</h2><div class="grid">
<label><span>${C('business_q')}${cfg.require_business ? ' *' : ''}</span><textarea name="kyc_purpose" rows="2" ${cfg.require_business ? 'required' : ''}>${esc(o.kyc_purpose)}</textarea></label>
</div>` : ''}
<label class="check"><input type="checkbox" name="consent" required> ${C('consent')}</label>
<div class="actions"><button>${esc(cfg.submit_az)}${cfg.show_english ? ' / ' + esc(cfg.submit_en) : ''}</button></div></form></div>`, { nav: false });
}

function thanksPage(s = {}) {
  const cfg = formCfg(s);
  return layout(cfg.thanks_az, `<div class="card narrow"><h1>${esc(cfg.thanks_az)}${cfg.show_english ? ` <span class="en">/ ${esc(cfg.thanks_en)}</span>` : ''}</h1>
<p>${esc(cfg.thanks_text_az)}</p>${cfg.show_english ? `<p class="en">${esc(cfg.thanks_text_en)}</p>` : ''}</div>`, { nav: false });
}

module.exports = { layout, loginPage, dashboard, orderForm, sheet, finance, settingsPage, applyPage, thanksPage, STATUSES, statusLabel };
