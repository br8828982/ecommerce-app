'use strict';
const app = document.getElementById('app');
const topbar = document.getElementById('topbar');
const footer = document.getElementById('footer');
let me = null;
let storeCache = null;
const cart = () => { try { return JSON.parse(localStorage.getItem('cart') || '[]'); } catch { return []; } };
const saveCart = (c) => localStorage.setItem('cart', JSON.stringify(c));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = (paise, symbol = '₹') => `${symbol}${(Number(paise || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const rupeesToPaise = (v) => Math.round(Number(v || 0) * 100);
const paiseToRupees = (v) => (Number(v || 0) / 100).toFixed(2);
function toast(msg) { const t = document.getElementById('toast'); t.textContent = msg; t.classList.add('show'); setTimeout(() => t.classList.remove('show'), 3200); }
async function api(path, options = {}) {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, ...options });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });
const put = (path, body) => api(path, { method: 'PUT', body: JSON.stringify(body || {}) });
const patch = (path, body) => api(path, { method: 'PATCH', body: JSON.stringify(body || {}) });
const del = (path) => api(path, { method: 'DELETE' });
function go(path) { history.pushState({}, '', path); render(); }
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-nav]');
  if (a) { e.preventDefault(); go(a.getAttribute('href')); }
});
window.addEventListener('popstate', render);
async function loadMe() { try { me = (await api('/api/me')).user; } catch { me = null; } }
async function loadStore(force) { if (!storeCache || force) storeCache = await api('/api/store'); return storeCache; }
function renderChrome(settings) {
  const count = cart().reduce((s, i) => s + i.qty, 0);
  const roleLink = me?.role === 'admin' ? '<a data-nav href="/admin">Admin</a>' : me?.role === 'courier' ? '<a data-nav href="/courier">Courier</a>' : '';
  topbar.innerHTML = `${settings?.announcement ? `<div class="announce">${esc(settings.announcement)}</div>` : ''}
    <div class="nav"><a data-nav class="brand" href="/">${esc(settings?.storeName || 'Store')}</a>
    <a data-nav href="/">Shop</a><a data-nav href="/track">Track order</a>${roleLink}
    <span class="spacer"></span>
    ${me ? `<a data-nav href="/orders">My orders</a><span class="muted">${esc(me.name)} (${esc(me.role)})</span><button class="secondary" id="logoutBtn">Log out</button>`
      : '<a data-nav href="/login">Log in</a><a data-nav href="/signup">Sign up</a>'}
    <a data-nav href="/cart">Cart (${count})</a></div>`;
  const btn = document.getElementById('logoutBtn');
  if (btn) btn.onclick = async () => { await post('/api/auth/logout'); me = null; toast('Logged out'); go('/'); };
  footer.innerHTML = `${esc(settings?.storeName || 'Store')}${settings?.supportPhone ? ` · Support: ${esc(settings.supportPhone)}` : ''}${settings?.storeAddress ? ` · ${esc(settings.storeAddress)}` : ''}`;
  document.title = settings?.storeName || 'Store';
}
function productCard(p, symbol) {
  return `<div class="card product">
    ${p.imageUrl ? `<img src="${esc(p.imageUrl)}" alt="${esc(p.name)}">` : `<div class="thumb">🛍️</div>`}
    <p><span class="badge">${esc(p.category)}</span> ${p.featured ? '<span class="badge warn">Featured</span>' : ''}</p>
    <h3><a data-nav href="/product/${p.id}">${esc(p.name)}</a></h3>
    <p class="muted">${esc(p.unitLabel)} ${p.rating ? `· ★ ${p.rating} (${p.reviewCount})` : ''}</p>
    <p class="price">${money(p.pricePaise, symbol)}${p.compareAtPaise ? `<span class="mrp">${money(p.compareAtPaise, symbol)}</span>` : ''}</p>
    <p class="muted">${p.stock > 0 ? `${p.stock} in stock` : 'Out of stock'}</p>
    <button data-add="${p.id}" ${p.stock ? '' : 'disabled'}>Add to cart</button></div>`;
}
function bindAddButtons(products) {
  document.querySelectorAll('[data-add]').forEach(btn => btn.onclick = () => {
    const p = products.find(x => x.id === Number(btn.dataset.add));
    const c = cart(); const line = c.find(x => x.productId === p.id);
    if (line) line.qty = Math.min(line.qty + 1, p.stock); else c.push({ productId: p.id, name: p.name, pricePaise: p.pricePaise, qty: 1 });
    saveCart(c); toast(`${p.name} added to cart`); renderChrome(storeCache?.settings);
  });
}
async function viewShop() {
  const store = await loadStore(true); renderChrome(store.settings);
  const params = new URLSearchParams(location.search);
  let q = params.get('q') || '', cat = params.get('cat') || '';
  const draw = () => {
    const list = store.products.filter(p => (!cat || p.category === cat) && (!q || `${p.name} ${p.category} ${p.description}`.toLowerCase().includes(q.toLowerCase())));
    app.innerHTML = `<section class="hero"><h1>${esc(store.settings.storeName)}</h1>
      <p class="muted">${esc(store.settings.tagline || 'Browse products and order online.')}</p></section>
      <div class="toolbar"><input id="search" placeholder="Search products…" value="${esc(q)}">
      <select id="cat"><option value="">All categories</option>${store.categories.map(c => `<option ${c === cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
      ${list.length ? `<div class="grid">${list.map(p => productCard(p, store.settings.currencySymbol)).join('')}</div>`
        : '<div class="card center"><h3>No products yet</h3><p class="muted">The store owner can add products from the Admin panel.</p></div>'}`;
    document.getElementById('search').oninput = (e) => { q = e.target.value; draw(); const el = document.getElementById('search'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); };
    document.getElementById('cat').onchange = (e) => { cat = e.target.value; draw(); };
    bindAddButtons(store.products);
  };
  draw();
}
async function viewProduct(id) {
  const data = await api(`/api/products/${id}`); renderChrome(data.settings);
  const p = data.product, symbol = data.settings.currencySymbol;
  app.innerHTML = `<p><a data-nav href="/">← Back to shop</a></p><div class="card">
    ${p.imageUrl ? `<img src="${esc(p.imageUrl)}" alt="${esc(p.name)}" style="max-width:420px;width:100%;border-radius:12px">` : '<div class="thumb" style="max-width:420px">🛍️</div>'}
    <h1>${esc(p.name)}</h1><p><span class="badge">${esc(p.category)}</span> <span class="muted">${esc(p.unitLabel)} ${p.sku ? '· SKU ' + esc(p.sku) : ''}</span></p>
    <p class="price">${money(p.pricePaise, symbol)}${p.compareAtPaise ? `<span class="mrp">${money(p.compareAtPaise, symbol)}</span>` : ''}</p>
    <p>${esc(p.description)}</p><p class="muted">${p.stock > 0 ? `${p.stock} in stock` : 'Out of stock'}</p>
    <button data-add="${p.id}" ${p.stock ? '' : 'disabled'}>Add to cart</button></div>
    <div class="card" style="margin-top:16px"><h2>Reviews ${p.rating ? `· ★ ${p.rating} (${p.reviewCount})` : ''}</h2>
    ${data.reviews.length ? data.reviews.map(r => `<p><strong>${esc(r.name)}</strong> ★${r.rating}<br>${esc(r.body)}</p>`).join('') : '<p class="muted">No reviews yet.</p>'}
    ${me ? `<form id="reviewForm"><label>Your rating<select name="rating"><option>5</option><option>4</option><option>3</option><option>2</option><option>1</option></select></label>
      <label>Review<textarea name="body" rows="3"></textarea></label><button>Submit review</button></form>`
      : '<p><a data-nav href="/login">Log in</a> to write a review.</p>'}</div>`;
  bindAddButtons([p]);
  const form = document.getElementById('reviewForm');
  if (form) form.onsubmit = async (e) => { e.preventDefault(); const f = new FormData(form);
    try { await post(`/api/products/${id}/reviews`, { rating: Number(f.get('rating')), body: f.get('body') }); toast('Review added'); render(); }
    catch (err) { toast(err.message); } };
}
function cartTotals(store) {
  const items = cart();
  const subtotal = items.reduce((s, i) => s + i.pricePaise * i.qty, 0);
  return { items, subtotal };
}
async function viewCart() {
  const store = await loadStore(); renderChrome(store.settings);
  const { items, subtotal } = cartTotals(store); const symbol = store.settings.currencySymbol;
  if (!items.length) { app.innerHTML = '<div class="card center"><h1>Your cart is empty</h1><p><a data-nav href="/">Continue shopping</a></p></div>'; return; }
  app.innerHTML = `<h1>Cart</h1><div class="card"><table><tr><th>Product</th><th>Price</th><th>Qty</th><th>Total</th><th></th></tr>
    ${items.map(i => `<tr><td>${esc(i.name)}</td><td>${money(i.pricePaise, symbol)}</td>
      <td><button class="secondary" data-dec="${i.productId}">−</button> ${i.qty} <button class="secondary" data-inc="${i.productId}">+</button></td>
      <td>${money(i.pricePaise * i.qty, symbol)}</td><td><button class="secondary" data-remove="${i.productId}">Remove</button></td></tr>`).join('')}
    </table><p class="price">Subtotal: ${money(subtotal, symbol)}</p>
    <p class="muted">Delivery and coupon are calculated at checkout. Free delivery above ${money(store.settings.freeDeliveryAbovePaise, symbol)}.</p>
    <a class="btn" data-nav href="/checkout">Go to checkout</a></div>`;
  const update = (fn) => { const c = cart(); fn(c); saveCart(c.filter(x => x.qty > 0)); render(); };
  document.querySelectorAll('[data-inc]').forEach(b => b.onclick = () => update(c => c.find(x => x.productId == b.dataset.inc).qty++));
  document.querySelectorAll('[data-dec]').forEach(b => b.onclick = () => update(c => c.find(x => x.productId == b.dataset.dec).qty--));
  document.querySelectorAll('[data-remove]').forEach(b => b.onclick = () => update(c => { const i = c.findIndex(x => x.productId == b.dataset.remove); c.splice(i, 1); }));
}
async function viewCheckout() {
  const store = await loadStore(true); renderChrome(store.settings);
  const { items, subtotal } = cartTotals(store); const symbol = store.settings.currencySymbol;
  if (!items.length) return go('/cart');
  app.innerHTML = `<h1>Checkout</h1><div class="card">
    ${items.map(i => `<p>${esc(i.name)} × ${i.qty} — <strong>${money(i.pricePaise * i.qty, symbol)}</strong></p>`).join('')}
    <p class="price">Subtotal: ${money(subtotal, symbol)}</p>
    <form id="checkoutForm">
      <div class="row"><div><label>Full name<input name="name" required value="${esc(me?.name || '')}"></label></div>
      <div><label>Phone<input name="phone" required value="${esc(me?.phone || '')}" placeholder="10-digit mobile"></label></div></div>
      <label>Email<input name="email" type="email" value="${esc(me?.email || '')}"></label>
      <label>Delivery address<textarea name="address" required rows="3"></textarea></label>
      <div class="row"><div><label>City<input name="city"></label></div><div><label>PIN code<input name="pincode"></label></div></div>
      <label>Coupon code (optional)<input name="couponCode" placeholder="e.g. DEMO10"></label>
      <label>Payment method<select name="paymentMethod">
        <option value="cod">Cash on delivery</option>
        <option value="upi">UPI ${store.settings.upiId ? `(${esc(store.settings.upiId)})` : ''} — store confirms manually</option>
        <option value="bank">Bank transfer — store confirms manually</option>
        ${store.razorpayConfigured ? '<option value="razorpay">Pay online (Razorpay)</option>' : ''}
      </select></label>
      ${store.razorpayConfigured ? '' : '<div class="notice">Online payment gateway is not connected on this store yet, so COD/UPI/bank transfer are confirmed manually by the store.</div>'}
      <div id="formError"></div>
      <button style="width:100%">Place order</button>
    </form></div>`;
  document.getElementById('checkoutForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const payload = { items: items.map(i => ({ productId: i.productId, qty: i.qty })),
      name: f.get('name'), phone: f.get('phone'), email: f.get('email'), address: f.get('address'),
      city: f.get('city'), pincode: f.get('pincode'), couponCode: f.get('couponCode'), paymentMethod: f.get('paymentMethod') };
    try {
      const result = await post('/api/orders', payload);
      saveCart([]);
      if (result.razorpay) await payWithRazorpay(result);
      else showOrderPlaced(result.order, symbol);
    } catch (err) { document.getElementById('formError').innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  };
}
function showOrderPlaced(order, symbol = '₹') {
  app.innerHTML = `<div class="card center"><h1>Order placed 🎉</h1>
    <p>Your order code is <strong>${esc(order.code)}</strong></p>
    <p>Total: <strong>${money(order.totalPaise, symbol)}</strong> · Payment: ${esc(order.paymentMethod.toUpperCase())} (${esc(order.paymentStatus)})</p>
    <p class="muted">Save the order code. Track it anytime with the code + your phone number.</p>
    <p><a class="btn" data-nav href="/track">Track order</a> <a class="btn secondary" data-nav href="/">Continue shopping</a></p></div>`;
  renderChrome(storeCache?.settings);
}
function payWithRazorpay(result) {
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = () => {
      const rzp = new window.Razorpay({
        key: result.razorpay.keyId, amount: result.razorpay.amountPaise, currency: 'INR',
        order_id: result.razorpay.razorpayOrderId, name: storeCache?.settings?.storeName || 'Store',
        handler: async (response) => {
          try {
            await post('/api/payments/razorpay/verify', { code: result.order.code, ...response });
            toast('Payment successful');
          } catch (err) { toast(err.message); }
          showOrderPlaced(result.order, storeCache?.settings?.currencySymbol);
          resolve();
        },
        modal: { ondismiss: () => { toast('Payment window closed. Order saved as payment pending.'); showOrderPlaced(result.order); resolve(); } }
      });
      rzp.open();
    };
    script.onerror = () => { toast('Could not load Razorpay checkout. Order saved as payment pending.'); showOrderPlaced(result.order); resolve(); };
    document.head.appendChild(script);
  });
}
function authForm(mode) {
  app.innerHTML = `<div class="card form"><h1>${mode === 'signup' ? 'Create account' : 'Log in'}</h1>
    <form id="authForm">
    ${mode === 'signup' ? '<label>Full name<input name="name" required></label><label>Phone<input name="phone"></label>' : ''}
    <label>Email<input name="email" type="email" required></label>
    <label>Password<input name="password" type="password" required minlength="8"></label>
    <div id="formError"></div><button style="width:100%">${mode === 'signup' ? 'Sign up' : 'Log in'}</button></form>
    <p class="muted">${mode === 'signup' ? 'Already have an account? <a data-nav href="/login">Log in</a>' : 'New here? <a data-nav href="/signup">Create an account</a>'}</p>
    <p class="muted">Store owner? Log in with the admin account created at setup, then open <strong>Admin</strong>. Courier? Log in with the account admin created for you.</p></div>`;
  document.getElementById('authForm').onsubmit = async (e) => {
    e.preventDefault(); const f = new FormData(e.target);
    try {
      const data = await post(mode === 'signup' ? '/api/auth/signup' : '/api/auth/login',
        { name: f.get('name'), phone: f.get('phone'), email: f.get('email'), password: f.get('password') });
      me = data.user; toast(`Welcome, ${me.name}`);
      go(me.role === 'admin' ? '/admin' : me.role === 'courier' ? '/courier' : '/orders');
    } catch (err) { document.getElementById('formError').innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  };
}
const FLOW = ['placed','confirmed','packed','picked_up','out_for_delivery','delivered'];
function orderCard(order, symbol = '₹', admin = false) {
  const idx = FLOW.indexOf(order.status);
  return `<div class="card" style="margin-bottom:14px">
    <div class="row"><div><strong>${esc(order.code)}</strong> <span class="badge">${esc(order.statusLabel)}</span>
    <span class="badge ${order.paymentStatus === 'paid' ? '' : 'warn'}">${esc(order.paymentMethod.toUpperCase())} · ${esc(order.paymentStatus)}</span></div>
    <div style="text-align:right"><strong>${money(order.totalPaise, symbol)}</strong><br><span class="muted">${new Date(order.createdAt).toLocaleString()}</span></div></div>
    ${idx >= 0 ? `<div class="steps">${FLOW.map((s, i) => `<div class="step ${i <= idx ? 'done' : ''}">${esc(s.replaceAll('_', ' '))}</div>`).join('')}</div>` : ''}
    <p>${order.items.map(i => `${esc(i.name)} × ${i.qty}`).join(', ')}</p>
    ${order.courier ? `<p class="muted">Courier: ${esc(order.courier.name)}${order.courier.phone ? ' · ' + esc(order.courier.phone) : ''}${order.awb ? ' · AWB ' + esc(order.awb) : ''}</p>` : ''}
    ${admin && order.customerName ? `<p class="muted">${esc(order.customerName)} · ${esc(order.customerPhone)} · ${esc(order.address)} ${esc(order.city)} ${esc(order.pincode)}</p>` : ''}
    <ul class="timeline">${order.events.map(ev => `<li><strong>${esc(ev.message)}</strong><br><span class="muted">${new Date(ev.createdAt).toLocaleString()}</span></li>`).join('')}</ul>
  </div>`;
}
async function viewMyOrders() {
  const store = await loadStore(); renderChrome(store.settings);
  if (!me) { app.innerHTML = '<div class="card center"><h1>Please log in</h1><p><a class="btn" data-nav href="/login">Log in</a></p></div>'; return; }
  const data = await api('/api/my/orders');
  app.innerHTML = `<h1>My orders</h1>${data.orders.length ? data.orders.map(o => orderCard(o, store.settings.currencySymbol)).join('') : '<div class="card center">No orders yet. <a data-nav href="/">Start shopping</a></div>'}`;
}
async function viewTrack() {
  const store = await loadStore(); renderChrome(store.settings);
  app.innerHTML = `<div class="card form"><h1>Track your order</h1>
    <form id="trackForm"><label>Order code<input name="code" required placeholder="ORD-XXXXXXXX"></label>
    <label>Phone number used at checkout<input name="phone" required></label>
    <div id="formError"></div><button style="width:100%">Track</button></form></div><div id="trackResult"></div>`;
  document.getElementById('trackForm').onsubmit = async (e) => {
    e.preventDefault(); const f = new FormData(e.target);
    try {
      const data = await api(`/api/track?code=${encodeURIComponent(f.get('code'))}&phone=${encodeURIComponent(f.get('phone'))}`);
      document.getElementById('trackResult').innerHTML = orderCard(data.order, store.settings.currencySymbol);
    } catch (err) { document.getElementById('formError').innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  };
}
async function viewAdmin() {
  const store = await loadStore(true); renderChrome(store.settings);
  if (!me) { app.innerHTML = '<div class="card center"><h1>Admin login required</h1><p class="muted">Log in with the admin account created during setup.</p><p><a class="btn" data-nav href="/login">Log in</a></p></div>'; return; }
  if (me.role !== 'admin') { app.innerHTML = `<div class="card center"><h1>Admins only</h1><p class="muted">You are logged in as ${esc(me.role)}. The server also blocks admin APIs for non-admin accounts.</p></div>`; return; }
  const symbol = store.settings.currencySymbol;
  let tab = new URLSearchParams(location.search).get('tab') || 'dashboard';
  const tabs = ['dashboard','orders','products','couriers','coupons','customers','settings'];
  app.innerHTML = `<h1>Admin panel</h1><div class="tabs">${tabs.map(t => `<button data-tab="${t}" class="${t === tab ? 'active' : ''}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div><div id="adminBody"><p class="muted">Loading…</p></div>`;
  document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => go(`/admin?tab=${b.dataset.tab}`));
  const body = document.getElementById('adminBody');
  try {
    if (tab === 'dashboard') {
      const d = await api('/api/admin/dashboard');
      body.innerHTML = `<div class="stats">
        ${[['Revenue', money(d.revenuePaise, symbol)],['Collected', money(d.collectedPaise, symbol)],['Pending payment', money(d.pendingPaymentPaise, symbol)],
           ['Orders', d.totalOrders],['Products', d.productCount],['Customers', d.customerCount],['Couriers', d.courierCount]]
          .map(([k, v]) => `<div class="card"><div class="muted">${k}</div><div class="stat">${v}</div></div>`).join('')}</div>
        <div class="card" style="margin-top:14px"><h3>Integrations</h3>
        <p>Razorpay online payments: <strong>${d.integrations.razorpayConfigured ? 'Configured' : 'Not configured — add RAZORPAY_KEY_ID/SECRET to enable'}</strong></p>
        <p>Shiprocket tracking webhook: <strong>${d.integrations.shiprocketWebhookConfigured ? 'Configured' : 'Not configured — add SHIPROCKET_WEBHOOK_SECRET to enable'}</strong></p></div>
        <div class="card" style="margin-top:14px"><h3>Orders by status</h3>${d.statusCounts.map(s => `<p>${esc(s.label)}: <strong>${s.count}</strong></p>`).join('')}
        <h3>Last 7 days</h3>${d.salesByDay.map(s => `<p>${s.day}: ${s.orders} orders · ${money(s.totalPaise, symbol)}</p>`).join('')}
        <h3>Low stock</h3>${d.lowStock.length ? d.lowStock.map(p => `<p>${esc(p.name)} — ${p.stock} left</p>`).join('') : '<p class="muted">Nothing low.</p>'}
        <h3>Top products</h3>${d.topProducts.length ? d.topProducts.map(p => `<p>${esc(p.name)} — ${p.qty} sold · ${money(p.revenuePaise, symbol)}</p>`).join('') : '<p class="muted">No sales yet.</p>'}</div>
        <h3>Recent orders</h3>${d.recentOrders.map(o => orderCard(o, symbol, true)).join('') || '<p class="muted">No orders yet.</p>'}`;
    }
    if (tab === 'products') {
      const { products } = await api('/api/admin/products');
      body.innerHTML = `<div class="card"><h3 id="productFormTitle">Add product</h3><form id="productForm">
        <input type="hidden" name="id">
        <div class="row"><div><label>Name<input name="name" required></label></div><div><label>Category<input name="category" value="General"></label></div></div>
        <div class="row"><div><label>Price ₹<input name="price" type="number" step="0.01" min="0" required></label></div>
        <div><label>MRP ₹ (optional)<input name="compareAt" type="number" step="0.01" min="0"></label></div>
        <div><label>Stock<input name="stock" type="number" min="0" value="0"></label></div></div>
        <div class="row"><div><label>Unit (5 kg, 1 pc…)<input name="unitLabel"></label></div><div><label>SKU<input name="sku"></label></div></div>
        <label>Description<textarea name="description" rows="3"></textarea></label>
        <label>Image URL<input name="imageUrl" placeholder="https://… (or upload below)"></label>
        <label>Or upload photo<input name="photo" type="file" accept="image/*"></label>
        <label><input type="checkbox" name="active" checked style="width:auto"> Active (visible in store)</label>
        <label><input type="checkbox" name="featured" style="width:auto"> Featured</label>
        <div id="formError"></div><button>Save product</button> <button type="button" class="secondary" id="resetProduct">Clear</button></form></div>
        <div class="card" style="margin-top:14px;overflow-x:auto"><table><tr><th>Product</th><th>Price</th><th>Stock</th><th>Status</th><th></th></tr>
        ${products.map(p => `<tr><td><strong>${esc(p.name)}</strong><br><span class="muted">${esc(p.category)} ${esc(p.sku)}</span></td>
          <td>${money(p.pricePaise, symbol)}</td><td>${p.stock}</td><td>${p.active ? 'Active' : 'Hidden'}${p.featured ? ' · Featured' : ''}</td>
          <td><button class="secondary" data-edit-product="${p.id}">Edit</button> <button class="danger" data-delete-product="${p.id}">Delete</button></td></tr>`).join('')}
        </table></div>`;
      const form = document.getElementById('productForm');
      document.getElementById('resetProduct').onclick = () => { form.reset(); form.id.value = ''; form.active.checked = true; };
      document.querySelectorAll('[data-edit-product]').forEach(b => b.onclick = () => {
        const p = products.find(x => x.id == b.dataset.editProduct);
        form.id.value = p.id; form.name.value = p.name; form.category.value = p.category;
        form.price.value = paiseToRupees(p.pricePaise); form.compareAt.value = p.compareAtPaise ? paiseToRupees(p.compareAtPaise) : '';
        form.stock.value = p.stock; form.unitLabel.value = p.unitLabel; form.sku.value = p.sku;
        form.description.value = p.description; form.imageUrl.value = p.imageUrl.startsWith('http') ? p.imageUrl : '';
        form.active.checked = p.active; form.featured.checked = p.featured;
        document.getElementById('productFormTitle').textContent = `Edit: ${p.name}`; window.scrollTo({ top: 0, behavior: 'smooth' });
      });
      document.querySelectorAll('[data-delete-product]').forEach(b => b.onclick = async () => {
        if (!confirm('Delete/hide this product?')) return;
        await del(`/api/admin/products/${b.dataset.deleteProduct}`); toast('Product removed'); render();
      });
      form.onsubmit = async (e) => {
        e.preventDefault(); const f = new FormData(form);
        let imageUrl = f.get('imageUrl');
        const photo = form.photo.files[0];
        if (photo) imageUrl = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(photo); });
        const payload = { name: f.get('name'), category: f.get('category'), pricePaise: rupeesToPaise(f.get('price')),
          compareAtPaise: f.get('compareAt') ? rupeesToPaise(f.get('compareAt')) : null, stock: Number(f.get('stock')),
          unitLabel: f.get('unitLabel'), sku: f.get('sku'), description: f.get('description'), imageUrl,
          active: form.active.checked, featured: form.featured.checked };
        try {
          if (f.get('id')) await put(`/api/admin/products/${f.get('id')}`, payload); else await post('/api/admin/products', payload);
          toast('Product saved'); storeCache = null; render();
        } catch (err) { document.getElementById('formError').innerHTML = `<div class="error">${esc(err.message)}</div>`; }
      };
    }
    if (tab === 'orders') {
      const [{ orders }, { couriers }] = await Promise.all([api('/api/admin/orders'), api('/api/admin/couriers')]);
      const statuses = ['placed','confirmed','packed','picked_up','shipped','out_for_delivery','delivered','failed','cancelled','returned'];
      body.innerHTML = orders.length ? orders.map(o => `<div>${orderCard(o, symbol, true)}
        <div class="card" style="margin:-6px 0 18px"><div class="row">
          <div><label>Status<select id="status-${o.id}">${statuses.map(s => `<option value="${s}" ${s === o.status ? 'selected' : ''}>${s.replaceAll('_', ' ')}</option>`).join('')}</select></label></div>
          <div><label>Payment<select id="pay-${o.id}">${['pending','paid','refunded','failed'].map(s => `<option ${s === o.paymentStatus ? 'selected' : ''}>${s}</option>`).join('')}</select></label></div>
          <div><label>Courier<select id="courier-${o.id}"><option value="">— none —</option>${couriers.map(c => `<option value="${c.id}" ${o.courier?.id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label></div>
          <div><label>AWB / tracking no.<input id="awb-${o.id}" value="${esc(o.awb)}"></label></div></div>
          <label>Tracking note for customer<input id="note-${o.id}" placeholder="e.g. Reached local hub"></label>
          <button data-save-order="${o.id}">Save order update</button></div></div>`).join('')
        : '<div class="card center">No orders yet.</div>';
      document.querySelectorAll('[data-save-order]').forEach(b => b.onclick = async () => {
        const id = b.dataset.saveOrder;
        try {
          await patch(`/api/admin/orders/${id}`, { status: document.getElementById(`status-${id}`).value,
            paymentStatus: document.getElementById(`pay-${id}`).value,
            courierId: document.getElementById(`courier-${id}`).value || null,
            awb: document.getElementById(`awb-${id}`).value, trackingNote: document.getElementById(`note-${id}`).value });
          toast('Order updated — customer tracking updated too'); render();
        } catch (err) { toast(err.message); }
      });
    }
    if (tab === 'couriers') {
      const { couriers } = await api('/api/admin/couriers');
      body.innerHTML = `<div class="card"><h3>Add courier</h3><form id="courierForm">
        <div class="row"><div><label>Name<input name="name" required></label></div><div><label>Phone<input name="phone"></label></div></div>
        <div class="row"><div><label>Area<input name="area"></label></div><div><label>Vehicle<input name="vehicle"></label></div></div>
        <label>Notes<input name="notes"></label>
        <div class="notice">To give this courier a login for the Courier panel, set an email + password below and share them with the courier.</div>
        <div class="row"><div><label>Courier login email<input name="accountEmail" type="email"></label></div>
        <div><label>Courier login password<input name="accountPassword" type="password" minlength="8"></label></div></div>
        <div id="formError"></div><button>Save courier</button></form></div>
        <div class="card" style="margin-top:14px;overflow-x:auto"><table><tr><th>Courier</th><th>Login</th><th>Active deliveries</th><th>Delivered</th><th></th></tr>
        ${couriers.map(c => `<tr><td><strong>${esc(c.name)}</strong><br><span class="muted">${esc(c.phone)} ${esc(c.area)} ${esc(c.vehicle)}${c.active ? '' : ' · inactive'}</span></td>
          <td>${esc(c.accountEmail || '— no login —')}</td><td>${c.activeDeliveries}</td><td>${c.completedDeliveries}</td>
          <td><button class="danger" data-delete-courier="${c.id}">Remove</button></td></tr>`).join('')}</table></div>`;
      document.getElementById('courierForm').onsubmit = async (e) => {
        e.preventDefault(); const f = new FormData(e.target);
        try { await post('/api/admin/couriers', Object.fromEntries(f.entries())); toast('Courier saved'); render(); }
        catch (err) { document.getElementById('formError').innerHTML = `<div class="error">${esc(err.message)}</div>`; }
      };
      document.querySelectorAll('[data-delete-courier]').forEach(b => b.onclick = async () => {
        if (!confirm('Remove/deactivate this courier?')) return;
        await del(`/api/admin/couriers/${b.dataset.deleteCourier}`); toast('Courier removed'); render();
      });
    }
    if (tab === 'coupons') {
      const { coupons } = await api('/api/admin/coupons');
      body.innerHTML = `<div class="card"><h3>Add coupon</h3><form id="couponForm">
        <div class="row"><div><label>Code<input name="code" required placeholder="SAVE10"></label></div>
        <div><label>Type<select name="kind"><option value="percent">Percent %</option><option value="flat">Flat ₹</option></select></label></div>
        <div><label>Value<input name="value" type="number" step="0.01" min="0" required></label></div></div>
        <div class="row"><div><label>Minimum subtotal ₹<input name="minSubtotal" type="number" step="0.01" value="0"></label></div>
        <div><label>Max discount ₹ (optional)<input name="maxDiscount" type="number" step="0.01"></label></div>
        <div><label>Expiry date<input name="expiresAt" type="date"></label></div></div>
        <div id="formError"></div><button>Save coupon</button></form></div>
        <div class="card" style="margin-top:14px;overflow-x:auto"><table><tr><th>Code</th><th>Discount</th><th>Used</th><th>Status</th><th></th></tr>
        ${coupons.map(c => `<tr><td><strong>${esc(c.code)}</strong></td>
          <td>${c.kind === 'percent' ? c.value + '%' : money(c.value, symbol)}${c.maxDiscountPaise ? ' up to ' + money(c.maxDiscountPaise, symbol) : ''} · min ${money(c.minSubtotalPaise, symbol)}</td>
          <td>${c.usedCount}${c.usageLimit ? '/' + c.usageLimit : ''}</td><td>${c.active ? 'Active' : 'Inactive'}${c.expiresAt ? ' · till ' + esc(c.expiresAt) : ''}</td>
          <td><button class="danger" data-delete-coupon="${c.id}">Delete</button></td></tr>`).join('')}</table></div>`;
      document.getElementById('couponForm').onsubmit = async (e) => {
        e.preventDefault(); const f = new FormData(e.target);
        const kind = f.get('kind');
        try {
          await post('/api/admin/coupons', { code: f.get('code'), kind,
            value: kind === 'percent' ? Math.round(Number(f.get('value'))) : rupeesToPaise(f.get('value')),
            minSubtotalPaise: rupeesToPaise(f.get('minSubtotal')),
            maxDiscountPaise: f.get('maxDiscount') ? rupeesToPaise(f.get('maxDiscount')) : null,
            expiresAt: f.get('expiresAt') || null, active: true });
          toast('Coupon saved'); render();
        } catch (err) { document.getElementById('formError').innerHTML = `<div class="error">${esc(err.message)}</div>`; }
      };
      document.querySelectorAll('[data-delete-coupon]').forEach(b => b.onclick = async () => {
        await del(`/api/admin/coupons/${b.dataset.deleteCoupon}`); toast('Coupon deleted'); render();
      });
    }
    if (tab === 'customers') {
      const { customers } = await api('/api/admin/customers');
      body.innerHTML = `<div class="card" style="overflow-x:auto"><table><tr><th>Customer</th><th>Phone</th><th>Orders</th><th>Total spend</th><th>Joined</th></tr>
        ${customers.map(c => `<tr><td><strong>${esc(c.name)}</strong><br><span class="muted">${esc(c.email)}</span></td><td>${esc(c.phone)}</td>
        <td>${c.orderCount}</td><td>${money(c.totalSpendPaise, symbol)}</td><td>${new Date(c.createdAt).toLocaleDateString()}</td></tr>`).join('')}
        </table>${customers.length ? '' : '<p class="muted">No customer accounts yet. Customers appear here after sign-up.</p>'}</div>`;
    }
    if (tab === 'settings') {
      const { settings } = await api('/api/admin/settings');
      body.innerHTML = `<div class="card"><h3>Store settings</h3><form id="settingsForm">
        <label>Store name<input name="storeName" required value="${esc(settings.storeName)}"></label>
        <label>Tagline<input name="tagline" value="${esc(settings.tagline)}"></label>
        <label>Announcement bar<input name="announcement" value="${esc(settings.announcement)}"></label>
        <div class="row"><div><label>Delivery fee ₹<input name="deliveryFee" type="number" step="0.01" min="0" value="${paiseToRupees(settings.deliveryFeePaise)}"></label></div>
        <div><label>Free delivery above ₹<input name="freeAbove" type="number" step="0.01" min="0" value="${paiseToRupees(settings.freeDeliveryAbovePaise)}"></label></div>
        <div><label>Currency symbol<input name="currencySymbol" value="${esc(settings.currencySymbol)}"></label></div></div>
        <div class="row"><div><label>UPI ID<input name="upiId" value="${esc(settings.upiId)}"></label></div>
        <div><label>Support phone<input name="supportPhone" value="${esc(settings.supportPhone)}"></label></div></div>
        <label>Store address<input name="storeAddress" value="${esc(settings.storeAddress)}"></label>
        <div id="formError"></div><button>Save settings</button></form></div>`;
      document.getElementById('settingsForm').onsubmit = async (e) => {
        e.preventDefault(); const f = new FormData(e.target);
        try {
          await put('/api/admin/settings', { storeName: f.get('storeName'), tagline: f.get('tagline'), announcement: f.get('announcement'),
            deliveryFeePaise: rupeesToPaise(f.get('deliveryFee')), freeDeliveryAbovePaise: rupeesToPaise(f.get('freeAbove')),
            currencySymbol: f.get('currencySymbol'), upiId: f.get('upiId'), supportPhone: f.get('supportPhone'), storeAddress: f.get('storeAddress') });
          toast('Settings saved'); storeCache = null; render();
        } catch (err) { document.getElementById('formError').innerHTML = `<div class="error">${esc(err.message)}</div>`; }
      };
    }
  } catch (err) { body.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
}
async function viewCourier() {
  const store = await loadStore(); renderChrome(store.settings);
  if (!me) { app.innerHTML = '<div class="card center"><h1>Courier login required</h1><p class="muted">Log in with the courier account admin created for you.</p><p><a class="btn" data-nav href="/login">Log in</a></p></div>'; return; }
  if (me.role !== 'courier') { app.innerHTML = `<div class="card center"><h1>Couriers only</h1><p class="muted">You are logged in as ${esc(me.role)}.</p></div>`; return; }
  try {
    const data = await api('/api/courier/deliveries');
    app.innerHTML = `<h1>My deliveries</h1><p class="muted">${esc(data.courier.name)} · ${esc(data.courier.area)} · ${esc(data.courier.vehicle)}</p>
      ${data.deliveries.length ? data.deliveries.map(o => `<div>${orderCard(o, store.settings.currencySymbol, true)}
        <div class="card" style="margin:-6px 0 18px"><div class="row">
        ${[['picked_up','Picked up'],['out_for_delivery','Out for delivery'],['delivered','Delivered'],['failed','Delivery failed']]
          .map(([s, label]) => `<button class="${o.status === s ? '' : 'secondary'}" data-courier-status="${s}" data-order="${o.id}">${label}</button>`).join('')}
        </div></div></div>`).join('') : '<div class="card center">No deliveries assigned yet.</div>'}`;
    document.querySelectorAll('[data-courier-status]').forEach(b => b.onclick = async () => {
      try {
        await patch(`/api/courier/orders/${b.dataset.order}/status`, { status: b.dataset.courierStatus });
        toast('Status updated — customer tracking updated too'); render();
      } catch (err) { toast(err.message); }
    });
  } catch (err) { app.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
}
async function render() {
  await loadMe();
  const path = location.pathname;
  try {
    if (path === '/') return viewShop();
    if (path.startsWith('/product/')) return viewProduct(path.split('/')[2]);
    if (path === '/cart') return viewCart();
    if (path === '/checkout') return viewCheckout();
    if (path === '/signup') { const s = await loadStore(); renderChrome(s.settings); return authForm('signup'); }
    if (path === '/login') { const s = await loadStore(); renderChrome(s.settings); return authForm('login'); }
    if (path === '/orders') return viewMyOrders();
    if (path === '/track') return viewTrack();
    if (path === '/admin') return viewAdmin();
    if (path === '/courier') return viewCourier();
    app.innerHTML = '<div class="card center"><h1>Page not found</h1><p><a data-nav href="/">Go to shop</a></p></div>';
  } catch (err) {
    app.innerHTML = `<div class="error">${esc(err.message)}</div>`;
  }
}
render();
