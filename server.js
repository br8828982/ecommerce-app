'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { openDb, hashPassword, verifyPassword, ensureAdmin, seedDemoIfRequested, nowIso } = require('./src/db');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const { db, dbPath } = openDb(process.env.DB_PATH);
ensureAdmin(db);
seedDemoIfRequested(db);

const ORDER_STATUSES = ['placed','confirmed','packed','picked_up','shipped','out_for_delivery','delivered','failed','cancelled','returned'];
const STATUS_LABELS = { placed:'Order placed', confirmed:'Order confirmed', packed:'Packed', picked_up:'Picked up by courier', shipped:'Shipped', out_for_delivery:'Out for delivery', delivered:'Delivered', failed:'Delivery failed', cancelled:'Cancelled', returned:'Returned' };
const loginAttempts = new Map();

class HttpError extends Error { constructor(status, message, code) { super(message); this.status = status; this.code = code || 'error'; } }
function fail(status, message, code) { throw new HttpError(status, message, code); }
function isEmail(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || '')); }
function cleanStr(v, max = 500) { return String(v ?? '').trim().slice(0, max); }
function intField(v, name, min = 0, max = 100000000) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) fail(400, `${name} must be a whole number between ${min} and ${max}.`);
  return n;
}
function boolField(v, fallback = false) { return v === undefined ? fallback : Boolean(v); }

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', ...extraHeaders });
  res.end(body);
}
function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self' https://checkout.razorpay.com; frame-src https://api.razorpay.com https://checkout.razorpay.com; connect-src 'self' https://api.razorpay.com; base-uri 'self'; form-action 'self'");
  if (process.env.NODE_ENV === 'production') res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}
function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new HttpError(413, 'Request body too large.')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req, limit) {
  const raw = await readBody(req, limit);
  if (!raw.length) return {};
  try { return JSON.parse(raw.toString('utf8')); } catch { fail(400, 'Invalid JSON body.'); }
}
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function sessionCookie(req, token, maxAgeSeconds) {
  const secure = process.env.COOKIE_SECURE === 'true' || req.headers['x-forwarded-proto'] === 'https';
  return `session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}
function createSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const expires = new Date(Date.now() + 30 * 24 * 3600 * 1000);
  db.prepare('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)').run(hash, userId, expires.toISOString(), nowIso());
  res.setHeader('Set-Cookie', sessionCookie(req, token, 30 * 24 * 3600));
}
function currentUser(req) {
  const token = parseCookies(req).session;
  if (!token) return null;
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const row = db.prepare(`SELECT u.id,u.name,u.email,u.phone,u.role,s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?`).get(hash);
  if (!row) return null;
  if (new Date(row.expires_at) <= new Date()) { db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash); return null; }
  const { expires_at, ...user } = row;
  return user;
}
function requireUser(req) { const u = currentUser(req); if (!u) fail(401, 'Please log in first.', 'unauthenticated'); return u; }
function requireRole(req, role) {
  const u = requireUser(req);
  if (u.role !== role) fail(403, `This area is for ${role} accounts only.`, 'forbidden');
  return u;
}
function rateLimitAuth(req, email) {
  const key = `${req.socket.remoteAddress || 'unknown'}:${String(email || '').toLowerCase()}`;
  const now = Date.now();
  const rec = loginAttempts.get(key) || { count: 0, resetAt: now + 15 * 60 * 1000 };
  if (now > rec.resetAt) { rec.count = 0; rec.resetAt = now + 15 * 60 * 1000; }
  rec.count += 1;
  loginAttempts.set(key, rec);
  if (rec.count > 20) fail(429, 'Too many attempts. Try again in 15 minutes.', 'rate_limited');
}
function publicUser(u) { return u ? { id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role } : null; }
function settingsRow() { return db.prepare('SELECT * FROM settings WHERE id=1').get(); }
function publicSettings(s) {
  return { storeName: s.store_name, tagline: s.tagline, announcement: s.announcement, currencySymbol: s.currency_symbol,
    deliveryFeePaise: s.delivery_fee_paise, freeDeliveryAbovePaise: s.free_delivery_above_paise,
    upiId: s.upi_id, supportPhone: s.support_phone, storeAddress: s.store_address };
}
function publicProduct(p) {
  const rating = db.prepare('SELECT AVG(rating) AS avg, COUNT(*) AS c FROM reviews WHERE product_id=?').get(p.id);
  let imageUrl = p.image_url || '';
  if (imageUrl.startsWith('data:')) imageUrl = `/api/products/${p.id}/image`;
  return { id: p.id, name: p.name, description: p.description, category: p.category, pricePaise: p.price_paise,
    compareAtPaise: p.compare_at_paise, stock: p.stock, sku: p.sku, unitLabel: p.unit_label, imageUrl,
    active: Boolean(p.active), featured: Boolean(p.featured),
    rating: rating.c ? Math.round(rating.avg * 10) / 10 : null, reviewCount: rating.c };
}
function couponDiscount(coupon, subtotal) {
  if (!coupon || !coupon.active) fail(400, 'Coupon is not active.');
  if (coupon.expires_at && coupon.expires_at < new Date().toISOString().slice(0, 10)) fail(400, 'Coupon has expired.');
  if (coupon.usage_limit && coupon.used_count >= coupon.usage_limit) fail(400, 'Coupon usage limit reached.');
  if (subtotal < coupon.min_subtotal_paise) fail(400, `Coupon needs a minimum subtotal of ₹${(coupon.min_subtotal_paise / 100).toFixed(2)}.`);
  let discount = coupon.kind === 'percent' ? Math.floor(subtotal * coupon.value / 100) : coupon.value;
  if (coupon.max_discount_paise) discount = Math.min(discount, coupon.max_discount_paise);
  return Math.min(discount, subtotal);
}
function orderView(order, includeCustomer = false) {
  const items = db.prepare('SELECT product_id AS productId, product_name AS name, unit_price_paise AS unitPricePaise, qty FROM order_items WHERE order_id=?').all(order.id);
  const events = db.prepare('SELECT status, message, created_at AS createdAt FROM tracking_events WHERE order_id=? ORDER BY id').all(order.id);
  const courier = order.courier_id ? db.prepare('SELECT id,name,phone,area,vehicle FROM couriers WHERE id=?').get(order.courier_id) : null;
  const view = { id: order.id, code: order.code, status: order.status, statusLabel: STATUS_LABELS[order.status],
    paymentMethod: order.payment_method, paymentStatus: order.payment_status,
    subtotalPaise: order.subtotal_paise, discountPaise: order.discount_paise, deliveryFeePaise: order.delivery_fee_paise,
    totalPaise: order.total_paise, couponCode: order.coupon_code, awb: order.awb, courier,
    items, events, createdAt: order.created_at, updatedAt: order.updated_at };
  if (includeCustomer) Object.assign(view, { customerName: order.customer_name, customerPhone: order.customer_phone,
    customerEmail: order.customer_email, address: order.address, city: order.city, pincode: order.pincode,
    customerUserId: order.customer_user_id });
  return view;
}
function addTracking(orderId, status, message) {
  db.prepare('INSERT INTO tracking_events(order_id,status,message,created_at) VALUES(?,?,?,?)')
    .run(orderId, status, message || STATUS_LABELS[status] || status, nowIso());
}
function transitionOrder(order, newStatus, note) {
  if (!ORDER_STATUSES.includes(newStatus)) fail(400, 'Invalid order status.');
  if ((newStatus === 'cancelled' || newStatus === 'returned') && !order.restocked) {
    const items = db.prepare('SELECT product_id, qty FROM order_items WHERE order_id=?').all(order.id);
    for (const item of items) if (item.product_id) db.prepare('UPDATE products SET stock=stock+?, updated_at=? WHERE id=?').run(item.qty, nowIso(), item.product_id);
    db.prepare('UPDATE orders SET restocked=1 WHERE id=?').run(order.id);
  }
  db.prepare('UPDATE orders SET status=?, updated_at=? WHERE id=?').run(newStatus, nowIso(), order.id);
  if (newStatus !== order.status || note) addTracking(order.id, newStatus, cleanStr(note, 300) || STATUS_LABELS[newStatus]);
}
function razorpayConfigured() { return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET); }

async function handleApi(req, res, url) {
  const method = req.method;
  const p = url.pathname;
  // CSRF defence for cookie-authenticated mutations (webhooks exempt: they use their own secrets).
  if (['POST','PUT','PATCH','DELETE'].includes(method) && !p.startsWith('/api/webhooks/')) {
    if (req.headers['x-requested-with'] !== 'fetch') fail(403, 'Missing required request header.', 'csrf');
  }

  if (p === '/api/health' && method === 'GET') return sendJson(res, 200, { ok: true, service: 'ecommerce-public' });
  if (p === '/api/me' && method === 'GET') return sendJson(res, 200, { user: publicUser(currentUser(req)) });

  if (p === '/api/auth/signup' && method === 'POST') {
    const b = await readJson(req);
    const name = cleanStr(b.name, 100), email = cleanStr(b.email, 200).toLowerCase(), phone = cleanStr(b.phone, 20);
    rateLimitAuth(req, email);
    if (name.length < 2) fail(400, 'Enter your name.');
    if (!isEmail(email)) fail(400, 'Enter a valid email address.');
    if (String(b.password || '').length < 8) fail(400, 'Password must be at least 8 characters.');
    if (db.prepare('SELECT id FROM users WHERE email=?').get(email)) fail(409, 'An account with this email already exists. Please log in.');
    const info = db.prepare('INSERT INTO users(name,email,phone,password_hash,role,created_at) VALUES(?,?,?,?,?,?)')
      .run(name, email, phone, hashPassword(String(b.password)), 'customer', nowIso());
    const user = { id: Number(info.lastInsertRowid), name, email, phone, role: 'customer' };
    createSession(req, res, user.id);
    return sendJson(res, 201, { user });
  }
  if (p === '/api/auth/login' && method === 'POST') {
    const b = await readJson(req);
    const email = cleanStr(b.email, 200).toLowerCase();
    rateLimitAuth(req, email);
    const row = db.prepare('SELECT * FROM users WHERE email=?').get(email);
    if (!row || !verifyPassword(String(b.password || ''), row.password_hash)) fail(401, 'Email or password is incorrect.', 'invalid_credentials');
    createSession(req, res, row.id);
    return sendJson(res, 200, { user: publicUser(row) });
  }
  if (p === '/api/auth/logout' && method === 'POST') {
    const token = parseCookies(req).session;
    if (token) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(crypto.createHash('sha256').update(token).digest('hex'));
    res.setHeader('Set-Cookie', sessionCookie(req, '', 0));
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/store' && method === 'GET') {
    const products = db.prepare('SELECT * FROM products WHERE active=1 ORDER BY featured DESC, id DESC').all().map(publicProduct);
    const categories = [...new Set(products.map(x => x.category))].sort();
    return sendJson(res, 200, { settings: publicSettings(settingsRow()), categories, products, razorpayConfigured: razorpayConfigured() });
  }
  const productMatch = p.match(/^\/api\/products\/(\d+)$/);
  if (productMatch && method === 'GET') {
    const product = db.prepare('SELECT * FROM products WHERE id=? AND active=1').get(Number(productMatch[1]));
    if (!product) fail(404, 'Product not found.');
    const reviews = db.prepare('SELECT name,rating,body,created_at AS createdAt FROM reviews WHERE product_id=? ORDER BY id DESC LIMIT 50').all(product.id);
    return sendJson(res, 200, { product: publicProduct(product), reviews, settings: publicSettings(settingsRow()) });
  }
  const imageMatch = p.match(/^\/api\/products\/(\d+)\/image$/);
  if (imageMatch && method === 'GET') {
    const product = db.prepare('SELECT image_url FROM products WHERE id=?').get(Number(imageMatch[1]));
    const m = product && String(product.image_url).match(/^data:([^;]+);base64,(.+)$/);
    if (!m) fail(404, 'Image not found.');
    const buf = Buffer.from(m[2], 'base64');
    res.writeHead(200, { 'Content-Type': m[1], 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=86400' });
    return res.end(buf);
  }
  const reviewMatch = p.match(/^\/api\/products\/(\d+)\/reviews$/);
  if (reviewMatch && method === 'POST') {
    const user = requireUser(req);
    const b = await readJson(req);
    const rating = intField(b.rating, 'Rating', 1, 5);
    const product = db.prepare('SELECT id FROM products WHERE id=? AND active=1').get(Number(reviewMatch[1]));
    if (!product) fail(404, 'Product not found.');
    db.prepare('INSERT INTO reviews(product_id,user_id,name,rating,body,created_at) VALUES(?,?,?,?,?,?)')
      .run(product.id, user.id, user.name, rating, cleanStr(b.body, 1000), nowIso());
    return sendJson(res, 201, { ok: true });
  }
  if (p === '/api/coupons/validate' && method === 'POST') {
    const b = await readJson(req);
    const subtotal = intField(b.subtotalPaise, 'Subtotal', 0);
    const coupon = db.prepare('SELECT * FROM coupons WHERE code=?').get(cleanStr(b.code, 40));
    if (!coupon) fail(404, 'Coupon not found.');
    return sendJson(res, 200, { code: coupon.code, discountPaise: couponDiscount(coupon, subtotal) });
  }

  if (p === '/api/orders' && method === 'POST') {
    const b = await readJson(req);
    const user = currentUser(req);
    const paymentMethod = cleanStr(b.paymentMethod || 'cod', 20);
    if (!['cod','upi','bank','razorpay'].includes(paymentMethod)) fail(400, 'Invalid payment method.');
    if (paymentMethod === 'razorpay' && !razorpayConfigured()) {
      fail(501, 'Online payment is not configured on this store yet (Razorpay keys missing). Choose COD/UPI/bank transfer, or ask the store owner to connect Razorpay.', 'razorpay_not_configured');
    }
    const name = cleanStr(b.name, 100), phone = cleanStr(b.phone, 20), email = cleanStr(b.email, 200).toLowerCase();
    const address = cleanStr(b.address, 500), city = cleanStr(b.city, 100), pincode = cleanStr(b.pincode, 20);
    if (name.length < 2) fail(400, 'Enter your name.');
    if (phone.replace(/\D/g, '').length < 10) fail(400, 'Enter a valid phone number (at least 10 digits).');
    if (email && !isEmail(email)) fail(400, 'Enter a valid email address.');
    if (address.length < 8) fail(400, 'Enter your full delivery address.');
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > 50) fail(400, 'Your cart is empty.');

    let orderId, code, totalPaise;
    db.exec('BEGIN IMMEDIATE');
    try {
      let subtotal = 0; const lines = [];
      for (const item of b.items) {
        const productId = intField(item.productId, 'Product', 1);
        const qty = intField(item.qty, 'Quantity', 1, 100);
        const product = db.prepare('SELECT * FROM products WHERE id=? AND active=1').get(productId);
        if (!product) fail(404, 'One product in your cart is no longer available.');
        if (product.stock < qty) fail(409, `Only ${product.stock} left of ${product.name}.`);
        subtotal += product.price_paise * qty;
        lines.push({ product, qty });
      }
      let discount = 0, couponCode = '';
      if (cleanStr(b.couponCode, 40)) {
        const coupon = db.prepare('SELECT * FROM coupons WHERE code=?').get(cleanStr(b.couponCode, 40));
        if (!coupon) fail(404, 'Coupon not found.');
        discount = couponDiscount(coupon, subtotal);
        couponCode = coupon.code;
        db.prepare('UPDATE coupons SET used_count=used_count+1 WHERE id=?').run(coupon.id);
      }
      const s = settingsRow();
      const deliveryFee = (subtotal - discount) >= s.free_delivery_above_paise ? 0 : s.delivery_fee_paise;
      totalPaise = subtotal - discount + deliveryFee;
      code = 'ORD-' + crypto.randomBytes(4).toString('hex').toUpperCase();
      const ts = nowIso();
      const info = db.prepare(`INSERT INTO orders(code,customer_user_id,customer_name,customer_phone,customer_email,address,city,pincode,
        payment_method,payment_status,status,subtotal_paise,discount_paise,delivery_fee_paise,total_paise,coupon_code,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?, 'pending','placed',?,?,?,?,?,?,?)`)
        .run(code, user ? user.id : null, name, phone, email, address, city, pincode, paymentMethod,
          subtotal, discount, deliveryFee, totalPaise, couponCode, ts, ts);
      orderId = Number(info.lastInsertRowid);
      for (const { product, qty } of lines) {
        db.prepare('UPDATE products SET stock=stock-?, updated_at=? WHERE id=?').run(qty, ts, product.id);
        db.prepare('INSERT INTO order_items(order_id,product_id,product_name,unit_price_paise,qty) VALUES(?,?,?,?,?)')
          .run(orderId, product.id, product.name, product.price_paise, qty);
      }
      addTracking(orderId, 'placed', 'Order placed');
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }

    const order = db.prepare('SELECT * FROM orders WHERE id=?').get(orderId);
    const result = { order: orderView(order, true) };
    if (paymentMethod === 'razorpay') {
      // Implemented against Razorpay's Orders API; only reachable when the owner's keys are configured.
      const auth = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64');
      const resp = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Basic ${auth}` },
        body: JSON.stringify({ amount: totalPaise, currency: 'INR', receipt: code })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.id) fail(502, 'Razorpay could not create the payment order. Your order is saved as payment pending; contact the store.');
      db.prepare('UPDATE orders SET razorpay_order_id=?, updated_at=? WHERE id=?').run(data.id, nowIso(), orderId);
      result.razorpay = { keyId: process.env.RAZORPAY_KEY_ID, razorpayOrderId: data.id, amountPaise: totalPaise, currency: 'INR' };
    }
    return sendJson(res, 201, result);
  }
  if (p === '/api/payments/razorpay/verify' && method === 'POST') {
    if (!razorpayConfigured()) fail(501, 'Razorpay is not configured on this store.', 'razorpay_not_configured');
    const b = await readJson(req);
    const order = db.prepare('SELECT * FROM orders WHERE code=?').get(cleanStr(b.code, 40));
    if (!order || !order.razorpay_order_id) fail(404, 'Order not found.');
    if (cleanStr(b.razorpay_order_id, 100) !== order.razorpay_order_id) fail(400, 'Payment order mismatch.');
    const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${order.razorpay_order_id}|${cleanStr(b.razorpay_payment_id, 100)}`).digest('hex');
    const given = cleanStr(b.razorpay_signature, 200);
    if (given.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))) fail(400, 'Payment signature verification failed.');
    db.prepare("UPDATE orders SET payment_status='paid', razorpay_payment_id=?, updated_at=? WHERE id=?")
      .run(cleanStr(b.razorpay_payment_id, 100), nowIso(), order.id);
    addTracking(order.id, order.status, 'Online payment received');
    return sendJson(res, 200, { ok: true, code: order.code, paymentStatus: 'paid' });
  }
  if (p === '/api/my/orders' && method === 'GET') {
    const user = requireUser(req);
    const orders = db.prepare('SELECT * FROM orders WHERE customer_user_id=? ORDER BY id DESC').all(user.id);
    return sendJson(res, 200, { orders: orders.map(o => orderView(o, true)) });
  }
  if (p === '/api/track' && method === 'GET') {
    const code = cleanStr(url.searchParams.get('code'), 40);
    const phone = cleanStr(url.searchParams.get('phone'), 20).replace(/\D/g, '');
    const order = db.prepare('SELECT * FROM orders WHERE code=?').get(code);
    if (!order || order.customer_phone.replace(/\D/g, '').slice(-10) !== phone.slice(-10) || phone.length < 10) {
      fail(404, 'No order found for that code and phone number.');
    }
    return sendJson(res, 200, { order: orderView(order) });
  }

  // ---- Webhooks (own secret checks; never fake success) ----
  if (p === '/api/webhooks/razorpay' && method === 'POST') {
    const raw = await readBody(req);
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET || '';
    if (!secret) fail(501, 'Razorpay webhook secret is not configured.', 'webhook_not_configured');
    const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
    const given = String(req.headers['x-razorpay-signature'] || '');
    if (given.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))) fail(401, 'Invalid webhook signature.');
    const payload = JSON.parse(raw.toString('utf8') || '{}');
    const entity = payload?.payload?.payment?.entity;
    if (payload.event === 'payment.captured' && entity?.order_id) {
      const order = db.prepare('SELECT * FROM orders WHERE razorpay_order_id=?').get(entity.order_id);
      if (order && order.payment_status !== 'paid') {
        db.prepare("UPDATE orders SET payment_status='paid', razorpay_payment_id=?, updated_at=? WHERE id=?").run(entity.id || '', nowIso(), order.id);
        addTracking(order.id, order.status, 'Online payment received');
      }
    }
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/webhooks/shiprocket' && method === 'POST') {
    const secret = process.env.SHIPROCKET_WEBHOOK_SECRET || '';
    if (!secret) fail(501, 'Shiprocket webhook secret is not configured.', 'webhook_not_configured');
    if (String(req.headers['x-api-key'] || '') !== secret) fail(401, 'Invalid webhook key.');
    const b = await readJson(req);
    const awb = cleanStr(b.awb || b.awb_code, 100);
    const rawStatus = cleanStr(b.current_status || b.status, 100).toLowerCase();
    const order = awb ? db.prepare('SELECT * FROM orders WHERE awb=?').get(awb) : null;
    if (!order) fail(404, 'No order found for that AWB.');
    const map = [['out for delivery','out_for_delivery'],['delivered','delivered'],['picked','picked_up'],['shipped','shipped'],['in transit','shipped'],['rto','returned'],['cancel','cancelled']];
    const hit = map.find(([k]) => rawStatus.includes(k));
    if (hit) transitionOrder(order, hit[1], `Courier update: ${cleanStr(b.current_status || b.status, 100)}`);
    else addTracking(order.id, order.status, `Courier update: ${cleanStr(b.current_status || b.status, 100)}`);
    return sendJson(res, 200, { ok: true });
  }

  // ---- Admin (role enforced server-side on every request) ----
  if (p.startsWith('/api/admin/')) {
    requireRole(req, 'admin');
    if (p === '/api/admin/dashboard' && method === 'GET') {
      const totals = db.prepare(`SELECT COUNT(*) AS orders, COALESCE(SUM(total_paise),0) AS revenue,
        COALESCE(SUM(CASE WHEN payment_status='paid' THEN total_paise ELSE 0 END),0) AS collected,
        COALESCE(SUM(CASE WHEN payment_status='pending' THEN total_paise ELSE 0 END),0) AS pending
        FROM orders WHERE status NOT IN ('cancelled')`).get();
      const statusCounts = ORDER_STATUSES.map(status => ({ status, label: STATUS_LABELS[status],
        count: db.prepare('SELECT COUNT(*) AS c FROM orders WHERE status=?').get(status).c }));
      const lowStock = db.prepare('SELECT * FROM products WHERE active=1 AND stock<=5 ORDER BY stock').all().map(publicProduct);
      const recentOrders = db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 10').all().map(o => orderView(o, true));
      const topProducts = db.prepare(`SELECT product_name AS name, SUM(qty) AS qty, SUM(qty*unit_price_paise) AS revenuePaise
        FROM order_items GROUP BY product_name ORDER BY qty DESC LIMIT 5`).all();
      const salesByDay = [];
      for (let i = 6; i >= 0; i--) {
        const day = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
        const row = db.prepare("SELECT COUNT(*) AS orders, COALESCE(SUM(total_paise),0) AS totalPaise FROM orders WHERE substr(created_at,1,10)=? AND status!='cancelled'").get(day);
        salesByDay.push({ day, orders: row.orders, totalPaise: row.totalPaise });
      }
      return sendJson(res, 200, { totalOrders: totals.orders, revenuePaise: totals.revenue, collectedPaise: totals.collected,
        pendingPaymentPaise: totals.pending, statusCounts, lowStock, recentOrders, topProducts, salesByDay,
        productCount: db.prepare('SELECT COUNT(*) AS c FROM products').get().c,
        customerCount: db.prepare("SELECT COUNT(*) AS c FROM users WHERE role='customer'").get().c,
        courierCount: db.prepare('SELECT COUNT(*) AS c FROM couriers').get().c,
        integrations: { razorpayConfigured: razorpayConfigured(), shiprocketWebhookConfigured: Boolean(process.env.SHIPROCKET_WEBHOOK_SECRET) } });
    }
    if (p === '/api/admin/products' && method === 'GET') {
      return sendJson(res, 200, { products: db.prepare('SELECT * FROM products ORDER BY id DESC').all().map(publicProduct) });
    }
    if ((p === '/api/admin/products' && method === 'POST') || (/^\/api\/admin\/products\/\d+$/.test(p) && method === 'PUT')) {
      const b = await readJson(req, 3 * 1024 * 1024);
      const id = p === '/api/admin/products' ? null : Number(p.split('/').pop());
      const existing = id ? db.prepare('SELECT * FROM products WHERE id=?').get(id) : null;
      if (id && !existing) fail(404, 'Product not found.');
      const name = cleanStr(b.name, 140);
      if (!name) fail(400, 'Product name is required.');
      const imageUrl = cleanStr(b.imageUrl, 2500000);
      if (imageUrl && !imageUrl.startsWith('data:image/') && !/^https?:\/\//.test(imageUrl)) fail(400, 'Image must be an uploaded image or an http(s) URL.');
      const values = [name, cleanStr(b.description, 2000), cleanStr(b.category, 60) || 'General',
        intField(b.pricePaise, 'Price', 0), b.compareAtPaise === null || b.compareAtPaise === '' || b.compareAtPaise === undefined ? null : intField(b.compareAtPaise, 'MRP', 0),
        intField(b.stock ?? 0, 'Stock', 0, 1000000), cleanStr(b.sku, 60), cleanStr(b.unitLabel, 40),
        b.removeImage ? '' : (imageUrl || (existing ? existing.image_url : '')),
        boolField(b.active, true) ? 1 : 0, boolField(b.featured, false) ? 1 : 0, nowIso()];
      if (id) {
        db.prepare(`UPDATE products SET name=?,description=?,category=?,price_paise=?,compare_at_paise=?,stock=?,sku=?,unit_label=?,image_url=?,active=?,featured=?,updated_at=? WHERE id=?`).run(...values, id);
        return sendJson(res, 200, { ok: true, id });
      }
      const info = db.prepare(`INSERT INTO products(name,description,category,price_paise,compare_at_paise,stock,sku,unit_label,image_url,active,featured,updated_at,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(...values, nowIso());
      return sendJson(res, 201, { ok: true, id: Number(info.lastInsertRowid) });
    }
    if (/^\/api\/admin\/products\/\d+$/.test(p) && method === 'DELETE') {
      const id = Number(p.split('/').pop());
      const used = db.prepare('SELECT COUNT(*) AS c FROM order_items WHERE product_id=?').get(id).c;
      if (used) { db.prepare('UPDATE products SET active=0, updated_at=? WHERE id=?').run(nowIso(), id); return sendJson(res, 200, { ok: true, hidden: true }); }
      db.prepare('DELETE FROM products WHERE id=?').run(id);
      return sendJson(res, 200, { ok: true, hidden: false });
    }
    if (p === '/api/admin/orders' && method === 'GET') {
      const status = cleanStr(url.searchParams.get('status'), 40);
      const rows = status ? db.prepare('SELECT * FROM orders WHERE status=? ORDER BY id DESC').all(status)
        : db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 200').all();
      return sendJson(res, 200, { orders: rows.map(o => orderView(o, true)) });
    }
    const adminOrder = p.match(/^\/api\/admin\/orders\/(\d+)$/);
    if (adminOrder && method === 'GET') {
      const order = db.prepare('SELECT * FROM orders WHERE id=?').get(Number(adminOrder[1]));
      if (!order) fail(404, 'Order not found.');
      return sendJson(res, 200, { order: orderView(order, true) });
    }
    if (adminOrder && method === 'PATCH') {
      const b = await readJson(req);
      const order = db.prepare('SELECT * FROM orders WHERE id=?').get(Number(adminOrder[1]));
      if (!order) fail(404, 'Order not found.');
      if (b.courierId !== undefined) {
        const courierId = b.courierId === null || b.courierId === '' ? null : intField(b.courierId, 'Courier', 1);
        if (courierId && !db.prepare('SELECT id FROM couriers WHERE id=?').get(courierId)) fail(404, 'Courier not found.');
        db.prepare('UPDATE orders SET courier_id=?, updated_at=? WHERE id=?').run(courierId, nowIso(), order.id);
        if (courierId) {
          const courier = db.prepare('SELECT name FROM couriers WHERE id=?').get(courierId);
          addTracking(order.id, order.status, `Assigned to courier ${courier.name}`);
        }
      }
      if (b.awb !== undefined) db.prepare('UPDATE orders SET awb=?, updated_at=? WHERE id=?').run(cleanStr(b.awb, 100), nowIso(), order.id);
      if (b.paymentStatus !== undefined) {
        if (!['pending','paid','refunded','failed'].includes(b.paymentStatus)) fail(400, 'Invalid payment status.');
        db.prepare('UPDATE orders SET payment_status=?, updated_at=? WHERE id=?').run(b.paymentStatus, nowIso(), order.id);
      }
      if (b.status !== undefined) transitionOrder(db.prepare('SELECT * FROM orders WHERE id=?').get(order.id), cleanStr(b.status, 40), b.trackingNote);
      else if (b.trackingNote) addTracking(order.id, order.status, cleanStr(b.trackingNote, 300));
      return sendJson(res, 200, { order: orderView(db.prepare('SELECT * FROM orders WHERE id=?').get(order.id), true) });
    }
    if (p === '/api/admin/couriers' && method === 'GET') {
      const couriers = db.prepare(`SELECT c.*, u.email AS accountEmail,
        (SELECT COUNT(*) FROM orders o WHERE o.courier_id=c.id AND o.status NOT IN ('delivered','cancelled','returned','failed')) AS activeDeliveries,
        (SELECT COUNT(*) FROM orders o WHERE o.courier_id=c.id AND o.status='delivered') AS completedDeliveries
        FROM couriers c LEFT JOIN users u ON u.id=c.user_id ORDER BY c.id DESC`).all();
      return sendJson(res, 200, { couriers: couriers.map(c => ({ id: c.id, name: c.name, phone: c.phone, area: c.area, vehicle: c.vehicle,
        notes: c.notes, active: Boolean(c.active), userId: c.user_id, accountEmail: c.accountEmail,
        activeDeliveries: c.activeDeliveries, completedDeliveries: c.completedDeliveries })) });
    }
    if ((p === '/api/admin/couriers' && method === 'POST') || (/^\/api\/admin\/couriers\/\d+$/.test(p) && method === 'PUT')) {
      const b = await readJson(req);
      const id = p === '/api/admin/couriers' ? null : Number(p.split('/').pop());
      const name = cleanStr(b.name, 100);
      if (!name) fail(400, 'Courier name is required.');
      let courierId = id;
      if (id) {
        if (!db.prepare('SELECT id FROM couriers WHERE id=?').get(id)) fail(404, 'Courier not found.');
        db.prepare('UPDATE couriers SET name=?,phone=?,area=?,vehicle=?,notes=?,active=? WHERE id=?')
          .run(name, cleanStr(b.phone, 20), cleanStr(b.area, 120), cleanStr(b.vehicle, 80), cleanStr(b.notes, 400), boolField(b.active, true) ? 1 : 0, id);
      } else {
        const info = db.prepare('INSERT INTO couriers(name,phone,area,vehicle,notes,active,created_at) VALUES(?,?,?,?,?,?,?)')
          .run(name, cleanStr(b.phone, 20), cleanStr(b.area, 120), cleanStr(b.vehicle, 80), cleanStr(b.notes, 400), boolField(b.active, true) ? 1 : 0, nowIso());
        courierId = Number(info.lastInsertRowid);
      }
      // Optional courier login account, created by admin.
      if (cleanStr(b.accountEmail, 200) || b.accountPassword) {
        const email = cleanStr(b.accountEmail, 200).toLowerCase();
        if (!isEmail(email)) fail(400, 'Enter a valid courier account email.');
        if (String(b.accountPassword || '').length < 8) fail(400, 'Courier account password must be at least 8 characters.');
        const existingUser = db.prepare('SELECT id, role FROM users WHERE email=?').get(email);
        let userId;
        if (existingUser) {
          if (existingUser.role !== 'courier') fail(409, 'That email already belongs to a non-courier account.');
          userId = existingUser.id;
          db.prepare('UPDATE users SET password_hash=?, name=? WHERE id=?').run(hashPassword(String(b.accountPassword)), name, userId);
        } else {
          const info = db.prepare('INSERT INTO users(name,email,phone,password_hash,role,created_at) VALUES(?,?,?,?,?,?)')
            .run(name, email, cleanStr(b.phone, 20), hashPassword(String(b.accountPassword)), 'courier', nowIso());
          userId = Number(info.lastInsertRowid);
        }
        db.prepare('UPDATE couriers SET user_id=? WHERE id=?').run(userId, courierId);
      }
      return sendJson(res, id ? 200 : 201, { ok: true, id: courierId });
    }
    if (/^\/api\/admin\/couriers\/\d+$/.test(p) && method === 'DELETE') {
      const id = Number(p.split('/').pop());
      const used = db.prepare('SELECT COUNT(*) AS c FROM orders WHERE courier_id=?').get(id).c;
      if (used) { db.prepare('UPDATE couriers SET active=0 WHERE id=?').run(id); return sendJson(res, 200, { ok: true, deactivated: true }); }
      db.prepare('DELETE FROM couriers WHERE id=?').run(id);
      return sendJson(res, 200, { ok: true, deactivated: false });
    }
    if (p === '/api/admin/coupons' && method === 'GET') {
      return sendJson(res, 200, { coupons: db.prepare('SELECT * FROM coupons ORDER BY id DESC').all().map(c => ({
        id: c.id, code: c.code, kind: c.kind, value: c.value, minSubtotalPaise: c.min_subtotal_paise,
        maxDiscountPaise: c.max_discount_paise, usageLimit: c.usage_limit, usedCount: c.used_count,
        expiresAt: c.expires_at, active: Boolean(c.active) })) });
    }
    if ((p === '/api/admin/coupons' && method === 'POST') || (/^\/api\/admin\/coupons\/\d+$/.test(p) && method === 'PUT')) {
      const b = await readJson(req);
      const id = p === '/api/admin/coupons' ? null : Number(p.split('/').pop());
      const code = cleanStr(b.code, 40).toUpperCase();
      if (code.length < 2) fail(400, 'Coupon code is required.');
      const kind = b.kind === 'flat' ? 'flat' : 'percent';
      const value = intField(b.value, 'Coupon value', 1, kind === 'percent' ? 100 : 100000000);
      const values = [code, kind, value, intField(b.minSubtotalPaise ?? 0, 'Minimum subtotal', 0),
        b.maxDiscountPaise === null || b.maxDiscountPaise === '' || b.maxDiscountPaise === undefined ? null : intField(b.maxDiscountPaise, 'Max discount', 0),
        b.usageLimit === null || b.usageLimit === '' || b.usageLimit === undefined ? null : intField(b.usageLimit, 'Usage limit', 1),
        cleanStr(b.expiresAt, 10) || null, boolField(b.active, true) ? 1 : 0];
      try {
        if (id) { db.prepare('UPDATE coupons SET code=?,kind=?,value=?,min_subtotal_paise=?,max_discount_paise=?,usage_limit=?,expires_at=?,active=? WHERE id=?').run(...values, id); return sendJson(res, 200, { ok: true, id }); }
        const info = db.prepare('INSERT INTO coupons(code,kind,value,min_subtotal_paise,max_discount_paise,usage_limit,expires_at,active,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(...values, nowIso());
        return sendJson(res, 201, { ok: true, id: Number(info.lastInsertRowid) });
      } catch (e) { if (String(e.message).includes('UNIQUE')) fail(409, 'That coupon code already exists.'); throw e; }
    }
    if (/^\/api\/admin\/coupons\/\d+$/.test(p) && method === 'DELETE') {
      db.prepare('DELETE FROM coupons WHERE id=?').run(Number(p.split('/').pop()));
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/admin/customers' && method === 'GET') {
      const customers = db.prepare(`SELECT u.id,u.name,u.email,u.phone,u.created_at AS createdAt,
        COUNT(o.id) AS orderCount, COALESCE(SUM(o.total_paise),0) AS totalSpendPaise
        FROM users u LEFT JOIN orders o ON o.customer_user_id=u.id
        WHERE u.role='customer' GROUP BY u.id ORDER BY u.id DESC`).all();
      return sendJson(res, 200, { customers });
    }
    if (p === '/api/admin/settings' && method === 'GET') return sendJson(res, 200, { settings: publicSettings(settingsRow()) });
    if (p === '/api/admin/settings' && method === 'PUT') {
      const b = await readJson(req);
      const storeName = cleanStr(b.storeName, 80);
      if (!storeName) fail(400, 'Store name is required.');
      db.prepare(`UPDATE settings SET store_name=?,tagline=?,announcement=?,currency_symbol=?,delivery_fee_paise=?,
        free_delivery_above_paise=?,upi_id=?,support_phone=?,store_address=? WHERE id=1`)
        .run(storeName, cleanStr(b.tagline, 160), cleanStr(b.announcement, 200), cleanStr(b.currencySymbol, 4) || '₹',
          intField(b.deliveryFeePaise, 'Delivery fee', 0), intField(b.freeDeliveryAbovePaise, 'Free delivery threshold', 0),
          cleanStr(b.upiId, 80), cleanStr(b.supportPhone, 20), cleanStr(b.storeAddress, 300));
      return sendJson(res, 200, { settings: publicSettings(settingsRow()) });
    }
    fail(404, 'Admin endpoint not found.');
  }

  // ---- Courier (role enforced server-side; only own assigned deliveries) ----
  if (p.startsWith('/api/courier/')) {
    const user = requireRole(req, 'courier');
    const courier = db.prepare('SELECT * FROM couriers WHERE user_id=?').get(user.id);
    if (!courier) fail(403, 'This courier account is not linked to a courier profile. Ask admin to link it.', 'courier_not_linked');
    if (p === '/api/courier/deliveries' && method === 'GET') {
      const rows = db.prepare('SELECT * FROM orders WHERE courier_id=? ORDER BY CASE WHEN status IN (\'delivered\',\'cancelled\',\'returned\') THEN 1 ELSE 0 END, id DESC').all(courier.id);
      return sendJson(res, 200, { courier: { id: courier.id, name: courier.name, area: courier.area, vehicle: courier.vehicle },
        deliveries: rows.map(o => orderView(o, true)) });
    }
    const courierOrder = p.match(/^\/api\/courier\/orders\/(\d+)\/status$/);
    if (courierOrder && method === 'PATCH') {
      const b = await readJson(req);
      const order = db.prepare('SELECT * FROM orders WHERE id=?').get(Number(courierOrder[1]));
      if (!order || order.courier_id !== courier.id) fail(404, 'Delivery not found for this courier.');
      const allowed = ['picked_up','out_for_delivery','delivered','failed'];
      if (!allowed.includes(b.status)) fail(400, 'Couriers can set: picked_up, out_for_delivery, delivered, failed.');
      transitionOrder(order, b.status, b.note);
      if (b.status === 'delivered' && order.payment_method === 'cod') {
        db.prepare("UPDATE orders SET payment_status='paid', updated_at=? WHERE id=?").run(nowIso(), order.id);
      }
      return sendJson(res, 200, { order: orderView(db.prepare('SELECT * FROM orders WHERE id=?').get(order.id), true) });
    }
    fail(404, 'Courier endpoint not found.');
  }

  fail(404, 'Endpoint not found.');
}

const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.ico':'image/x-icon' };
function serveStatic(req, res, url) {
  let file = null;
  if (url.pathname === '/app.js') file = path.join(PUBLIC_DIR, 'app.js');
  else if (url.pathname === '/styles.css') file = path.join(PUBLIC_DIR, 'styles.css');
  else if (['/','/signup','/login','/orders','/track','/admin','/courier','/cart','/checkout'].includes(url.pathname) || url.pathname.startsWith('/product/')) {
    file = path.join(PUBLIC_DIR, 'index.html');
  }
  if (!file || !fs.existsSync(file)) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
  const body = fs.readFileSync(file);
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Content-Length': body.length,
    'Cache-Control': file.endsWith('index.html') ? 'no-cache' : 'public, max-age=3600' });
  res.end(req.method === 'HEAD' ? undefined : body);
}

const server = http.createServer(async (req, res) => {
  securityHeaders(res);
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else if (req.method === 'GET' || req.method === 'HEAD') serveStatic(req, res, url);
    else { res.writeHead(405); res.end('Method not allowed'); }
  } catch (e) {
    if (res.headersSent) return res.end();
    const status = e instanceof HttpError ? e.status : 500;
    if (status >= 500) console.error(e);
    sendJson(res, status, { error: status >= 500 ? 'Something went wrong on the server.' : e.message, code: e.code || 'error' });
  }
});
server.listen(PORT, HOST, () => {
  console.log(`Ecommerce app listening on http://${HOST}:${PORT}`);
  console.log(`Database: ${dbPath}`);
  console.log(`Razorpay: ${razorpayConfigured() ? 'configured' : 'not configured (COD/UPI/bank manual only)'}`);
});
