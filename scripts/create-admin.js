'use strict';
// Usage: npm run create-admin -- admin@example.com 'a-strong-password' 'Your Name'
// Or set ADMIN_EMAIL / ADMIN_PASSWORD in .env and just start the server once.
const { openDb, hashPassword, nowIso } = require('../src/db');
const email = (process.argv[2] || process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const password = process.argv[3] || process.env.ADMIN_PASSWORD || '';
const name = process.argv[4] || process.env.ADMIN_NAME || 'Store Admin';
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 10) {
  console.error('Usage: npm run create-admin -- admin@example.com "password-min-10-chars" "Your Name"');
  process.exit(1);
}
const { db, dbPath } = openDb(process.env.DB_PATH);
const existing = db.prepare('SELECT id, role FROM users WHERE email=?').get(email);
if (existing) {
  if (existing.role !== 'admin') { console.error(`That email already exists with role ${existing.role}.`); process.exit(1); }
  db.prepare('UPDATE users SET password_hash=?, name=? WHERE id=?').run(hashPassword(password), name, existing.id);
  console.log(`Admin password updated for ${email} in ${dbPath}`);
} else {
  db.prepare('INSERT INTO users(name,email,phone,password_hash,role,created_at) VALUES(?,?,?,?,?,?)')
    .run(name, email, '', hashPassword(password), 'admin', nowIso());
  console.log(`Admin created: ${email} in ${dbPath}`);
}
