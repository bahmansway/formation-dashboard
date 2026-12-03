// Formation Desk Filler — fills visible fields on 1st Formations pages from the selected order.
// Safety: never touches password fields, card fields (Stripe iframes), T&C / consent checkboxes,
// and never clicks Pay / Submit / Next. You review and click those yourself.
(() => {
  if (window.top !== window || document.getElementById('fd-panel')) return;

  const send = msg => new Promise((res, rej) => chrome.runtime.sendMessage(msg, r =>
    !r ? rej(new Error(chrome.runtime.lastError ? chrome.runtime.lastError.message : 'no reply')) : r.ok ? res(r.data) : rej(new Error(r.error))));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

  // ---------- panel ----------
  const panel = document.createElement('div');
  panel.id = 'fd-panel';
  panel.innerHTML = `<div class="fd-head"><span>Formation Desk</span><button class="fd-min" title="Minimise">–</button></div>
<div class="fd-body"><select id="fd-order"><option value="">Loading orders…</option></select>
<button class="fd-btn" id="fd-fill">Fill this page</button>
<button class="fd-btn alt" id="fd-ref" style="display:none">Save order ref → “Waiting ID”</button>
<div class="fd-msg" id="fd-msg"></div></div>`;
  document.body.appendChild(panel);
  const $ = id => panel.querySelector('#' + id);
  const msg = t => { $('fd-msg').textContent = t; };
  chrome.storage.local.get(['fdSmall'], v => { if (v.fdSmall) panel.classList.add('fd-small'); });
  panel.querySelector('.fd-min').onclick = () => {
    panel.classList.toggle('fd-small');
    chrome.storage.local.set({ fdSmall: panel.classList.contains('fd-small') });
  };

  async function loadOrders() {
    try {
      const orders = await send({ type: 'list' });
      const { fdOrder } = await chrome.storage.local.get('fdOrder');
      $('fd-order').innerHTML = '<option value="">— choose order —</option>' + orders.map(o =>
        `<option value="${o.id}" ${String(o.id) === String(fdOrder) ? 'selected' : ''}>#${o.id} ${escapeHtml(o.company_name || '')} (${o.status})</option>`).join('');
      if (!orders.length) msg('No open orders in the dashboard.');
    } catch (e) { msg('Cannot reach dashboard: ' + e.message); }
  }
  const escapeHtml = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  $('fd-order').onchange = e => chrome.storage.local.set({ fdOrder: e.target.value });
  loadOrders();

  // On the confirmation page: offer to save the order reference.
  const refMatch = location.pathname.startsWith('/confirmation') && new URLSearchParams(location.search).get('o');
  if (refMatch) $('fd-ref').style.display = 'block';
  $('fd-ref').onclick = async () => {
    const id = $('fd-order').value;
    if (!id) return msg('Choose the order first.');
    try {
      await send({ type: 'update', id, data: { order_ref: refMatch, status: 'id_check', event: 'Submitted at 1st Formations, order ' + refMatch } });
      msg('Saved order ref ' + refMatch + '. Status → Waiting ID verification.');
    } catch (e) { msg('Error: ' + e.message); }
  };

  // ---------- field helpers ----------
  const visible = el => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  function describe(el) {
    const parts = [el.name, el.id, el.placeholder, el.getAttribute('aria-label')];
    if (el.labels) for (const l of el.labels) parts.push(l.innerText);
    // nearby text: walk up a few levels and take label-ish text before the field
    let node = el;
    for (let i = 0; i < 4 && node && node.parentElement; i++) {
      node = node.parentElement;
      const lbl = node.querySelector('label, .label, legend, h3, h4, strong, b');
      if (lbl && !lbl.contains(el)) { parts.push(lbl.innerText); break; }
    }
    return norm(parts.filter(Boolean).join(' | '));
  }
  function setValue(el, value) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    el.focus();
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    el.classList.add('fd-filled');
  }
  function chooseOption(sel, wanted) {
    const w = norm(wanted);
    if (!w) return false;
    const opts = [...sel.options];
    const o = opts.find(x => norm(x.text) === w || norm(x.value) === w)
      || opts.find(x => norm(x.text).startsWith(w))
      || (w.length > 3 && opts.find(x => norm(x.text).includes(w)));
    if (!o) return false;
    setValue(sel, o.value);
    return true;
  }
  function fill(el, value) {
    if (value === null || value === undefined || value === '') return false;
    if (el.tagName === 'SELECT') return chooseOption(el, value);
    if (el.value && norm(el.value) === norm(value)) return true;
    setValue(el, String(value));
    return true;
  }
  const isUnsafe = el => el.type === 'password' || el.type === 'checkbox' || el.type === 'radio' || el.type === 'file'
    || /card|cvc|cvv|expir|password|personal verification|pvc/i.test(describe(el));

  // ---------- mapping rules (first match wins) ----------
  function rules(o) {
    const dob = o.dob ? String(o.dob).slice(0, 10).split('-') : null; // [yyyy, mm, dd]
    const countryUpper = (o.country || '').toUpperCase();
    return [
      // KYC (cart page)
      [/relationship to the company/, o.kyc_relationship],
      [/intended purpose/, o.kyc_purpose],
      [/source of funding/, o.kyc_funding],
      [/address services/, o.kyc_address_reason],
      [/start trading/, o.kyc_trading_start],
      // address widget (_NameNumber, _Street, _Town, _County, _PostCode, _Country)
      [/_namenumber|house|building|name\/number/, o.address_line1],
      [/_street|street/, o.address_line2],
      [/_town|town|city/, o.city],
      [/_county|county/, null],
      [/_postcode(?!lookup)|post ?code|zip/, o.postcode, el => !/lookup/i.test(el.id)],
      [/_country|^country|country\b/, countryUpper || o.country, el => el.tagName === 'SELECT' || !/trade/.test(describe(el))],
      // person
      [/user-title|\btitle\b/, o.title],
      [/user-firstname|first ?name/, o.first_name],
      [/user-lastname|last ?name|surname/, o.last_name],
      [/user-phone|phone|telephone|mobile/, o.phone],
      [/e-?mail|ef-uname|username/, o.email],
      [/nationality/, o.nationality],
      // company
      [/company ?name/, o.company_name],
      // cardholder date of birth as a single date input
      [/date of birth|dob/, dob ? `${dob[0]}-${dob[1]}-${dob[2]}` : null, el => el.type === 'date'],
    ];
  }

  function fillDob(o, log) {
    if (!o.dob) return;
    const [y, m, d] = String(o.dob).slice(0, 10).split('-');
    const selects = [...document.querySelectorAll('select')].filter(visible);
    for (const s of selects) {
      const vals = [...s.options].map(x => x.text.trim());
      const has = v => vals.includes(v);
      if (has('31') && has('01') && vals.length <= 33 && !has('2000')) { if (chooseOption(s, d)) log.push('Day of birth'); }
      else if (has('12') && has('01') && vals.length <= 14) { if (chooseOption(s, m)) log.push('Month of birth'); }
      else if (has(y) && has('1990')) { if (chooseOption(s, y)) log.push('Year of birth'); }
    }
  }

  async function fillCountries(o, log) {
    if (!o.kyc_countries) return;
    const input = [...document.querySelectorAll('input[type=text], input:not([type])')].filter(visible)
      .find(el => /countries where you intend to trade|intend to trade/.test(describe(el)));
    if (!input) return;
    const existing = norm(input.closest('div, section') ? input.closest('div, section').innerText : '');
    for (const c of o.kyc_countries.split(',').map(s => s.trim()).filter(Boolean).slice(0, 3)) {
      if (existing.includes(norm(c))) continue;
      setValue(input, c);
      await sleep(700);
      const item = [...document.querySelectorAll('[role=option], .ui-menu-item, .autocomplete-suggestion, .tt-suggestion, li')]
        .filter(visible).find(li => norm(li.innerText) === norm(c));
      if (item) item.click();
      else ['keydown', 'keypress', 'keyup'].forEach(t => input.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })));
      await sleep(400);
      log.push('Country: ' + c);
    }
  }

  async function fillPage() {
    const id = $('fd-order').value;
    if (!id) return msg('Choose the order first.');
    msg('Filling…');
    let o;
    try { o = await send({ type: 'get', id }); } catch (e) { return msg('Error: ' + e.message); }
    const log = [];
    const fields = [...document.querySelectorAll('input, select, textarea')].filter(el => visible(el) && !el.disabled && !el.readOnly && !isUnsafe(el));
    const R = rules(o);
    for (const el of fields) {
      const d = describe(el);
      if (/countries where you intend|intend to trade/.test(d)) continue;
      if (/search|lookup/.test(d) && !/company name/.test(d)) continue;
      for (const [re, value, guard] of R) {
        if (!re.test(d)) continue;
        if (guard && !guard(el)) continue;
        if (value === null || value === undefined) break;
        if (fill(el, value)) log.push(d.split('|').filter(Boolean)[0].slice(0, 40));
        break;
      }
    }
    fillDob(o, log);
    await fillCountries(o, log);
    msg(log.length ? `Filled ${log.length} field(s):\n• ` + log.join('\n• ') + '\n\nCheck the green fields, then click Next / Save yourself.' : 'Nothing to fill on this page.');
  }
  $('fd-fill').onclick = fillPage;
})();
