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
  kyc_relationship: 'I am the director and sole shareholder',
  kyc_purpose: 'E-commerce company selling products online through Amazon and other marketplaces',
  kyc_funding: 'Source of funding comes from my personal savings, about 2000 GBP, from Poland',
  kyc_countries: 'United Kingdom, Poland, Latvia',
  kyc_address_reason: 'I do not have a UK address',
  kyc_trading_start: 'Immediately',
};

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
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS order_events (
      id SERIAL PRIMARY KEY,
      order_id INT REFERENCES orders(id) ON DELETE CASCADE,
      at TIMESTAMPTZ NOT NULL DEFAULT now(),
      text TEXT
    );
  `);
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    await pool.query('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT (key) DO NOTHING', [k, v]);
  }
}

async function getSettings() {
  const { rows } = await pool.query('SELECT key, value FROM settings');
  const s = { ...DEFAULT_SETTINGS };
  rows.forEach(r => { s[r.key] = r.value; });
  return s;
}

module.exports = { pool, init, getSettings, DEFAULT_SETTINGS };
