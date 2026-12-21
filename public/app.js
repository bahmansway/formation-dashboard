// Formation Desk — fast navigation without full page reloads.
// Links and search forms swap the page in place; ✅ Complete / ↩ Restore work without leaving the list.
(function () {
  if (!window.fetch || !history.pushState) return;
  var bar = document.createElement('div'); bar.id = 'fd-bar'; document.documentElement.appendChild(bar);
  var veil = document.createElement('div'); veil.id = 'fd-veil'; veil.innerHTML = '<div class="fd-spin"></div>'; document.documentElement.appendChild(veil);
  var veilTimer;
  function loading(on) {
    clearTimeout(veilTimer);
    if (on) { bar.className = 'go'; veilTimer = setTimeout(function () { veil.className = 'on'; }, 350); }
    else { bar.className = 'done'; veil.className = ''; setTimeout(function () { bar.className = ''; }, 300); }
  }

  var cache = {};
  function get(url) {
    var c = cache[url];
    if (c && Date.now() - c.t < 15000) return c.p;
    var p = fetch(url, { credentials: 'same-origin', headers: { 'X-Fd': '1' } }).then(function (r) {
      if (r.redirected && /\/login/.test(r.url)) { location.href = r.url; throw new Error('login'); }
      if (!r.ok && r.status !== 400) throw new Error('HTTP ' + r.status);
      return r.text();
    });
    cache[url] = { t: Date.now(), p: p };
    p.catch(function () { delete cache[url]; });
    return p;
  }

  function runScripts(root) {
    root.querySelectorAll('script').forEach(function (old) {
      var s = document.createElement('script'); s.textContent = old.textContent; old.replaceWith(s);
    });
  }

  function swap(html, url, push, keepScroll) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var apply = function () {
      document.title = doc.title;
      document.body.innerHTML = doc.body.innerHTML;
      runScripts(document.body);
      if (push) history.pushState({}, '', url);
      if (!keepScroll) window.scrollTo(0, 0);
    };
    if (document.startViewTransition) document.startViewTransition(apply); else apply();
  }

  function go(url, push) {
    var same = new URL(url, location.href).pathname === location.pathname;
    loading(true);
    return get(url).then(function (html) { delete cache[url]; swap(html, url, push, same); loading(false); })
      .catch(function (e) { loading(false); if (e.message !== 'login') location.href = url; });
  }

  function ours(a) {
    if (!a || a.target === '_blank' || a.hasAttribute('download') || a.origin !== location.origin) return false;
    var p = a.pathname;
    return !/^\/(logout|extension\.zip|login|hooks|api)/.test(p) && !/\.(zip|txt|css|js)$/.test(p) && !a.getAttribute('href').startsWith('#');
  }

  document.addEventListener('mouseover', function (e) {
    var a = e.target.closest && e.target.closest('a');
    if (ours(a)) get(a.href);
  });

  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target.closest('a');
    if (ours(a)) { e.preventDefault(); go(a.href, true); return; }
    // whole-row links in the orders list
    var tr = e.target.closest('tr[data-href]');
    if (tr && !e.target.closest('a,button,form,input,select')) { e.preventDefault(); go(tr.getAttribute('data-href'), true); }
  });

  window.addEventListener('popstate', function () { go(location.href, false); });

  function toast(text, undo) {
    var t = document.getElementById('fd-toast');
    if (!t) { t = document.createElement('div'); t.id = 'fd-toast'; document.body.appendChild(t); }
    t.innerHTML = '<span></span>'; t.firstChild.textContent = text;
    if (undo) { var b = document.createElement('button'); b.textContent = 'Undo'; b.onclick = undo; t.appendChild(b); }
    t.className = 'on'; clearTimeout(t._h); t._h = setTimeout(function () { t.className = ''; }, 4000);
  }

  function bump(sel, d) {
    var b = document.querySelector(sel);
    if (b) b.textContent = Math.max(0, (parseInt(b.textContent, 10) || 0) + d);
  }

  function archive(form, on) {
    var tr = form.closest('tr'); var st = tr && tr.getAttribute('data-status');
    var fd = new URLSearchParams(); if (on) fd.set('archived', '1');
    tr.classList.add('leaving');
    fetch(form.action, { method: 'POST', credentials: 'same-origin', headers: { 'X-Fd': '1', 'Content-Type': 'application/x-www-form-urlencoded' }, body: fd })
      .then(function (r) { if (!r.ok) throw new Error(); return r.json(); })
      .then(function () {
        cache = {};
        bump('.tab[data-k="' + st + '"] b', on ? -1 : 1); bump('.tab[data-k="archived"] b', on ? 1 : -1);
        setTimeout(function () {
          var body = tr.parentNode; tr.remove();
          if (!body.querySelector('tr')) body.innerHTML = '<tr><td colspan="4" class="empty">Nothing here 🎉</td></tr>';
        }, 260);
        var name = tr.querySelector('b') ? tr.querySelector('b').textContent : 'Order';
        toast(on ? name + ' completed' : name + ' restored', function () {
          fetch(form.action, { method: 'POST', credentials: 'same-origin', headers: { 'X-Fd': '1', 'Content-Type': 'application/x-www-form-urlencoded' }, body: on ? '' : 'archived=1' })
            .then(function () { cache = {}; go(location.href, false); });
        });
      })
      .catch(function () { tr.classList.remove('leaving'); toast('Could not save — try again'); });
  }

  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (f.classList.contains('js-archive')) { e.preventDefault(); archive(f, f.getAttribute('data-on') === '1'); return; }
    if ((f.method || 'get').toLowerCase() === 'get' && (!f.action || new URL(f.action, location.href).origin === location.origin)) {
      e.preventDefault();
      var u = new URL(f.action || location.href, location.href);
      u.search = new URLSearchParams(new FormData(f)).toString();
      go(u.href, true);
      return;
    }
    // normal POST forms: show the loader while the browser submits
    loading(true);
  });
  window.addEventListener('pageshow', function () { loading(false); });

  // 📷 From passport: pick one or more photos → each becomes a new order
  function shrink(file) {
    return new Promise(function (ok, bad) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        var k = Math.min(1, 2400 / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
        ok(c.toDataURL('image/jpeg', 0.92));
      };
      img.onerror = function () { bad(new Error('not an image')); }; img.src = url;
    });
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-passport]');
    if (!b) return;
    var inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*'; inp.multiple = true;
    inp.onchange = async function () {
      var files = [].slice.call(inp.files || []); if (!files.length) return;
      var made = [], msgs = [];
      loading(true); veil.className = 'on';
      for (var i = 0; i < files.length; i++) {
        toast('Reading passport ' + (i + 1) + ' of ' + files.length + '…');
        try {
          var r = await fetch('/orders/from-passport', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: await shrink(files[i]) }) }).then(function (x) { return x.json(); });
          if (r.error) msgs.push(files[i].name + ': ' + r.error);
          else { made.push(r.id); if (r.duplicate) msgs.push(r.name + ' already has order #' + r.id); }
        } catch (err) { msgs.push(files[i].name + ': ' + err.message); }
      }
      loading(false); cache = {};
      var after = function () { setTimeout(function () { if (msgs.length) alertBox(msgs); else if (made.length > 1) toast(made.length + ' orders created'); }, 400); };
      if (made.length === 1) go('/orders/' + made[0], true).then(after);
      else if (made.length) go('/', true).then(after);
      else after();
    };
    inp.click();
  });
  function alertBox(lines) {
    var d = document.createElement('div'); d.id = 'fd-alert';
    d.innerHTML = '<div><b>Passport reading</b><ul></ul><button type="button">OK</button></div>';
    lines.forEach(function (l) { var li = document.createElement('li'); li.textContent = l; d.querySelector('ul').appendChild(li); });
    d.querySelector('button').onclick = function () { d.remove(); }; document.body.appendChild(d);
  }
})();
