// One-off recovery of hard-deleted rows (orders + their mail_seen / order_events) from Postgres pages.
// Deleted rows stay in the table files until VACUUM cleans them; pageinspect lets us read them back.
const { pool } = require('./db');

function decode(bytes, type) {
  if (bytes == null) return null;
  const b = Buffer.from(bytes);
  switch (type) {
    case 'int4': return b.readInt32LE(0);
    case 'int8': return Number(b.readBigInt64LE(0));
    case 'bool': return b[0] === 1;
    case 'date': { const d = new Date(Date.UTC(2000, 0, 1) + b.readInt32LE(0) * 86400000); return d.toISOString().slice(0, 10); }
    case 'timestamptz': case 'timestamp': return new Date(Date.UTC(2000, 0, 1) + Number(b.readBigInt64LE(0)) / 1000).toISOString();
    case 'text': case 'varchar': case 'bpchar': {
      if ((b[0] & 1) === 1) return b.slice(1, b[0] >> 1).toString('utf8');      // 1-byte header
      if ((b[0] & 3) === 0) return b.slice(4, (b.readUInt32LE(0) >> 2)).toString('utf8'); // 4-byte header
      return null;                                                               // compressed/toasted: skip
    }
    case 'numeric': {
      let o = 0, len;
      if ((b[0] & 1) === 1) { len = b[0] >> 1; o = 1; } else { len = b.readUInt32LE(0) >> 2; o = 4; }
      const h = b.readUInt16LE(o);
      if ((h & 0x8000) === 0x8000 && (h & 0x4000) === 0) {          // short numeric
        const neg = (h & 0x2000) !== 0, wexp = ((h & 0x0040) ? -(~h & 0x3f) - 1 : (h & 0x3f));
        let v = 0, w = wexp;
        for (let i = o + 2; i + 1 < len; i += 2, w--) v += b.readUInt16LE(i) * Math.pow(10000, w);
        return neg ? -v : v;
      }
      return null;
    }
    default: return undefined;
  }
}

async function deadRows(table, keep) {
  const attrs = (await pool.query(`SELECT a.attnum, a.attname, t.typname, a.attisdropped FROM pg_attribute a JOIN pg_type t ON t.oid=a.atttypid
    WHERE a.attrelid=$1::regclass AND a.attnum>0 ORDER BY a.attnum`, [table])).rows;
  const pages = (await pool.query(`SELECT pg_relation_size($1::regclass) / current_setting('block_size')::int AS n`, [table])).rows[0].n;
  const out = [];
  for (let p = 0; p < pages; p++) {
    const items = (await pool.query(`SELECT lp, t_xmax, t_data, t_infomask, t_infomask2, t_bits,
        tuple_data_split($1::regclass, t_data, t_infomask, t_infomask2, t_bits) AS cols
      FROM heap_page_items(get_raw_page($1, $2)) WHERE t_data IS NOT NULL AND t_xmax <> '0'`, [table, p])).rows;
    for (const it of items) {
      const row = {};
      attrs.forEach((a, i) => { if (!a.attisdropped) row[a.attname] = decode(it.cols[i], a.typname); });
      if (keep(row)) out.push(row);
    }
  }
  return out;
}

async function recoverOrder(id) {
  await pool.query('CREATE EXTENSION IF NOT EXISTS pageinspect');
  if ((await pool.query('SELECT 1 FROM orders WHERE id=$1', [id])).rows.length) return { already: true };
  const versions = await deadRows('orders', r => r.id === id);
  if (!versions.length) return { found: 0 };
  // newest version = latest updated_at
  versions.sort((a, b) => String(a.updated_at || a.created_at).localeCompare(String(b.updated_at || b.created_at)));
  const o = versions[versions.length - 1];
  const cols = Object.keys(o).filter(k => o[k] !== undefined);
  await pool.query(`INSERT INTO orders(${cols.join(',')}) VALUES(${cols.map((_, i) => '$' + (i + 1)).join(',')})`, cols.map(k => o[k]));
  const mails = await deadRows('mail_seen', r => r.order_id === id);
  for (const m of mails) {
    const c = Object.keys(m).filter(k => m[k] !== undefined && k !== 'id');
    await pool.query(`INSERT INTO mail_seen(${c.join(',')}) VALUES(${c.map((_, i) => '$' + (i + 1)).join(',')}) ON CONFLICT DO NOTHING`, c.map(k => m[k]));
  }
  const evs = await deadRows('order_events', r => r.order_id === id);
  for (const e of evs) await pool.query('INSERT INTO order_events(order_id, at, text) VALUES($1,$2,$3)', [id, e.at, e.text]);
  await pool.query('INSERT INTO order_events(order_id, text) VALUES($1,$2)', [id, 'Restored after accidental delete']);
  return { found: versions.length, restored: o.company_name, mails: mails.length, events: evs.length, missing: cols.length };
}

module.exports = { recoverOrder };
