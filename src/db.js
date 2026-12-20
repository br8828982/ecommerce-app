'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  try {
    const [kind, salt, hash] = String(stored).split(':');
    if (kind !== 'scrypt' || !salt || !hash) return false;
    const candidate = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(hash, 'hex');
    return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
  } catch { return false; }
}
function nowIso() { return new Date().toISOString(); }

function openDb(dbPath) {
  const resolved = path.resolve(dbPath || process.env.DB_PATH || path.join(__dirname, '..', 'data', 'store.db'));
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const db = new DatabaseSync(resolved);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      phone TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('customer','admin','courier')),
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK(id=1),
      store_name TEXT NOT NULL DEFAULT 'My Store',
      tagline TEXT NOT NULL DEFAULT '',
      announcement TEXT NOT NULL DEFAULT '',
      currency_symbol TEXT NOT NULL DEFAULT '₹',
      delivery_fee_paise INTEGER NOT NULL DEFAULT 4900,
      free_delivery_above_paise INTEGER NOT NULL DEFAULT 49900,
      upi_id TEXT NOT NULL DEFAULT '',
      support_phone TEXT NOT NULL DEFAULT '',
      store_address TEXT NOT NULL DEFAULT ''
    );
    INSERT OR IGNORE INTO settings(id) VALUES(1);
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'General',
      price_paise INTEGER NOT NULL CHECK(price_paise>=0),
      compare_at_paise INTEGER,
      stock INTEGER NOT NULL DEFAULT 0 CHECK(stock>=0),
      sku TEXT NOT NULL DEFAULT '',
      unit_label TEXT NOT NULL DEFAULT '',
      image_url TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      featured INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS coupons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      kind TEXT NOT NULL CHECK(kind IN ('percent','flat')),
      value INTEGER NOT NULL CHECK(value>0),
      min_subtotal_paise INTEGER NOT NULL DEFAULT 0,
      max_discount_paise INTEGER,
      usage_limit INTEGER,
      used_count INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS couriers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      area TEXT NOT NULL DEFAULT '',
      vehicle TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      user_id INTEGER UNIQUE REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      customer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      customer_name TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      customer_email TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL,
      city TEXT NOT NULL DEFAULT '',
      pincode TEXT NOT NULL DEFAULT '',
      payment_method TEXT NOT NULL CHECK(payment_method IN ('cod','upi','bank','razorpay')),
      payment_status TEXT NOT NULL DEFAULT 'pending' CHECK(payment_status IN ('pending','paid','refunded','failed')),
      status TEXT NOT NULL DEFAULT 'placed' CHECK(status IN ('placed','confirmed','packed','picked_up','shipped','out_for_delivery','delivered','failed','cancelled','returned')),
      subtotal_paise INTEGER NOT NULL,
      discount_paise INTEGER NOT NULL DEFAULT 0,
      delivery_fee_paise INTEGER NOT NULL DEFAULT 0,
      total_paise INTEGER NOT NULL,
      coupon_code TEXT NOT NULL DEFAULT '',
      courier_id INTEGER REFERENCES couriers(id) ON DELETE SET NULL,
      awb TEXT NOT NULL DEFAULT '',
      razorpay_order_id TEXT NOT NULL DEFAULT '',
      razorpay_payment_id TEXT NOT NULL DEFAULT '',
      restocked INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      product_name TEXT NOT NULL,
      unit_price_paise INTEGER NOT NULL,
      qty INTEGER NOT NULL CHECK(qty>0)
    );
    CREATE TABLE IF NOT EXISTS tracking_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
      body TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_user_id);
    CREATE INDEX IF NOT EXISTS idx_orders_courier ON orders(courier_id);
    CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
    CREATE INDEX IF NOT EXISTS idx_tracking_order ON tracking_events(order_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  `);
  return { db, dbPath: resolved };
}

function ensureAdmin(db) {
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || '';
  if (!email && !password) return null;
  if (!email || password.length < 10) {
    throw new Error('ADMIN_EMAIL and ADMIN_PASSWORD (minimum 10 characters) must both be set to create the first admin.');
  }
  const existing = db.prepare('SELECT id, role FROM users WHERE email=?').get(email);
  if (existing) {
    if (existing.role !== 'admin') throw new Error(`ADMIN_EMAIL ${email} already exists with role ${existing.role}; refusing to promote it automatically.`);
    return existing.id;
  }
  const info = db.prepare('INSERT INTO users(name,email,phone,password_hash,role,created_at) VALUES(?,?,?,?,?,?)')
    .run(process.env.ADMIN_NAME || 'Store Admin', email, '', hashPassword(password), 'admin', nowIso());
  console.log(`Created admin account for ${email} from environment variables.`);
  return Number(info.lastInsertRowid);
}

const DEMO_PRODUCTS = [
  ['Basmati Rice',39900,49900,50,'Grocery','5 kg','DEMO-001',1,'Demo product. Premium long-grain basmati rice.'],
  ['Wireless Earbuds',149900,299900,25,'Electronics','1 pc','DEMO-002',1,'Demo product. Bluetooth earbuds with charging case.'],
  ['Cotton T-Shirt',49900,99900,100,'Fashion','1 pc','DEMO-003',0,'Demo product. Breathable cotton t-shirt.'],
  ['Stainless Steel Bottle',34900,59900,60,'Home & Kitchen','1 L','DEMO-004',0,'Demo product. Insulated stainless steel bottle.'],
  ['Organic Honey',29900,39900,40,'Grocery','500 g','DEMO-005',0,'Demo product. Raw organic honey.'],
  ['Bluetooth Speaker',199900,349900,15,'Electronics','1 pc','DEMO-006',1,'Demo product. Portable Bluetooth speaker.'],
  ['Running Shoes',179900,299900,30,'Fashion','1 pair','DEMO-007',0,'Demo product. Lightweight running shoes.'],
  ['LED Desk Lamp',89900,149900,20,'Home & Kitchen','1 pc','DEMO-008',0,'Demo product. Rechargeable LED desk lamp.']
];

function seedDemoIfRequested(db) {
  if (String(process.env.SEED_DEMO || '').toLowerCase() !== 'true') return false;
  const count = db.prepare('SELECT COUNT(*) AS c FROM products').get().c;
  if (count > 0) { console.log('SEED_DEMO=true but products already exist; skipping demo seed.'); return false; }
  const ts = nowIso();
  db.exec('BEGIN');
  try {
    db.prepare(`UPDATE settings SET store_name='Demo Store', tagline='Demo catalogue — replace with your real products',
      announcement='Demo data for testing. Use coupon DEMO10 for 10% off orders above ₹499.',
      delivery_fee_paise=4900, free_delivery_above_paise=49900, upi_id='demo-store@upi', store_address='Demo address' WHERE id=1`).run();
    const insert = db.prepare(`INSERT INTO products(name,price_paise,compare_at_paise,stock,category,unit_label,sku,featured,description,active,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,1,?,?)`);
    for (const p of DEMO_PRODUCTS) insert.run(...p, ts, ts);
    db.prepare(`INSERT OR IGNORE INTO coupons(code,kind,value,min_subtotal_paise,max_discount_paise,active,created_at)
      VALUES('DEMO10','percent',10,49900,20000,1,?)`).run(ts);
    db.prepare(`INSERT INTO couriers(name,area,vehicle,notes,active,created_at)
      VALUES('Demo Courier','Demo City','Bike','Demo courier for testing delivery assignment and tracking.',1,?)`).run(ts);
    db.exec('COMMIT');
    console.log('Seeded clearly-labelled demo store (8 products, DEMO10, Demo Courier).');
    return true;
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

module.exports = { openDb, hashPassword, verifyPassword, ensureAdmin, seedDemoIfRequested, nowIso };
