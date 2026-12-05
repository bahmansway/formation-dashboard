// Talks to the Formation Desk dashboard (content scripts can't call it directly because of CORS).
try { importScripts('config.js'); } catch (e) { self.FD_CONFIG = null; }

async function api(path, opts = {}) {
  const cfg = self.FD_CONFIG;
  if (!cfg) throw new Error('config.js missing — download the extension again from Settings');
  const res = await fetch(cfg.baseUrl + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', 'x-api-key': cfg.apiKey, ...(opts.headers || {}) },
  });
  if (!res.ok) throw new Error('Dashboard error ' + res.status);
  return res.json();
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    if (msg.type === 'list') return api('/api/orders');
    if (msg.type === 'get') return api('/api/orders/' + msg.id);
    if (msg.type === 'update') return api('/api/orders/' + msg.id, { method: 'POST', body: JSON.stringify(msg.data) });
    if (msg.type === 'checkmail') return api('/api/orders/' + msg.id + '/check-mail', { method: 'POST', body: '{}' });
    if (msg.type === 'config') return { baseUrl: self.FD_CONFIG && self.FD_CONFIG.baseUrl };
    throw new Error('unknown message');
  })().then(data => reply({ ok: true, data }), err => reply({ ok: false, error: err.message }));
  return true;
});
