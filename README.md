# Ecommerce Store — Public / Deployable Version

A complete ecommerce store you can host on the public internet: customers sign up and
order, you (admin) manage everything from a protected admin panel, and couriers log in
to update deliveries. Customer tracking updates live from admin/courier status changes.

**Tech:** Node.js 24 (works on 22.5+), **zero npm dependencies**, built-in SQLite
database file. No build step. Runs with `npm start` or Docker.

---

## How it works — the 3 roles

| Role | Where | What they can do |
|---|---|---|
| **Customer** | `/` shop, `/signup`, `/login`, `/orders`, `/track` | Browse/search products, cart, coupons, checkout, see their order history, track by order code + phone, write reviews |
| **Admin (you)** | `/admin` (login required) | Dashboard (sales, orders, low stock), products + stock + photos, orders (status, payment, courier assignment, AWB), couriers + courier login accounts, coupons, customers, store settings |
| **Courier** | `/courier` (login required) | See only deliveries assigned to them; mark picked up / out for delivery / delivered / failed — the customer tracking page updates immediately |

Security is enforced **on the server for every API request**, not just by hiding buttons:
unauthenticated admin calls get `401`, customer/courier accounts calling admin APIs get
`403`, passwords are scrypt-hashed, sessions are server-side with hashed tokens in
httpOnly SameSite cookies, login attempts are rate-limited, all SQL is parameterized,
and security headers + request-size limits are set.

### Honest limits (nothing fake)

- **Online payments:** Razorpay order creation, checkout, signature verification, and the
  payment webhook are implemented, but they only work after you add **your** Razorpay
  keys (see below). They have **not** been live-tested without a real Razorpay account.
  Without keys, checkout offers COD / UPI / bank transfer, which you confirm manually in
  Admin → Orders (mark payment as paid). Choosing online payment without keys returns a
  clear "not configured" error — never a fake success.
- **Courier company tracking:** A Shiprocket status webhook receiver is implemented
  (secret-checked) and admin can store an AWB number per order, but creating shipments
  in Shiprocket/Delhivery needs your courier account; that part is not live-tested.
  Your own couriers' status updates (Courier panel) work fully out of the box.
- **Phone OTP login:** Not included — it needs a paid SMS provider (e.g. MSG91, Twilio).
  Email + password sign-up works out of the box.
- **Database scale:** SQLite in one file is perfect for a single store on one server.
  The database file **must live on a persistent disk/volume** (see deployment). If you
  outgrow one server, migrate to Postgres — the schema in `src/db.js` maps directly.

---

## Run it locally (2 minutes)

Requires Node.js 22.5+ (24 recommended). No `npm install` needed (zero dependencies).

```bash
cp .env.example .env
# Edit .env: set ADMIN_EMAIL and a strong ADMIN_PASSWORD (min 10 characters).
# For a demo catalogue, also set SEED_DEMO=true
npm start
```

Open http://localhost:3000 — shop at `/`, sign up at `/signup`, log in as admin and
open `/admin`. The admin account is created automatically on first start from `.env`.
There is **no default admin password** anywhere in this code.

Run the end-to-end test suite (starts its own throwaway server + database):

```bash
npm test
```

Create/reset an admin later without env vars:

```bash
npm run create-admin -- you@example.com 'a-strong-password' 'Your Name'
```

## First-run checklist

1. Log in as admin → **Admin → Settings**: store name, tagline, delivery fee,
   free-delivery threshold, your UPI ID, support phone, announcement.
2. **Admin → Products**: add your real products (photo upload or image URL, price,
   MRP, stock, category). If you seeded the demo, delete/hide the demo products first.
3. **Admin → Couriers**: add each courier. To give them a login, set their email +
   password in the same form and share those credentials with them.
4. **Admin → Coupons**: create offers (percent or flat, minimum order, max discount,
   expiry) — or delete the demo `DEMO10`.
5. Place a test order as a customer, assign the courier in Admin → Orders, update
   status from the Courier panel, and watch `/track` update.

## Deploy to the public internet

You need: a server/host, a domain, and HTTPS. Two common ways:

### Option A — Docker on a VPS (recommended, full control)

On any small VPS (Hetzner, DigitalOcean, AWS Lightsail, Contabo…):

```bash
# 1. Install Docker, copy this folder to the server, then:
cp .env.example .env   # set ADMIN_EMAIL / ADMIN_PASSWORD / SEED_DEMO=false
docker compose up -d --build
```

The app listens on port 3000 and the database lives in the `store-data` Docker volume,
so it survives restarts and rebuilds. Then put HTTPS in front of it, e.g. with Caddy
(automatic certificates) pointing your domain to `localhost:3000`:

```text
yourstore.example.com {
    reverse_proxy localhost:3000
}
```

or Nginx + Certbot. Point your domain's DNS A record at the VPS first.

### Option B — PaaS (Render, Railway, Fly.io, etc.)

- Build/start command: `npm start` (or use the included `Dockerfile`).
- Set the environment variables below in the platform dashboard.
- **Critical:** attach a **persistent disk/volume** and set `DB_PATH` inside it
  (e.g. `/data/store.db`). Without a persistent disk, many PaaS filesystems reset on
  every deploy and your products/orders/accounts would be wiped.
- The platform provides HTTPS and a domain; add your custom domain in its settings.

## Environment variables

See `.env.example` for the annotated list. Summary:

| Variable | Purpose |
|---|---|
| `PORT`, `HOST` | Listen address (default `3000`, `0.0.0.0`) |
| `NODE_ENV=production` | Enables HSTS header |
| `DB_PATH` | SQLite file path — **must be on persistent storage in production** |
| `COOKIE_SECURE` | `true` to force Secure cookies (auto-set behind HTTPS proxies) |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | First admin, created on first start only |
| `SEED_DEMO=true` | Seed demo store (only when catalogue is empty); leave off for real store |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Enable Razorpay online payments |
| `RAZORPAY_WEBHOOK_SECRET` | Verify Razorpay payment webhooks |
| `SHIPROCKET_WEBHOOK_SECRET` | Verify Shiprocket tracking webhooks (`x-api-key` header) |

## Connect Razorpay (online payments)

1. Create a Razorpay account, complete KYC, get **live** Key ID + Key Secret
   (Dashboard → Settings → API Keys). Test keys work for testing first.
2. Set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` in `.env` / platform env, restart.
   "Pay online (Razorpay)" now appears at checkout automatically.
3. In Razorpay Dashboard → Webhooks, add `https://your-domain/api/webhooks/razorpay`,
   subscribe to `payment.captured`, set a webhook secret, and put the same value in
   `RAZORPAY_WEBHOOK_SECRET`. This marks orders paid even if the customer's browser
   closes mid-payment.
4. Test with Razorpay test keys + a test card/UPI before going live. Payments settle to
   your bank via Razorpay; the app never sees card details.

## Connect Shiprocket (courier company tracking)

1. Create shipments in your Shiprocket account as usual and paste the AWB number into
   Admin → Orders for that order (or automate AWB creation later with their API).
2. Set `SHIPROCKET_WEBHOOK_SECRET` to a long random value, restart, and configure
   Shiprocket's webhook to POST status updates to
   `https://your-domain/api/webhooks/shiprocket` with that value in the `x-api-key`
   header. Status changes (picked up, in transit, out for delivery, delivered, RTO…)
   then appear on the customer's tracking page automatically.
3. Without this, tracking still works via your own couriers' panel updates and manual
   admin status changes.

## Backups

Your entire store (products, orders, accounts, settings) is the single SQLite file at
`DB_PATH`. Back it up by copying that file regularly (stop the app or use
`sqlite3 store.db ".backup backup.db"` for a consistent copy while running). With
Docker, back up the `store-data` volume. Test restoring once before you rely on it.

## Security checklist before launch

- [ ] HTTPS on your domain (Caddy/Nginx/PaaS) — never run logins over plain HTTP publicly
- [ ] Strong, unique `ADMIN_PASSWORD`; change it if it was ever shared
- [ ] `SEED_DEMO=false` and demo products/coupon/courier removed
- [ ] Database on a persistent volume + automated backups of the DB file
- [ ] Real UPI ID / support phone in Admin → Settings (remove demo values)
- [ ] Razorpay live keys only in server env vars, never in code or git; `.env` not committed
- [ ] Keep Node updated; this app has zero npm dependencies to patch

## Project structure

```text
server.js              HTTP server + all APIs (auth, store, admin, courier, webhooks)
src/db.js              SQLite schema, password hashing, admin bootstrap, demo seed
public/index.html      App shell (all routes)
public/app.js          Storefront, account, admin panel, courier panel UI
public/styles.css      Styles
scripts/create-admin.js  Create/reset admin from CLI
test/smoke.mjs         End-to-end test (npm test)
Dockerfile, docker-compose.yml
.env.example           Annotated configuration template
data/store.db          Your database (created on first run; keep it backed up)
```
