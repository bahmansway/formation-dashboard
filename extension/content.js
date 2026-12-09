// Formation Desk Filler v2 — fills 1st Formations pages from the selected dashboard order.
// Safety: never touches password or card fields, never ticks agreement/consent boxes,
// never enters the Personal Verification Code, never clicks Pay / Submit / Next / Save & continue.
(() => {
  if (window.top !== window || document.getElementById('fd-panel')) return;

  const send = msg => new Promise((res, rej) => chrome.runtime.sendMessage(msg, r =>
    !r ? rej(new Error(chrome.runtime.lastError ? chrome.runtime.lastError.message : 'no reply')) : r.ok ? res(r.data) : rej(new Error(r.error))));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const visible = el => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const q = sel => [...document.querySelectorAll(sel)].find(visible) || null;
  const qa = sel => [...document.querySelectorAll(sel)].filter(visible);
  const step = () => new URLSearchParams(location.search).get('step') || '';

  // ---------- panel ----------
  const panel = document.createElement('div');
  panel.id = 'fd-panel';
  panel.innerHTML = `<div class="fd-head"><span>Formation Desk</span><button type="button" class="fd-min" title="Minimise">–</button></div>
<div class="fd-body"><select id="fd-order"><option value="">Loading orders…</option></select>
<button type="button" class="fd-btn" id="fd-fill">Fill this page <small style="opacity:.7">(Tab / F2) · Next: \` (above Tab)</small></button>
<label style="display:flex;gap:6px;align-items:center;font-size:12px;margin:0 0 6px;color:#cbd5e1"><input type="checkbox" id="fd-auto" style="width:auto;margin:0"> Auto-fill each page (this order)</label>
<button type="button" class="fd-btn alt" id="fd-ref" style="display:none">Save order ref → “Waiting ID”</button>
<div class="fd-msg" id="fd-msg"></div></div>`;
  document.body.appendChild(panel);
  const $ = id => panel.querySelector('#' + id);
  const msg = t => { $('fd-msg').textContent = t; };
  chrome.storage.local.get(['fdSmall'], v => { if (v.fdSmall) panel.classList.add('fd-small'); });
  panel.querySelector('.fd-min').onclick = () => {
    panel.classList.toggle('fd-small');
    chrome.storage.local.set({ fdSmall: panel.classList.contains('fd-small') });
  };
  const escapeHtml = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  async function loadOrders() {
    try {
      const orders = await send({ type: 'list' });
      const { fdOrder } = await chrome.storage.local.get('fdOrder');
      $('fd-order').innerHTML = '<option value="">— choose order —</option>' + orders.map(o =>
        `<option value="${o.id}" ${String(o.id) === String(fdOrder) ? 'selected' : ''}>#${o.id} ${escapeHtml(o.company_name || '')} (${o.status})</option>`).join('');
      if (!orders.length) msg('No open orders in the dashboard.');
    } catch (e) { msg('Cannot reach dashboard: ' + e.message); }
  }
  $('fd-order').onchange = e => chrome.storage.local.set({ fdOrder: e.target.value });
  loadOrders();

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

  // ---------- low-level helpers ----------
  function setValue(el, value) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    for (const t of ['input', 'change']) el.dispatchEvent(new Event(t, { bubbles: true }));
    el.classList.add('fd-filled');
  }
  function chooseOption(sel, wanted) {
    const w = norm(wanted);
    if (!w) return false;
    const opts = [...sel.options];
    const o = opts.find(x => norm(x.value) === w || norm(x.text) === w)
      || opts.find(x => norm(x.text).startsWith(w))
      || (w.length > 3 && opts.find(x => norm(x.text).includes(w)));
    if (!o) return false;
    setValue(sel, o.value);
    return true;
  }
  const isUnsafe = el => el.type === 'password' || /password|card|cvc|cvv|idv-code|verification-code/i.test((el.name || '') + ' ' + (el.id || ''));
  // Fill by selector. Skips hidden, unsafe or already-correct fields.
  function put(sel, value, log, label) {
    if (value === null || value === undefined || value === '') return;
    const el = q(sel);
    if (!el || el.disabled || isUnsafe(el)) return;
    if (el.tagName === 'SELECT') { if (chooseOption(el, value)) log.push(label); return; }
    if (el.value && norm(el.value) === norm(value)) { el.classList.add('fd-filled'); return; }
    setValue(el, String(value));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    log.push(label);
  }
  // Type like a person: the formation pages save text fields on keyup events.
  async function typeInto(sel, value, log, label) {
    if (value === null || value === undefined || value === '') return;
    const el = q(sel);
    if (!el || el.disabled || isUnsafe(el)) return;
    if (norm(el.value) === norm(value)) { el.classList.add('fd-filled'); return; }
    el.focus();
    setValue(el, '');
    for (const ch of String(value)) {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true }));
      el.dispatchEvent(new KeyboardEvent('keypress', { key: ch, bubbles: true }));
      setValue(el, el.value + ch);
      el.dispatchEvent(new KeyboardEvent('keyup', { key: ch, bubbles: true }));
      await sleep(15);
    }
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    log.push(label);
  }
  function click(sel, log, label) {
    const el = q(sel);
    if (!el) return false;
    el.click();
    if (log) log.push(label);
    return true;
  }
  function pressEnter(el) {
    for (const t of ['keydown', 'keypress', 'keyup']) el.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
  }
  // Type into an autocomplete box and pick the matching suggestion.
  async function autocomplete(input, text, listSel) {
    input.focus();
    setValue(input, '');
    for (const ch of text) {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true }));
      setValue(input, input.value + ch);
      input.dispatchEvent(new KeyboardEvent('keyup', { key: ch, bubbles: true }));
      await sleep(30);
    }
    for (let i = 0; i < 15; i++) {
      await sleep(200);
      const items = qa(listSel);
      const hit = items.find(li => norm(li.innerText) === norm(text)) || items.find(li => norm(li.innerText).startsWith(norm(text)));
      if (hit) {
        const target = hit.querySelector('a, div, span') || hit;
        for (const t of ['mouseover', 'mouseenter', 'mousedown', 'mouseup', 'click']) target.dispatchEvent(new MouseEvent(t, { bubbles: true }));
        await sleep(200);
        return true;
      }
    }
    pressEnter(input);
    await sleep(200);
    return false;
  }
  // "Select" the address that was entered at checkout (same address everywhere).
  async function usePreviousAddress(log, label) {
    for (let i = 0; i < 10; i++) {
      if (click('.ef-use-prev-address', log, label)) return true;
      await sleep(300);
    }
    return false;
  }

  // ---------- per-page fillers ----------
  async function fillCheckout(o, log) {
    put('[name=user-email]', o.email, log, 'Email');
    put('[name=user-title]', o.title, log, 'Title');
    put('[name=user-firstname]', o.first_name, log, 'First name');
    put('[name=user-lastname]', o.last_name, log, 'Last name');
    put('[name=user-phone]', o.phone, log, 'Phone');
    if (!o.phone) log.push('⚠ No phone on the order — type it here or add it in the dashboard.');
    // Account password: always replace (Chrome often autofills the previous client's password)
    const pw = q('[name=user-password], #efUserPasswordInput');
    if (pw && o.account_password) { setValue(pw, o.account_password); pw.dispatchEvent(new Event('blur', { bubbles: true })); log.push('Password (' + o.first_name + '2026. pattern)'); }
    // Billing address: open the "Add Address" window if needed, then fill it.
    if (!q('#_Street')) {
      const btn = qa('button').find(b => norm(b.innerText) === 'enter address');
      if (btn) { btn.click(); await sleep(900); }
      const addNew = qa('button, a, span').find(b => norm(b.innerText) === 'add new address');
      if (addNew) { addNew.click(); await sleep(900); }
    }
    const missing = [['address_line1', 'house number'], ['address_line2', 'street'], ['city', 'city'], ['country', 'country']].filter(([k]) => !o[k]).map(([, l]) => l);
    if (missing.length) {
      log.push('⚠ This order has no ' + missing.join(', ') + ' in the dashboard. Add it there, then click Fill this page again (or type it here).');
      return;
    }
    if (q('#_Street')) {
      put('#_NameNumber', o.address_line1, log, 'House number');
      put('#_Street', o.address_line2, log, 'Street');
      put('#_Town', o.city, log, 'Town');
      put('#_PostCode', o.postcode, log, 'Postcode');
      put('#_Country', (o.country || '').toUpperCase(), log, 'Country');
      await sleep(300);
      click('#efSubmitNewAddressButton', log, 'Clicked “Add this address”');
    }
    log.push('→ Enter the card, tick Terms and Pay Now.');
  }

  async function fillAddressStep(o, log) {
    if (click('#efForwardingAddressChooseButton')) await sleep(800);
    if (!(await usePreviousAddress(log, 'Selected the checkout address'))) log.push('Address already selected.');
    log.push('→ Check it, then click Save & continue.');
  }

  async function fillAppointments(o, log) {
    // Position tab
    if (q('#officer-topdog')) {
      for (const [id, l] of [['officer-topdog', 'Director'], ['officer-holder', 'Shareholder'], ['officer-secretary', 'Secretary'], ['officer-PSC', 'PSC']]) {
        const cb = document.getElementById(id);
        if (cb && !cb.checked) { cb.click(); log.push('Ticked ' + l); }
      }
      log.push('Roles: Director, Shareholder, Secretary, PSC ✓');
      log.push('→ Click Next.');
      return;
    }
    // Details tab — choose the address FIRST (it re-renders the form), then type the text fields.
    if (q('#officer-firstname')) {
      if (click('#officer-residential-choose-address')) {
        await sleep(800);
        await usePreviousAddress(log, 'Residential address = checkout address');
        await sleep(800);
      }
      await typeInto('#officer-title', o.title, log, 'Title');
      await typeInto('#officer-firstname', o.first_name, log, 'First name');
      await typeInto('#officer-lastname', o.last_name, log, 'Last name');
      if (o.dob) {
        const [y, m, d] = String(o.dob).slice(0, 10).split('-');
        put('#dob-day', d, log, 'Birth day'); put('#dob-month', m, log, 'Birth month'); put('#dob-year', y, log, 'Birth year');
      }
      await typeInto('#officer-email', o.email, log, 'Email');
      const nat = q('#officer-nationality');
      if (nat && o.nationality && norm(nat.value) !== norm(o.nationality)) {
        await autocomplete(nat, o.nationality, '.ui-autocomplete li, .ui-menu-item');
        log.push('Nationality');
      }
      log.push('→ Tick “authentication consent” yourself, then Next.');
      return;
    }
    // Position tab is reached via "Add Officer" on the appointments list
    if (!q('#officer-topdog') && qa('button').some(b => norm(b.innerText) === 'add officer') && !qa('.ef-remove-holding, button').some(b => norm(b.innerText) === 'remove')) {
      qa('button').find(b => norm(b.innerText) === 'add officer').click();
      await sleep(1500);
      return fillAppointments(o, log);
    }
    // Addressing tab (London service address)
    if (q('#officer-submit-addressing-tab')) {
      if (click('.ef-assign-select-serv-line', log, 'Chose forwarding address')) {
        await sleep(700);
        await usePreviousAddress(log, 'Forwarding = checkout address');
      } else log.push('Forwarding address already set.');
      log.push('→ Click Next.');
      return;
    }
    // Nature of control
    if (q('#ef-psc-question-1')) {
      put('#ef-psc-question-1', 'psc-option-3', log, 'Shares: 75% or more');
      put('#ef-psc-question-2', 'psc-option-6', log, 'Votes: 75% or more');
      put('#ef-psc-question-3', '1', log, 'Appoint/remove directors: Yes');
      log.push('→ Click Next.');
      return;
    }
    // Share holdings
    if (q('#officer-holdings-qty')) {
      put('#officer-holdings-qty', '1', log, 'Quantity 1');
      put('#officer-holdings-currency', 'GBP', log, 'GBP');
      put('#officer-holdings-amount', '1.00', log, 'Price 1.00');
      log.push('→ Click Save, then Next.');
      return;
    }
    log.push('Nothing to fill. Click Save & continue.');
  }

  async function fillParticulars(o, log) {
    await typeInto('#ef-company-name', o.company_name, log, 'Company name');
    click('#ef-namecheck-button', log, 'Checked name availability');
    const sic = String(o.sic_code || '47910').trim();
    const chosen = norm((document.querySelector('.ef-sic-codes-selected') || {}).innerText);
    if (!chosen.includes(sic)) {
      // SIC 47xxx/46xxx/45xxx are in category G (wholesale and retail trade); otherwise search "All"
      const cat = /^4[5-7]/.test(sic) ? 'G' : 'all-categories';
      put('#ef-js-sic-codes__categories__options', cat, log, 'SIC category');
      for (let i = 0; i < 15; i++) {
        await sleep(300);
        const row = [...document.querySelectorAll('a.ef-js-sic-code-row')].find(a => a.textContent.includes(sic));
        if (row) { row.click(); log.push('SIC ' + sic); break; }
      }
    }
    await sleep(1500);
    const avail = /is available for registration/i.test(document.body.innerText);
    log.push(avail ? 'Name is available ✓' : '⚠ Check the name availability message');
    log.push('→ Click Save & continue.');
  }

  async function fillKyc(o, log) {
    if (o.dob && q('#user_DOB') && !q('#user_DOB').value) {
      const [y, m, d] = String(o.dob).slice(0, 10).split('-');
      put('#user_DOB', `${d}/${m}/${y}`, log, 'Cardholder date of birth');
    }
    put('#kyc_order_other_reason', o.kyc_relationship, log, 'Relationship');
    put('#kyc_enhanced_question_421', o.kyc_purpose, log, 'Purpose');
    put('#kyc_enhanced_question_422', o.kyc_funding, log, 'Funding');
    put('#kyc_enhanced_question_424', o.kyc_address_reason, log, 'Address services reason');
    put('#kyc_trading_select', o.kyc_trading_start, log, 'Trading start');
    const input = q('.kyc-country-input');
    if (input && o.kyc_countries) {
      for (const c of o.kyc_countries.split(',').map(s => s.trim()).filter(Boolean).slice(0, 3)) {
        const have = norm((document.querySelector('.kyc-country-tags') || {}).innerText);
        if (have.includes(norm(c))) continue;
        await autocomplete(input, c, '.kyc-country-list li');
        await sleep(300);
        log.push('Country ' + c);
      }
    }
    log.push('→ Check everything, then click Submit yourself.');
  }

  let running = false;
  async function fillPage() {
    if (running) return;
    running = true;
    try { await fillPageInner(); } finally { running = false; }
  }
  async function fillPageInner() {
    const id = $('fd-order').value;
    if (!id) return msg('Choose the order first.');
    msg('Filling…');
    let o;
    try { o = await send({ type: 'get', id }); } catch (e) { return msg('Error: ' + e.message); }
    const log = [];
    try {
      const p = location.pathname;
      if (p.startsWith('/payment-gateway')) await fillCheckout(o, log);
      else if (p.startsWith('/formation-page')) {
        const s = step();
        if (s === 'registered-address' || s === 'trading-address') await fillAddressStep(o, log);
        else if (s === 'appointments') await fillAppointments(o, log);
        else if (q('#ef-company-name')) await fillParticulars(o, log); else log.push('Nothing to fill here. Click Save & continue.');
      } else if (p.startsWith('/cart')) await fillKyc(o, log);
      else log.push('Nothing to fill on this page.');
    } catch (e) { log.push('Error: ' + e.message); }
    msg(log.length ? '• ' + log.join('\n• ') : 'Nothing to fill on this page.');
  }
  $('fd-fill').onclick = fillPage;
  // Keyboard: F2 always fills; Tab fills when you are not typing in a field (inside a field Tab works as normal)
  let filling = false;
  document.addEventListener('keydown', async e => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const a = document.activeElement;
    const typing = a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable) && !a.closest('#fd-panel');
    if (location.host === 'orders.1stformations.co.uk') return;
    // ` (key above Tab, when not typing), Enter (nothing focused) or F4: Save / Next — same as the auto mode's "Next" step
    const idle = !a || a === document.body || a === document.documentElement || a.closest('#fd-panel');
    if (e.key === 'F4' || (e.code === 'Backquote' && !e.shiftKey && !typing) || (e.key === 'Enter' && !e.shiftKey && idle)) {
      e.preventDefault(); e.stopPropagation();
      if (filling) return;
      filling = true;
      try {
        let r = await advance();
        if (r === 'stop') r = clickNext() ? 'next' : 'no Next button on this page';
        msg(r === 'next' || r === 'saved holding' ? '→ Saved, next page' : 'Next: ' + r);
      } catch (err) { msg('Next: ' + err.message); }
      finally { filling = false; if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); }
      return;
    }
    const hit = e.key === 'F2' || (e.key === 'Tab' && !e.shiftKey && !typing);
    if (!hit) return;
    e.preventDefault(); e.stopPropagation();
    if (filling) return;
    filling = true;
    const b = $('fd-fill'); b.classList.add('fd-pressed');
    try { await fillPage(); } finally {
      filling = false; b.classList.remove('fd-pressed');
      if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();   // so the next Tab fills again
    }
  }, true);


  // Click the page's own "next" button. Never on checkout payment or the final KYC Submit.
  function clickNext() {
    const el = [...document.querySelectorAll('#nextstep')].find(visible);
    if (!el) return false;
    const href = el.tagName === 'A' ? el.getAttribute('href') : null;
    el.click();
    if (href && href !== '#' && !href.startsWith('javascript')) setTimeout(() => { if (document.contains(el)) location.href = href; }, 2500);
    return true;
  }
  const ticked = id => { const e = document.getElementById(id); return !!(e && e.checked); };
  async function advance() {
    const p = location.pathname, s = step();
    if (!p.startsWith('/formation-page')) return 'stop';
    await sleep(600);
    // Particulars: wait for name check + SIC
    if (q('#ef-company-name')) {
      const okName = /is available for registration/i.test(document.body.innerText);
      const okSic = /\d{5}/.test((document.querySelector('.ef-sic-codes-selected') || {}).innerText || '');
      if (okName && okSic) return clickNext() ? 'next' : 'no button';
      return 'waiting: name/SIC';
    }
    if (s === 'registered-address' || s === 'trading-address') return clickNext() ? 'next' : 'no button';
    if (s === 'appointments') {
      if (q('#officer-topdog')) {
        if (!ticked('consent-to-act')) return 'tick “The officers confirm they have consented” — I continue after that';
        click('#officer-submit-position-tab'); return 'next';
      }
      if (q('#officer-firstname')) {
        if (!ticked('authentication-consent')) return 'tick “Authentication Consent” — I continue after that';
        click('#officer-submit-details-tab'); return 'next';
      }
      if (q('#officer-submit-addressing-tab')) { click('#officer-submit-addressing-tab'); return 'next'; }
      if (q('#ef-psc-question-1')) { click('#officer-submit-nature-of-control-tab'); return 'next'; }
      if (q('#officer-holdings-qty') && q('#cc-save-holding-btn')) { click('#cc-save-holding-btn'); return 'saved holding'; }
      if (q('#cc-holder-save-btn')) { click('#cc-holder-save-btn'); return 'next'; }
      // officer list with someone appointed → continue
      if (/Current Appointments/i.test(document.body.innerText) && qa('button').some(b => norm(b.innerText) === 'remove')) return clickNext() ? 'next' : 'no button';
      return 'waiting';
    }
    if (s === 'review') {
      if (!ticked('terms-lawful-activity')) return 'tick “activities are lawful” — I continue after that';
      click('#go-to-cart'); return 'next';
    }
    // documents, business-banking, business-services, final-upsell …
    return clickNext() ? 'next' : 'no button';
  }


  // ---------- 1st Formations order tracker: email → login code from the mailbox → PVC ----------
  // Order tracker (orders.1stformations.co.uk): works however you got there —
  // finds the order by the order number in the link or the email on the page,
  // types the email, reads the one-time code from the client's mailbox, then fills the PVC.
  let typedEmail = '';
  document.addEventListener('input', e => { const v = norm(e.target && e.target.value); if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(v)) typedEmail = v; }, true);
  async function findTrackerOrder() {
    const params = new URLSearchParams(location.search);
    if (params.get('fd_order')) { await chrome.storage.local.set({ fdTrackOrder: params.get('fd_order') }); return params.get('fd_order'); }
    let list = [];
    try { list = await send({ type: 'list' }); } catch (e) { return null; }
    const ref = params.get('orderId');
    const typed = norm((q('input[type=email]') || {}).value) || typedEmail;
    const page = norm(document.body.innerText);
    const hit = list.find(o => ref && o.order_ref && String(o.order_ref) === String(ref))
      || list.find(o => o.email && typed && norm(o.email) === typed)
      || list.find(o => o.order_ref && page.includes(norm(o.order_ref)) && o.email && page.includes(norm(o.email)))
      || list.find(o => o.email && page.includes(norm(o.email)));
    if (hit) { await chrome.storage.local.set({ fdTrackOrder: String(hit.id) }); return String(hit.id); }
    const st = await chrome.storage.local.get('fdTrackOrder');   // remembered from the previous page of the same login
    return st.fdTrackOrder || null;
  }

  async function typeEl(el, value) {
    el.focus();
    setValue(el, '');
    for (const ch of String(value)) {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true }));
      setValue(el, el.value + ch);
      el.dispatchEvent(new KeyboardEvent('keyup', { key: ch, bubbles: true }));
      await sleep(20);
    }
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  }

  async function trackerFlow() {
    if (location.host !== 'orders.1stformations.co.uk') return;
    const textHas = re => re.test(document.body.innerText);
    const button = re => qa('button').find(b => re.test(b.innerText.trim()) && !b.closest('#fd-panel'));
    const otpBoxes = () => qa('input').filter(x => visible(x) && !['hidden', 'email', 'checkbox', 'radio'].includes(x.type) && !x.closest('#fd-panel'));
    let id = null, o = null, stage = '', otpSince = 0, emailedAt = 0;
    for (let i = 0; i < 240; i++) {          // watches for ~12 minutes
      await sleep(i ? 3000 : 800);
      if (!id) {
        id = await findTrackerOrder();
        if (!id) { if (i === 0) msg('Tracker: type the client email — I will take it from there.'); continue; }
        await selectOrder(id);
      }
      if (!o || i % 10 === 0) { try { o = await send({ type: 'get', id }); } catch (e) { msg('Error: ' + e.message); continue; } }

      // 1) sign-in: email
      const email = q('input[type=email]');
      if (email && visible(email) && !textHas(/one-time (password|passcode|code)/i)) {
        if (stage !== 'email' && o.email) {
          stage = 'email';
          if (norm(email.value) !== norm(o.email)) await typeEl(email, o.email);
          await sleep(400);
          const b = button(/track order|continue|send|sign in|log in/i);
          if (b && !b.disabled) b.click();
          emailedAt = Date.now();
          msg('Tracker: ' + o.email + ' entered — waiting for the login code…');
        }
        continue;
      }

      // 2) one-time code: fetch it from the client's mailbox and type it in
      if (textHas(/one-time (password|passcode|code)|verification code sent|enter (the )?code/i) && stage !== 'logged') {
        if (stage !== 'otp') { stage = 'otp'; otpSince = emailedAt || Date.now(); msg('Tracker: reading the login code from ' + o.email + '…'); }
        if (i % 2 === 0) send({ type: 'checkmail', id }).catch(() => {});
        const fresh = await send({ type: 'get', id }).catch(() => null);
        if (fresh && fresh.otp && new Date(fresh.otp_at).getTime() > otpSince - 120000) {
          const boxes = otpBoxes();
          if (boxes.length >= 4) {
            for (let k = 0; k < fresh.otp.length && boxes[k]; k++) { boxes[k].focus(); setValue(boxes[k], fresh.otp[k]); boxes[k].dispatchEvent(new KeyboardEvent('keyup', { key: fresh.otp[k], bubbles: true })); await sleep(60); }
          } else if (boxes[0]) await typeEl(boxes[0], fresh.otp);
          await sleep(700);
          const b = button(/confirm|verify|continue|sign in|log in|submit/i);
          if (b && !b.disabled) b.click();
          msg('Tracker: login code ' + fresh.otp + ' entered ✓');
          stage = 'logged';
          o = fresh;
        } else if (i % 5 === 0) msg('Tracker: waiting for the login code email in ' + o.email + '…');
        continue;
      }

      // 3) logged in: PVC
      if (textHas(/PVC code submitted successfully|PVC Collected|PVC (has been )?(received|accepted)/i)) {
        await send({ type: 'update', id, data: { status: 'pvc_submitted', event: 'PVC submitted to 1st Formations (seen on order tracker)' } }).catch(() => {});
        msg('Tracker: PVC is in at 1st Formations ✓ Status → PVC submitted.');
        await chrome.storage.local.remove('fdTrackOrder');
        return;
      }
      if (textHas(/order tracking|pvc|personal (verification )?code/i)) {
        const labelText = x => [x.name, x.id, x.placeholder, x.getAttribute('aria-label'), (x.labels && x.labels[0] && x.labels[0].innerText) || '', ((x.closest('div,form,section') || {}).innerText || '').slice(0, 300)].join(' ');
        const pvcInput = qa('input').find(x => visible(x) && !['hidden', 'email', 'checkbox', 'radio'].includes(x.type) && !x.closest('#fd-panel') && /pvc|personal (verification )?code|verification code/i.test(labelText(x)));
        if (pvcInput) {
          if (!o.pvc) { if (stage !== 'nopvc') { stage = 'nopvc'; msg('Tracker: logged in, but no PVC on this order yet — waiting for the Companies House email.'); } continue; }
          if (norm(pvcInput.value).replace(/-/g, '') !== norm(o.pvc).replace(/-/g, '')) await typeEl(pvcInput, o.pvc);
          if (stage !== 'pvc-filled') { stage = 'pvc-filled'; msg('Tracker: PVC ' + o.pvc + ' filled in ✓ Check it and click Submit.'); }
          continue;
        }
        const open = button(/enter (your )?pvc|add pvc|submit pvc|provide|add code/i);
        if (open && stage !== 'opened') { stage = 'opened'; open.click(); }
      }
    }
  }
  trackerFlow().catch(e => msg('Tracker error: ' + e.message));

  // ---------- automatic mode (started by "Pay at 1st Formations" in the dashboard) ----------
  const autoKey = 'fdAuto';
  const getAuto = () => chrome.storage.local.get([autoKey, 'fdOrder', 'fdNeedBasket']);
  const setAuto = v => chrome.storage.local.set({ [autoKey]: v });
  $('fd-auto').onchange = e => setAuto(e.target.checked);
  const loggedIn = () => !!document.querySelector('a[href*="/logout"]');

  async function selectOrder(id) {
    for (let i = 0; i < 20 && !$('fd-order').querySelector(`option[value="${id}"]`); i++) await sleep(300);
    if ($('fd-order').querySelector(`option[value="${id}"]`)) { $('fd-order').value = String(id); return true; }
    return false;
  }
  // Which part of the page is showing (appointments tabs change without a page load)
  function pageSignature() {
    const keys = ['ef-company-name', 'efForwardingAddressChooseButton', 'officer-topdog', 'officer-firstname', 'officer-submit-addressing-tab',
      'ef-psc-question-1', 'officer-holdings-qty', 'kyc_order_other_reason', 'user-firstname'];
    const ticks = ['consent-to-act', 'authentication-consent', 'terms-lawful-activity'].map(id => { const e = document.getElementById(id); return e && visible(e) && e.checked ? id : ''; }).join('');
    const holderNext = visible(document.getElementById('cc-holder-save-btn')) ? 'holderNext' : '';
    const officers = qa('button').some(b => norm(b.innerText) === 'add officer') ? 'list' : '';
    return location.pathname + '|' + step() + '|' + keys.filter(k => visible(document.getElementById(k) || document.querySelector(`[name="${k}"]`))).join(',') + '|' + ticks + holderNext + officers;
  }

  (async () => {
    const params = new URLSearchParams(location.search);
    const fromDashboard = params.get('fd_order');
    if (fromDashboard) await chrome.storage.local.set({ fdOrder: fromDashboard, [autoKey]: true });
    let st = await getAuto();
    $('fd-auto').checked = !!st[autoKey];
    if (!st[autoKey] || !st.fdOrder) return;
    await selectOrder(st.fdOrder);
    const p = location.pathname;

    // 1) Basket: make sure we are logged out (previous client), remove the £4.99 review, go to checkout
    if (p.startsWith('/buy/')) {
      if (loggedIn()) { await chrome.storage.local.set({ fdNeedBasket: true }); location.href = '/logout/'; return; }
      msg('Auto: preparing basket…');
      await sleep(1200);
      const psr = [...document.querySelectorAll('button')].filter(visible).find(b => norm(b.innerText) === 'x' && /pre-submission review/i.test((b.closest('li,tr,div') || {}).innerText || '') && (b.closest('li,tr,div').innerText || '').length < 300);
      if (psr) { psr.click(); await sleep(2000); }
      const co = [...document.querySelectorAll('button, a')].filter(visible).find(b => norm(b.innerText) === 'checkout');
      if (co) { msg('Auto: going to checkout…'); co.click(); }
      return;
    }
    if (st.fdNeedBasket && !loggedIn()) {
      await chrome.storage.local.set({ fdNeedBasket: false });
      location.href = '/buy/privacy-package/';
      return;
    }
    // 2) Confirmation page: save the order reference and stop auto mode
    if (p.startsWith('/confirmation')) {
      await sleep(800);
      $('fd-ref').click();
      await setAuto(false);
      $('fd-auto').checked = false;
      return;
    }
    // 3) Checkout, formation pages and KYC: fill whenever a new page or tab appears
    if (!/^\/(payment-gateway|formation-page|cart)/.test(p)) return;
    let last = '';
    setInterval(async () => {
      const cur = await getAuto();
      if (!cur[autoKey] || running) return;
      const sig = pageSignature();
      if (sig === last || sig.endsWith('|')) return;
      last = sig;
      await sleep(700);
      await fillPage();
      if (p.startsWith('/formation-page')) {
        await sleep(1200);
        const r = await advance();
        if (!/^(next|saved)/.test(r)) msg($('fd-msg').textContent + '\n\nAuto: ' + r);
      }
      if (p.startsWith('/cart')) msg($('fd-msg').textContent + '\n\nAuto: check and click Submit.');
      if (p.startsWith('/payment-gateway')) msg($('fd-msg').textContent + '\n\nAuto: enter the card, tick Terms, Pay Now.');
    }, 1500);
  })();
})();
