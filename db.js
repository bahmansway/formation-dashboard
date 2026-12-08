const { Pool, types } = require('pg');

// Keep DATE columns as plain 'YYYY-MM-DD' strings (no timezone shifting).
types.setTypeParser(1082, v => v);
// NUMERIC as JS numbers.
types.setTypeParser(1700, v => v === null ? null : Number(v));

const url = process.env.DATABASE_URL;
const pool = new Pool({
  connectionString: url,
  ssl: url && /railway|rlwy|proxy/.test(url) && !/railway\.internal/.test(url) ? { rejectUnauthorized: false } : false,
});

const DEFAULT_SETTINGS = {
  default_cost: '121.59',
  default_price: '',
  default_sic: '47910',
  default_sic_label: 'Retail sale via mail order houses or via Internet',
  mailbox_password_pattern: '{First}2026.',
  client_mail_domains: '',
  partners: '',
  kyc_countries: 'United Kingdom, Poland, Germany',
  kyc_trading_start: 'Immediately',
};

// Partner names: one spelling regardless of capitals ("razim", "RAZIM", "RAzim" → "Razim")
const partnerName = v => String(v || '').trim().replace(/\s+/g, ' ').split(' ').map(w => w ? w[0].toLocaleUpperCase('en') + w.slice(1).toLocaleLowerCase('en') : w).join(' ') || null;

async function init() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      source TEXT NOT NULL DEFAULT 'admin',
      status TEXT NOT NULL DEFAULT 'new',
      company_name TEXT,
      sic_code TEXT,
      title TEXT,
      first_name TEXT,
      last_name TEXT,
      dob DATE,
      email TEXT,
      phone TEXT,
      nationality TEXT,
      address_line1 TEXT,
      address_line2 TEXT,
      city TEXT,
      postcode TEXT,
      country TEXT,
      kyc_relationship TEXT,
      kyc_purpose TEXT,
      kyc_funding TEXT,
      kyc_countries TEXT,
      kyc_address_reason TEXT,
      kyc_trading_start TEXT,
      order_ref TEXT,
      company_number TEXT,
      incorporated_on DATE,
      price NUMERIC(10,2),
      cost NUMERIC(10,2),
      paid_on DATE,
      notes TEXT
    );
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS mailbox_password TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS pvc TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS residence_card TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS last_otp TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS partner TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS last_otp_at TIMESTAMPTZ;
    ALTER TABLE IF EXISTS mail_seen ADD COLUMN IF NOT EXISTS snippet TEXT;
    CREATE TABLE IF NOT EXISTS mail_seen (
      id SERIAL PRIMARY KEY,
      message_id TEXT NOT NULL,
      order_id INT REFERENCES orders(id) ON DELETE CASCADE,
      subject TEXT, links TEXT, code TEXT, snippet TEXT,
      received_at TIMESTAMPTZ, seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (message_id, order_id)
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS order_events (
      id SERIAL PRIMARY KEY,
      order_id INT REFERENCES orders(id) ON DELETE CASCADE,
      at TIMESTAMPTZ NOT NULL DEFAULT now(),
      text TEXT
    );
  `);
  // v2: countries changed to UK, Poland, Germany; text answers now generated per order.
  const ver = await pool.query("SELECT value FROM settings WHERE key='defaults_version'");
  if (!ver.rows[0] || Number(ver.rows[0].value) < 2) {
    await pool.query("DELETE FROM settings WHERE key IN ('kyc_relationship','kyc_purpose','kyc_funding','kyc_address_reason','kyc_countries','kyc_trading_start')");
    await pool.query("INSERT INTO settings(key,value) VALUES('defaults_version','2') ON CONFLICT (key) DO UPDATE SET value='2'");
  }
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    await pool.query('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT (key) DO NOTHING', [k, v]);
  }
  // merge partner names that differ only in capitals
  const { rows } = await pool.query("SELECT DISTINCT partner FROM orders WHERE partner IS NOT NULL");
  for (const { partner } of rows) {
    const n = partnerName(partner);
    if (n !== partner) await pool.query('UPDATE orders SET partner=$2 WHERE partner=$1', [partner, n]);
  }
}

async function getSettings() {
  const { rows } = await pool.query('SELECT key, value FROM settings');
  const s = { ...DEFAULT_SETTINGS };
  rows.forEach(r => { s[r.key] = r.value; });
  return s;
}

module.exports = { pool, init, getSettings, DEFAULT_SETTINGS, partnerName };
