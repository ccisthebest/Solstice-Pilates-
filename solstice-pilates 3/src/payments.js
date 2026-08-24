// Payment layer. Uses real Stripe if STRIPE_SECRET_KEY is set in the environment.
// Otherwise falls back to a clearly-labelled TEST MODE that simulates a successful
// payment after a short delay, so the full checkout flow can be demoed end to end
// without a Stripe account. Swapping to live payments requires no code changes —
// just set STRIPE_SECRET_KEY (and STRIPE_WEBHOOK_SECRET) in the environment.

const liveMode = Boolean(process.env.STRIPE_SECRET_KEY);
const stripe = liveMode ? require('stripe')(process.env.STRIPE_SECRET_KEY) : null;

/**
 * Starts a checkout for an order.
 * Live mode: creates a real Stripe Checkout Session, returns its hosted URL.
 * Test mode: returns a local mock checkout URL the frontend redirects to,
 *            which auto-confirms after a short delay (see routes/orders.js).
 */
async function startCheckout({ order, baseUrl }) {
  if (liveMode) {
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: order.items.map((item) => ({
        price_data: {
          currency: 'aud',
          product_data: { name: item.name },
          unit_amount: item.price_cents,
        },
        quantity: item.qty,
      })),
      customer_email: order.email,
      success_url: `${baseUrl}/order-confirmed.html?order=${order.id}`,
      cancel_url: `${baseUrl}/shop.html?cancelled=1`,
      metadata: { order_id: String(order.id) },
    });
    return { mode: 'live', checkoutUrl: session.url, sessionId: session.id };
  }

  // TEST MODE — no Stripe account configured.
  return {
    mode: 'test',
    checkoutUrl: `/test-checkout.html?order=${order.id}`,
    sessionId: `test_${order.id}_${Date.now()}`,
  };
}

/** Verifies and parses an incoming Stripe webhook (live mode only). */
function constructWebhookEvent(rawBody, signature) {
  if (!liveMode) throw new Error('Webhooks require live Stripe mode');
  return stripe.webhooks.constructEvent(rawBody, signature, process.env.STRIPE_WEBHOOK_SECRET);
}

module.exports = { liveMode, startCheckout, constructWebhookEvent };
