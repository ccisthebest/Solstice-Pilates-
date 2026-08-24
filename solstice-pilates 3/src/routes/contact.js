const express = require('express');
const db = require('../db');
const { sendMail } = require('../mailer');
const { rateLimit } = require('../rateLimit');

const router = express.Router();
const contactLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10 });

function isEmail(s) { return typeof s === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s); }

router.post('/', contactLimiter, async (req, res) => {
  const { name, email, message } = req.body || {};
  if (!name || !isEmail(email) || !message || message.trim().length < 3) {
    return res.status(400).json({ error: 'Name, a valid email, and a message are required.' });
  }
  if (name.length > 200 || message.length > 5000) {
    return res.status(400).json({ error: 'That name or message is too long.' });
  }
  db.prepare(`
    INSERT INTO contact_messages (name, email, message, created_at)
    VALUES (?, ?, ?, datetime('now'))
  `).run(name, email, message.trim());

  await sendMail({
    to: 'hello@solsticepilates.com.au',
    subject: `New contact form message from ${name}`,
    body: `From: ${name} <${email}>\n\n${message}`,
  });

  res.status(201).json({ ok: true });
});

module.exports = router;
