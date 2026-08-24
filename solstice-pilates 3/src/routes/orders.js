const express = require('express');
const db = require('../db');
const payments = require('../payments');
const { sendMail } = require('../mailer');
const { rateLimit } = require('../rateLimit');

const router = express.Router();
const checkoutLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 60 });

function isEmail(s) { return typeof s === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s); }

// POST /api/orders/checkout
// Validates stock and computes the total from the DATABASE, never the client,
// so a tampered request can't change prices. Stock is only reserved (checked),
// not deducted yet — it's deducted when payment actually confirms, in
// confirmPaidOrder() below, so an abandoned checkout doesn't lock up stock.
router.post('/checkout', checkoutLimiter, async (req, res) => {
  const { items, customer } = req.body || {};
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'Cart is empty.' });
  }
  if (!customer || !customer.name || !isEmail(customer.email)) {
    return res.status(400).json({ error: 'Name and a valid email are required.' });
  }

  const resolved = [];
  for (const item of items) {
    const qty = Number(item.qty);
    if (!Number.isInteger(qty) || qty <= 0) {
      return res.status(400).json({ error: 'Invalid quantity in cart.' });
    }
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(item.product_id);
    if (!product) return res.status(404).json({ error: `Product ${item.product_id} not found.` });
    if (product.stock_qty < qty) {
      return res.status(409).json({ error: `Only ${product.stock_qty} left of "${product.name}".` });
    }
    resolved.push({ product_id: product.id, name: product.name, price_cents: product.price_cents, qty });
  }

  const total_cents = resolved.reduce((sum, i) => sum + i.price_cents * i.qty, 0);

  const info = db.prepare(`
    INSERT INTO orders (customer_name, email, items_json, total_cents, status, created_at)
    VALUES (?, ?, ?, ?, 'pending', datetime('now'))
  `).run(customer.name, customer.email, JSON.stringify(resolved), total_cents);

  const order = { id: info.lastInsertRowid, items: resolved, email: customer.email, total_cents };
  const baseUrl = `${req.protocol}://${req.get('host')}`;

  try {
    const checkout = await payments.startCheckout({ order, baseUrl });
    db.prepare('UPDATE orders SET stripe_session_id = ? WHERE id = ?').run(checkout.sessionId, order.id);
    res.status(201).json({ orderId: order.id, checkoutUrl: checkout.checkoutUrl, mode: checkout.mode, total_cents });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not start checkout. Please try again.' });
  }
});

// GET /api/orders/:id — for the confirmation page to poll status
router.get('/:id', (req, res) => {
  const order = db.prepare('SELECT id, customer_name, email, items_json, total_cents, status, created_at, paid_at FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  res.json({ ...order, items: JSON.parse(order.items_json) });
});

/**
 * Shared confirmation logic used by both test mode and the real Stripe webhook.
 * Returns { order, justPaid } — justPaid is false on a repeat call (double-click,
 * a retried webhook) so callers know not to re-send the confirmation email.
 */
function confirmPaidOrder(orderId) {
  const confirm = db.transaction((id) => {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!order) { const e = new Error('not found'); e.code = 'NOT_FOUND'; throw e; }
    if (order.status === 'paid') return { order, justPaid: false }; // idempotent — webhook/test confirm can fire more than once

    const items = JSON.parse(order.items_json);
    for (const item of items) {
      const product = db.prepare('SELECT * FROM products WHERE id = ?').get(item.product_id);
      const newStock = Math.max(0, product.stock_qty - item.qty); // never goes negative even if oversold in a race
      db.prepare('UPDATE products SET stock_qty = ? WHERE id = ?').run(newStock, item.product_id);
    }
    db.prepare(`UPDATE orders SET status = 'paid', paid_at = datetime('now') WHERE id = ?`).run(id);
    return { order: { ...order, status: 'paid' }, justPaid: true };
  });
  return confirm(orderId);
}

// POST /api/orders/:id/confirm-test — only meaningful when Stripe isn't configured.
// This is what the local test-checkout page calls after its simulated card entry.
router.post('/:id/confirm-test', async (req, res) => {
  if (payments.liveMode) {
    return res.status(400).json({ error: 'Live payments are configured; test confirmation is disabled.' });
  }
  try {
    const { order, justPaid } = confirmPaidOrder(req.params.id);
    if (justPaid) {
      await sendMail({
        to: order.email,
        subject: `Order #${order.id} confirmed (TEST MODE)`,
        body: `Hi ${order.customer_name},\n\nThis is a TEST MODE confirmation — no real payment was taken. Your order #${order.id} total was $${(order.total_cents / 100).toFixed(2)}.\n\nSolstice Pilates & Movement`,
      });
    }
    res.json({ status: 'paid' });
  } catch (err) {
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Order not found.' });
    console.error(err);
    res.status(500).json({ error: 'Could not confirm order.' });
  }
});

router.confirmPaidOrder = confirmPaidOrder;
module.exports = router;
