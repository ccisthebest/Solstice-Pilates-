// Run with: npm test
// Uses Node's built-in test runner and an in-memory database, so tests never
// touch the real data.sqlite and can run repeatedly with a clean slate.

process.env.DB_PATH = ':memory:';
process.env.ADMIN_TOKEN = 'test-admin-token';
process.env.PORT = '0';
delete process.env.STRIPE_SECRET_KEY;
delete process.env.RESEND_API_KEY;

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const app = require('../server');

let server, baseUrl;

before(async () => {
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

function api(path, opts) {
  return fetch(baseUrl + path, opts).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null), raw: r }));
}
function admin(path, opts = {}) {
  return api(path, { ...opts, headers: { ...(opts.headers || {}), 'x-admin-token': process.env.ADMIN_TOKEN } });
}

test('health check reports test-mode payments', async () => {
  const { status, body } = await api('/healthz');
  assert.equal(status, 200);
  assert.equal(body.paymentsMode, 'test');
});

test('admin routes reject missing or wrong tokens, accept the right one', async () => {
  assert.equal((await api('/api/admin/bookings')).status, 401);
  assert.equal((await api('/api/admin/bookings', { headers: { 'x-admin-token': 'nope' } })).status, 401);
  assert.equal((await admin('/api/admin/bookings')).status, 200);
});

test('booking a class enforces real capacity and cannot be overbooked', async () => {
  const { body: classes } = await api('/api/classes');
  const target = classes.find((c) => c.capacity === 8) || classes[0];
  const cap = target.capacity;

  const results = [];
  for (let i = 0; i < cap + 2; i++) {
    results.push(await api('/api/bookings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ class_id: target.id, name: `Guest ${i}`, email: `guest${i}@test.com` }),
    }));
  }
  const succeeded = results.filter((r) => r.status === 201);
  const rejected = results.filter((r) => r.status === 409);
  assert.equal(succeeded.length, cap, `expected exactly ${cap} bookings to succeed`);
  assert.equal(rejected.length, 2, 'expected the overflow bookings to be rejected as full');
  assert.equal(rejected[0].body.full, true);

  const { body: after } = await api('/api/classes');
  const same = after.find((c) => c.id === target.id);
  assert.equal(same.seats_left, 0, 'seats_left must not go negative or miscount');
});

test('cancelling a booking frees the seat and promotes the next person on the waitlist', async () => {
  // Use a class untouched by other tests so this scenario is self-contained.
  const { body: classes } = await api('/api/classes');
  const target = classes.find((c) => c.seats_left === c.capacity);
  assert.ok(target, 'expected an untouched, fully-open class to test against');

  // Fill it to capacity, keeping every cancel token — this is exactly what a
  // real guest would have from their own confirmation email.
  const tokens = [];
  for (let i = 0; i < target.capacity; i++) {
    const r = await api('/api/bookings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ class_id: target.id, name: `Filler ${i}`, email: `filler${i}@test.com` }),
    });
    assert.equal(r.status, 201);
    tokens.push(r.body.cancelToken);
  }

  // Confirm it's genuinely full now.
  const full = await api('/api/bookings', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ class_id: target.id, name: 'One Too Many', email: 'onetoomany@test.com' }),
  });
  assert.equal(full.status, 409);

  // Someone joins the waitlist.
  const wl = await api('/api/bookings/waitlist', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ class_id: target.id, name: 'Waitlisted Wendy', email: 'wendy@test.com' }),
  });
  assert.equal(wl.status, 201);
  assert.equal(wl.body.position, 1);

  // The first filler cancels their own booking with their own token.
  const cancel = await api('/api/bookings/cancel', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: tokens[0] }),
  });
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.promotedFromWaitlist, true, 'Wendy should have been auto-promoted into the freed seat');

  // Verify Wendy actually has a real, active booking now, and the class is full again.
  const { body: bookingsAfter } = await admin('/api/admin/bookings');
  const wendysBooking = bookingsAfter.find((b) => b.email === 'wendy@test.com');
  assert.ok(wendysBooking, 'Wendy should now appear as a real booking');
  assert.equal(wendysBooking.cancelled, 0);
  assert.equal(wendysBooking.from_waitlist, 1);

  const { body: waitlistAfter } = await admin('/api/admin/waitlist');
  const wendyEntry = waitlistAfter.find((w) => w.email === 'wendy@test.com');
  assert.equal(wendyEntry.promoted, 1);

  const { body: classesAfter } = await api('/api/classes');
  const sameClass = classesAfter.find((c) => c.id === target.id);
  assert.equal(sameClass.seats_left, 0, 'the seat freed by the cancellation should have gone straight to Wendy, not sit empty');
});

test('checkout computes price from the database, ignoring a client-supplied price', async () => {
  const { body: products } = await api('/api/products');
  const product = products[0];

  const { status, body } = await api('/api/orders/checkout', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      items: [{ product_id: product.id, qty: 1, price_cents: 1 }], // attempted tamper
      customer: { name: 'Hacker', email: 'hacker@test.com' },
    }),
  });
  assert.equal(status, 201);
  assert.equal(body.total_cents, product.price_cents, 'server must ignore client-supplied price');
});

test('checkout rejects a quantity greater than available stock', async () => {
  const { body: products } = await api('/api/products');
  const product = products[0];

  const { status, body } = await api('/api/orders/checkout', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      items: [{ product_id: product.id, qty: product.stock_qty + 1000 }],
      customer: { name: 'Greedy', email: 'greedy@test.com' },
    }),
  });
  assert.equal(status, 409);
  assert.match(body.error, /left of/);
});

test('confirming a test-mode order twice only decrements stock once', async () => {
  const { body: products } = await api('/api/products');
  const product = products.find((p) => p.stock_qty > 0);

  const checkout = await api('/api/orders/checkout', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: [{ product_id: product.id, qty: 1 }], customer: { name: 'Dup', email: 'dup@test.com' } }),
  });
  const orderId = checkout.body.orderId;

  await api(`/api/orders/${orderId}/confirm-test`, { method: 'POST' });
  await api(`/api/orders/${orderId}/confirm-test`, { method: 'POST' });
  await api(`/api/orders/${orderId}/confirm-test`, { method: 'POST' });

  const { body: after } = await api('/api/products');
  const same = after.find((p) => p.id === product.id);
  assert.equal(same.stock_qty, product.stock_qty - 1, 'stock must decrement exactly once no matter how many times confirm fires');
});

test('a downloaded booking calendar invite is a valid-looking .ics file', async () => {
  const { body: classes } = await api('/api/classes');
  const openClass = classes.find((c) => c.seats_left > 0);
  const booking = await api('/api/bookings', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ class_id: openClass.id, name: 'Cal Test', email: 'cal@test.com' }),
  });
  assert.equal(booking.status, 201);

  const res = await fetch(`${baseUrl}/api/bookings/${booking.body.bookingId}/ics?token=${booking.body.cancelToken}`);
  const text = await res.text();
  assert.equal(res.status, 200);
  assert.match(text, /BEGIN:VCALENDAR/);
  assert.match(text, new RegExp(openClass.name));

  // wrong token must not leak the invite
  const denied = await fetch(`${baseUrl}/api/bookings/${booking.body.bookingId}/ics?token=wrong`);
  assert.equal(denied.status, 404);
});

test('a guest can cancel their own booking with their token, and it frees a seat', async () => {
  const { body: classes } = await api('/api/classes');
  const openClass = classes.find((c) => c.seats_left > 0);
  const before = openClass.seats_left;

  const booking = await api('/api/bookings', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ class_id: openClass.id, name: 'Cancel Me', email: 'cancelme@test.com' }),
  });
  assert.equal(booking.status, 201);

  const cancel = await api('/api/bookings/cancel', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: booking.body.cancelToken }),
  });
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.ok, true);

  const cancelAgain = await api('/api/bookings/cancel', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: booking.body.cancelToken }),
  });
  assert.equal(cancelAgain.status, 409, 'cancelling twice should be rejected, not silently accepted');

  const { body: after } = await api('/api/classes');
  const same = after.find((c) => c.id === openClass.id);
  assert.equal(same.seats_left, before, 'the seat should be free again after cancelling (no one was waitlisted for this class)');
});

test('contact form is rate-limited after repeated rapid submissions', async () => {
  const send = () => api('/api/contact', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Spammer', email: 'spam@test.com', message: 'hello there' }),
  });
  const results = [];
  for (let i = 0; i < 12; i++) results.push(await send());
  const limited = results.filter((r) => r.status === 429);
  assert.ok(limited.length > 0, 'expected at least one request to be rate-limited after 12 rapid submissions (limit is 10/15min)');
});

test('admin CSV export returns real CSV with a header row', async () => {
  const res = await fetch(`${baseUrl}/api/admin/bookings.csv?token=${process.env.ADMIN_TOKEN}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/csv/);
  const text = await res.text();
  assert.match(text.split('\n')[0], /Booking ID,Class,/);
});
