require('dotenv').config();
const crypto = require('crypto');
const path = require('path');
const express = require('express');

const payments = require('./src/payments');
const ordersRouter = require('./src/routes/orders');
const { sendMail } = require('./src/mailer');

if (!process.env.ADMIN_TOKEN) {
  process.env.ADMIN_TOKEN = crypto.randomBytes(12).toString('hex');
  console.log(`\nNo ADMIN_TOKEN set — generated one for this run:\n  ${process.env.ADMIN_TOKEN}\nSet ADMIN_TOKEN in .env to keep it stable across restarts.\n`);
}

const app = express();

// Trust one hop of reverse proxy (Render/Railway/Fly all sit behind one) so
// req.ip reflects the real visitor, not the proxy — this matters for the
// rate limiter, which keys by IP.
app.set('trust proxy', 1);

// Stripe webhooks need the RAW request body to verify the signature, so this
// route is registered before express.json() and given its own raw parser.
app.post('/api/webhooks/stripe', express.raw({ type: 'application/json' }), (req, res) => {
  if (!payments.liveMode) return res.status(400).send('Live payments not configured.');
  let event;
  try {
    event = payments.constructWebhookEvent(req.body, req.get('stripe-signature'));
  } catch (err) {
    console.error('Webhook signature verification failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }
  if (event.type === 'checkout.session.completed') {
    const orderId = event.data.object.metadata && event.data.object.metadata.order_id;
    if (orderId) {
      try {
        const { order, justPaid } = ordersRouter.confirmPaidOrder(orderId);
        if (justPaid) {
          sendMail({
            to: order.email,
            subject: `Order #${order.id} confirmed`,
            body: `Hi ${order.customer_name},\n\nYour order #${order.id} is confirmed — total $${(order.total_cents / 100).toFixed(2)}.\n\nSolstice Pilates & Movement`,
          }).catch((err) => console.error('Failed to send order confirmation email:', err));
        }
      } catch (err) {
        console.error('Failed to confirm order from webhook:', err);
      }
    }
  }
  res.json({ received: true });
});

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api/classes', require('./src/routes/classes'));
app.use('/api/bookings', require('./src/routes/bookings'));
app.use('/api/products', require('./src/routes/products'));
app.use('/api/orders', ordersRouter);
app.use('/api/contact', require('./src/routes/contact'));
app.use('/api/admin', require('./src/routes/admin'));

app.get('/healthz', (req, res) => res.json({ ok: true, paymentsMode: payments.liveMode ? 'live' : 'test' }));

// Only actually bind a port when run directly (`node server.js` / `npm start`).
// The test suite imports `app` and drives it in-process instead, so tests
// don't fight over a real port or leave stray servers running.
if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`Solstice Pilates & Movement running at http://localhost:${PORT}`);
    console.log(`Payments: ${payments.liveMode ? 'LIVE (Stripe key detected)' : 'TEST MODE (no STRIPE_SECRET_KEY set)'}`);
  });
}

module.exports = app;
