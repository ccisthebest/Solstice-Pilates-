const express = require('express');
const db = require('../db');

const router = express.Router();

function requireAdmin(req, res, next) {
  const token = req.get('x-admin-token') || (req.get('authorization') || '').replace(/^Bearer\s+/i, '') || req.query.token;
  if (!token || token !== process.env.ADMIN_TOKEN) {
    return res.status(401).json({ error: 'Invalid or missing admin token.' });
  }
  next();
}

router.use(requireAdmin);

// GET /api/admin/summary — the "at a glance" numbers for the dashboard header.
router.get('/summary', (req, res) => {
  const todaysBookings = db.prepare(`
    SELECT COUNT(*) AS c FROM bookings b JOIN classes c ON c.id = b.class_id
    WHERE b.cancelled = 0 AND date(c.starts_at) = date('now')
  `).get().c;

  const weekRevenueCents = db.prepare(`
    SELECT COALESCE(SUM(total_cents), 0) AS s FROM orders
    WHERE status = 'paid' AND paid_at >= datetime('now', '-7 days')
  `).get().s;

  const lowStock = db.prepare('SELECT COUNT(*) AS c FROM products WHERE stock_qty < 5').get().c;

  const waitlisted = db.prepare('SELECT COUNT(*) AS c FROM waitlist WHERE promoted = 0').get().c;

  const pendingOrders = db.prepare(`SELECT COUNT(*) AS c FROM orders WHERE status = 'pending' AND created_at < datetime('now', '-1 hour')`).get().c;

  res.json({ todaysBookings, weekRevenueCents, lowStock, waitlisted, pendingOrders });
});

router.get('/classes', (req, res) => {
  const rows = db.prepare(`
    SELECT c.*, (
      SELECT COUNT(*) FROM bookings b WHERE b.class_id = c.id AND b.cancelled = 0
    ) AS booked,
    (SELECT COUNT(*) FROM waitlist w WHERE w.class_id = c.id AND w.promoted = 0) AS waitlisted
    FROM classes c
    ORDER BY c.starts_at ASC
  `).all();
  res.json(rows);
});

router.get('/bookings', (req, res) => {
  const rows = db.prepare(`
    SELECT b.id, b.name, b.email, b.phone, b.created_at, b.cancelled, b.from_waitlist,
           c.name AS class_name, c.starts_at
    FROM bookings b JOIN classes c ON c.id = b.class_id
    ORDER BY c.starts_at ASC
  `).all();
  res.json(rows);
});

router.get('/waitlist', (req, res) => {
  const rows = db.prepare(`
    SELECT w.id, w.name, w.email, w.phone, w.created_at, w.promoted, c.name AS class_name, c.starts_at
    FROM waitlist w JOIN classes c ON c.id = w.class_id
    ORDER BY w.created_at ASC
  `).all();
  res.json(rows);
});

router.get('/orders', (req, res) => {
  const rows = db.prepare('SELECT * FROM orders ORDER BY created_at DESC').all()
    .map((o) => ({ ...o, items: JSON.parse(o.items_json) }));
  res.json(rows);
});

router.get('/messages', (req, res) => {
  const rows = db.prepare('SELECT * FROM contact_messages ORDER BY created_at DESC').all();
  res.json(rows);
});

router.get('/products', (req, res) => {
  const rows = db.prepare('SELECT * FROM products ORDER BY id').all();
  res.json(rows);
});

// ---- CSV export — a real thing a business would actually use for accounting/reporting ----
function toCsv(rows, columns) {
  const escape = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = columns.map((c) => c.label).join(',');
  const body = rows.map((row) => columns.map((c) => escape(c.get(row))).join(',')).join('\n');
  return header + '\n' + body + '\n';
}

router.get('/bookings.csv', (req, res) => {
  const rows = db.prepare(`
    SELECT b.id, b.name, b.email, b.phone, b.created_at, b.cancelled, b.from_waitlist, c.name AS class_name, c.starts_at
    FROM bookings b JOIN classes c ON c.id = b.class_id ORDER BY c.starts_at ASC
  `).all();
  const csv = toCsv(rows, [
    { label: 'Booking ID', get: (r) => r.id },
    { label: 'Class', get: (r) => r.class_name },
    { label: 'Class Time (Perth)', get: (r) => new Date(r.starts_at).toLocaleString('en-AU', { timeZone: 'Australia/Perth' }) },
    { label: 'Guest Name', get: (r) => r.name },
    { label: 'Email', get: (r) => r.email },
    { label: 'Phone', get: (r) => r.phone },
    { label: 'Booked At (UTC)', get: (r) => r.created_at },
    { label: 'Cancelled', get: (r) => (r.cancelled ? 'yes' : 'no') },
    { label: 'From Waitlist', get: (r) => (r.from_waitlist ? 'yes' : 'no') },
  ]);
  res.set('Content-Type', 'text/csv');
  res.set('Content-Disposition', 'attachment; filename="bookings.csv"');
  res.send(csv);
});

router.get('/orders.csv', (req, res) => {
  const rows = db.prepare('SELECT * FROM orders ORDER BY created_at DESC').all().map((o) => ({ ...o, items: JSON.parse(o.items_json) }));
  const csv = toCsv(rows, [
    { label: 'Order ID', get: (r) => r.id },
    { label: 'Customer', get: (r) => r.customer_name },
    { label: 'Email', get: (r) => r.email },
    { label: 'Items', get: (r) => r.items.map((i) => `${i.qty}x ${i.name}`).join('; ') },
    { label: 'Total (AUD)', get: (r) => (r.total_cents / 100).toFixed(2) },
    { label: 'Status', get: (r) => r.status },
    { label: 'Created At (UTC)', get: (r) => r.created_at },
    { label: 'Paid At (UTC)', get: (r) => r.paid_at },
  ]);
  res.set('Content-Type', 'text/csv');
  res.set('Content-Disposition', 'attachment; filename="orders.csv"');
  res.send(csv);
});

module.exports = router;
