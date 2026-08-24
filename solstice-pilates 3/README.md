# Solstice Pilates & Movement

A complete, working booking + shop + admin system for a boutique studio. This is a real Node.js application with a real database — not a static mockup. Every flow below is fully functional out of the box, and the core business logic is covered by an automated test suite.

## What actually works right now

- **Class booking with real capacity limits.** Seats shown on the site are live counts from the database. Booking a full class is rejected (HTTP 409), enforced inside a database transaction, so two people booking the last seat at the same instant can't both succeed.
- **A waitlist for full classes.** When a class is full, guests can join a waitlist instead of booking. If someone cancels, the longest-waiting person is automatically promoted into a real booking and emailed — no admin action needed.
- **Guest self-service booking management.** Every confirmation includes a private "manage booking" link (no login required) where a guest can view their booking or cancel it themselves. Cancelling automatically triggers waitlist promotion if anyone's waiting.
- **Add-to-calendar.** Every booking confirmation includes a one-click `.ics` download that works with Apple Calendar, Google Calendar, and Outlook.
- **A shop with real checkout.** Adding items, checking stock, and computing the order total all happen server-side — a tampered request that tries to send a fake price is ignored; the server always uses its own price.
- **Payments in TEST MODE by default.** With no Stripe account configured, checkout still runs end to end using a simulated "test card" screen, so you can demo or develop the entire purchase flow today. Flipping to **real Stripe payments** requires no code changes — see "Going live" below.
- **A contact form that saves to the database**, not a mailto link.
- **An admin dashboard** (`/admin.html`) with at-a-glance stat cards (today's bookings, 7-day revenue, low stock, waitlist size, stale pending orders), plus full tables of bookings, waitlist entries, orders, contact messages, and stock levels — all protected by a token. Bookings and orders can be exported to CSV in one click.
- **Rate limiting** on every public write endpoint (bookings, waitlist, checkout, contact form) to absorb bursts and block abuse, without needing any external service.
- **Email confirmations** — logged to `mail.log` in test mode; swap in a real provider (see below) to actually send them.
- **An automated test suite** (`npm test`) covering capacity enforcement, price/stock tampering resistance, payment idempotency, waitlist promotion, calendar downloads, self-cancellation, and rate limiting — 11 tests, all passing.

## Running it

```
npm install
npm start
```

Then open `http://localhost:3000`. The database (`data.sqlite`) is created and seeded automatically on first run — upcoming classes and shop products are pre-populated so there's something to click on immediately.

On first start with no `ADMIN_TOKEN` set, one is generated and printed to the console. Copy it and use it to sign in at `/admin.html`. To keep the same token across restarts, copy `.env.example` to `.env` and set `ADMIN_TOKEN` yourself.

## Running the tests

```
npm test
```

This runs an 11-test automated suite against a fresh in-memory database (no effect on your real `data.sqlite`), covering the capacity, tampering, idempotency, waitlist, calendar, cancellation, and rate-limiting behavior described above.

## Running with Docker

A `Dockerfile` and `docker-compose.yml` are included for containerized deployment:

```
docker compose up --build
```

The database lives in a named volume (`solstice_data`) so bookings and orders survive container restarts and image rebuilds. Set `ADMIN_TOKEN`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and `RESEND_API_KEY` in your shell environment or a `.env` file before running — `docker-compose.yml` passes them through automatically.

## Going live

Everything below is optional — the app runs completely without it, in test mode.

**Real payments (Stripe):** create a free Stripe account, grab your secret key from the dashboard, and set `STRIPE_SECRET_KEY` in `.env`. For payment confirmations to update orders automatically, also set up a webhook pointed at `/api/webhooks/stripe` for the `checkout.session.completed` event, and put its signing secret in `STRIPE_WEBHOOK_SECRET`. No other code changes are needed — `src/payments.js` automatically switches from simulated to real Stripe Checkout the moment a key is present.

**Real email:** the app currently logs every email it would send to `mail.log`. To send for real, sign up for an email API provider (Resend, SendGrid, and Postmark all work similarly), set its API key as `RESEND_API_KEY` in `.env`, and uncomment the real send call in `src/mailer.js` — it's a two-line change, clearly marked in the file.

**Hosting:** this is a standard Node.js + Express app, so it deploys to almost any Node host — Render, Railway, Fly.io, or a plain VPS all work, or use the included Docker setup on any host that runs containers. Point the host at `npm start` (or `docker compose up`), set your `.env` values in its dashboard/secrets, and you're live. The SQLite database is a single file (`data.sqlite`); make sure your host's disk persists between deploys, or move to a hosted Postgres/MySQL database for anything beyond a single small studio (ask if you want help with that migration — the query layer is isolated in `src/db.js` and the route files, so it's a contained change).

**A real domain:** point your domain's DNS at whichever host you choose; most hosts above walk you through this in a few minutes.

## Project structure

```
server.js               — app entry point, wires up routes + Stripe webhook
src/db.js                — database schema + seed data (bookings, waitlist, orders, products, messages)
src/payments.js           — Stripe integration with automatic test-mode fallback
src/mailer.js             — email sending with automatic test-mode fallback
src/rateLimit.js          — dependency-free rate limiter used across public write routes
src/routes/               — one file per resource (classes, bookings, products, orders, contact, admin)
public/                   — the actual website (plain HTML/CSS/JS, no build step)
public/cancel-booking.html — guest self-service booking lookup/cancel page
test/app.test.js          — automated test suite (node's built-in test runner, no extra dependencies)
Dockerfile, docker-compose.yml — containerized deployment
```

## Honest limitations

- SQLite is genuinely fine for a single studio's real-world traffic, but if this ever needs to run across multiple servers at once, move to a hosted database first.
- There's no password reset / multi-user admin accounts — it's a single shared token, appropriate for a small team.
- The rate limiter is in-memory and per-process, so it resets on restart and won't coordinate across multiple server instances behind a load balancer — fine for one instance, worth swapping for a shared store (e.g. Redis) if you ever scale horizontally.
- Test coverage focuses on the business-critical paths (capacity, payments, waitlist, cancellation); it isn't exhaustive UI coverage, and ongoing changes should extend it.
