// End-to-end smoke test: starts the real server on a temp DB and drives it over HTTP.
// Run: npm test
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ecommerce-test-'));
const PORT = 3199;
const base = `http://127.0.0.1:${PORT}`;
let passed = 0;
function check(name, cond, extra = '') {
  if (!cond) throw new Error(`FAIL: ${name} ${extra}`);
  passed++; console.log(`ok ${passed} - ${name}`);
}
function client() {
  let cookie = '';
  return async (method, p, body) => {
    const res = await fetch(base + p, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  };
}
const anon = client(), customer = client(), admin = client(), courier = client();

const server = spawn('node', ['server.js'], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DB_PATH: path.join(tmp, 'test.db'),
    ADMIN_EMAIL: 'admin@test.local', ADMIN_PASSWORD: 'admin-test-password', SEED_DEMO: 'true',
    RAZORPAY_KEY_ID: '', RAZORPAY_KEY_SECRET: '', SHIPROCKET_WEBHOOK_SECRET: '' },
  stdio: ['ignore', 'pipe', 'pipe']
});
let serverLog = '';
server.stdout.on('data', d => { serverLog += d; });
server.stderr.on('data', d => { serverLog += d; });

try {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(base + '/api/health'); if (r.ok) break; } catch {}
    await new Promise(r => setTimeout(r, 200));
    if (i === 49) throw new Error('Server did not start. Log:\n' + serverLog);
  }
  check('health endpoint', true);

  let r = await anon('GET', '/api/store');
  check('demo seed: 8 products', r.data.products?.length === 8, JSON.stringify(r.data).slice(0, 200));
  check('razorpay reported not configured', r.data.razorpayConfigured === false);

  r = await anon('GET', '/api/admin/dashboard');
  check('unauthenticated admin API -> 401', r.status === 401, `got ${r.status}`);

  r = await customer('POST', '/api/auth/signup', { name: 'Test Customer', email: 'customer@test.local', phone: '9876543210', password: 'customer-password' });
  check('customer sign-up', r.status === 201 && r.data.user.role === 'customer', JSON.stringify(r.data));
  r = await customer('GET', '/api/admin/dashboard');
  check('customer on admin API -> 403', r.status === 403, `got ${r.status}`);
  r = await customer('GET', '/api/courier/deliveries');
  check('customer on courier API -> 403', r.status === 403, `got ${r.status}`);

  r = await admin('POST', '/api/auth/login', { email: 'admin@test.local', password: 'wrong-password' });
  check('wrong admin password -> 401', r.status === 401, `got ${r.status}`);
  r = await admin('POST', '/api/auth/login', { email: 'admin@test.local', password: 'admin-test-password' });
  check('admin login (env-created)', r.status === 200 && r.data.user.role === 'admin', JSON.stringify(r.data));
  r = await admin('GET', '/api/admin/dashboard');
  check('admin dashboard', r.status === 200 && r.data.productCount === 8, JSON.stringify(r.data).slice(0, 200));

  r = await admin('POST', '/api/admin/products', { name: 'Test Widget', category: 'Testing', pricePaise: 29900, compareAtPaise: 39900, stock: 10, unitLabel: '1 pc', active: true });
  check('admin creates product', r.status === 201, JSON.stringify(r.data));
  const widgetId = r.data.id;

  r = await admin('POST', '/api/admin/couriers', { name: 'Ravi Courier', phone: '9000000001', area: 'Test City', vehicle: 'Bike',
    accountEmail: 'courier@test.local', accountPassword: 'courier-password' });
  check('admin creates courier + login account', r.status === 201, JSON.stringify(r.data));
  const courierId = r.data.id;

  // Order: 2 x ₹299 = ₹598 subtotal; DEMO10 = 10% off = ₹59.80; after discount ₹538.20 >= ₹499 => free delivery.
  r = await customer('POST', '/api/orders', { items: [{ productId: widgetId, qty: 2 }], name: 'Test Customer',
    phone: '9876543210', email: 'customer@test.local', address: '12 Test Street, Test Nagar', city: 'Test City',
    pincode: '110001', couponCode: 'DEMO10', paymentMethod: 'cod' });
  check('customer places order with coupon', r.status === 201, JSON.stringify(r.data).slice(0, 300));
  const order = r.data.order;
  check('totals: subtotal 59800, discount 5980, delivery 0, total 53820',
    order.subtotalPaise === 59800 && order.discountPaise === 5980 && order.deliveryFeePaise === 0 && order.totalPaise === 53820,
    JSON.stringify(order));
  check('order code issued', /^ORD-[0-9A-F]{8}$/.test(order.code), order.code);

  r = await anon('GET', '/api/store');
  const widget = r.data.products.find(p => p.id === widgetId);
  check('stock decremented 10 -> 8', widget.stock === 8, `stock=${widget.stock}`);

  r = await customer('POST', '/api/orders', { items: [{ productId: widgetId, qty: 1 }], name: 'Test Customer',
    phone: '9876543210', address: '12 Test Street, Test Nagar', paymentMethod: 'razorpay' });
  check('razorpay without keys -> 501 not-configured (no fake success)', r.status === 501, `got ${r.status}`);

  r = await admin('PATCH', `/api/admin/orders/${order.id}`, { status: 'packed', courierId, awb: 'TESTAWB123' });
  check('admin packs + assigns courier + AWB', r.status === 200 && r.data.order.courier?.id === courierId, JSON.stringify(r.data).slice(0, 200));

  r = await courier('POST', '/api/auth/login', { email: 'courier@test.local', password: 'courier-password' });
  check('courier login', r.status === 200 && r.data.user.role === 'courier', JSON.stringify(r.data));
  r = await courier('GET', '/api/courier/deliveries');
  check('courier sees assigned delivery', r.status === 200 && r.data.deliveries.some(d => d.code === order.code), JSON.stringify(r.data).slice(0, 200));
  r = await courier('PATCH', `/api/courier/orders/${order.id}/status`, { status: 'out_for_delivery' });
  check('courier sets out-for-delivery', r.status === 200 && r.data.order.status === 'out_for_delivery', JSON.stringify(r.data).slice(0, 200));
  r = await courier('GET', '/api/admin/dashboard');
  check('courier on admin API -> 403', r.status === 403, `got ${r.status}`);

  r = await anon('GET', `/api/track?code=${order.code}&phone=9876543210`);
  const messages = (r.data.order?.events || []).map(e => e.message).join(' | ');
  check('customer tracking timeline shows full journey',
    r.status === 200 && r.data.order.status === 'out_for_delivery' && /Order placed/.test(messages) && /Packed/.test(messages) && /Out for delivery/.test(messages),
    messages);
  r = await anon('GET', `/api/track?code=${order.code}&phone=1111111111`);
  check('tracking with wrong phone -> 404', r.status === 404, `got ${r.status}`);

  r = await customer('GET', '/api/my/orders');
  check('customer order history', r.status === 200 && r.data.orders.some(o => o.code === order.code));

  for (const route of ['/', '/signup', '/login', '/orders', '/track', '/admin', '/courier']) {
    const res = await fetch(base + route);
    check(`route ${route} serves app shell`, res.status === 200);
  }
  console.log(`\nAll ${passed} checks passed.`);
} finally {
  server.kill('SIGTERM');
  fs.rmSync(tmp, { recursive: true, force: true });
}
