const crypto = require('crypto');
const express = require('express');
const db = require('../db');
const { sendMail } = require('../mailer');
const { rateLimit } = require('../rateLimit');

const router = express.Router();
// Generous on purpose: a popular class can legitimately get a burst of
// bookings in minutes, and a shared IP (school wifi, the studio's own front
// desk) can represent many different real people. This is here to stop a
// runaway script, not to throttle a busy morning.
const bookingLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 100 });

function isEmail(s) { return typeof s === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s); }

function classWhen(cls) {
  return new Date(cls.starts_at).toLocaleString('en-AU', { timeZone: 'Australia/Perth', dateStyle: 'full', timeStyle: 'short' });
}

// POST /api/bookings — book a class, enforcing real capacity limits.
// Runs inside a SQLite transaction so two simultaneous requests for the last
// remaining seat can't both succeed (no double-booking a full class).
router.post('/', bookingLimiter, async (req, res) => {
  const { class_id, name, email, phone } = req.body || {};

  if (!class_id || !name || !isEmail(email)) {
    return res.status(400).json({ error: 'class_id, name, and a valid email are required.' });
  }

  const cancelToken = crypto.randomBytes(16).toString('hex');
  const bookClass = db.transaction((classId) => {
    const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(classId);
    if (!cls) { const e = new Error('Class not found'); e.code = 'NOT_FOUND'; throw e; }
    const taken = db.prepare('SELECT COUNT(*) AS c FROM bookings WHERE class_id = ? AND cancelled = 0').get(classId).c;
    if (taken >= cls.capacity) { const e = new Error('Class is full'); e.code = 'FULL'; throw e; }
    const info = db.prepare(`
      INSERT INTO bookings (class_id, name, email, phone, created_at, cancel_token)
      VALUES (?, ?, ?, ?, datetime('now'), ?)
    `).run(classId, name, email, phone || null, cancelToken);
    return { bookingId: info.lastInsertRowid, cls, seatsLeft: cls.capacity - taken - 1 };
  });

  try {
    const { bookingId, cls, seatsLeft } = bookClass(class_id);
    await sendMail({
      to: email,
      subject: `You're booked — ${cls.name}`,
      body: `Hi ${name},\n\nYou're confirmed for ${cls.name} with ${cls.instructor} at ${classWhen(cls)}.\n\n` +
        `Add to calendar: /api/bookings/${bookingId}/ics?token=${cancelToken}\n` +
        `Need to cancel? /cancel-booking.html?token=${cancelToken}\n\n` +
        `See you on the mat.\nSolstice Pilates & Movement`,
    });
    res.status(201).json({ bookingId, seatsLeft, cancelToken });
  } catch (err) {
    if (err.code === 'FULL') return res.status(409).json({ error: 'That class is fully booked.', full: true });
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Class not found.' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// POST /api/bookings/waitlist — join the waitlist for a full class.
router.post('/waitlist', bookingLimiter, (req, res) => {
  const { class_id, name, email, phone } = req.body || {};
  if (!class_id || !name || !isEmail(email)) {
    return res.status(400).json({ error: 'class_id, name, and a valid email are required.' });
  }
  const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(class_id);
  if (!cls) return res.status(404).json({ error: 'Class not found.' });
  const info = db.prepare(`
    INSERT INTO waitlist (class_id, name, email, phone, created_at)
    VALUES (?, ?, ?, ?, datetime('now'))
  `).run(class_id, name, email, phone || null);
  const position = db.prepare('SELECT COUNT(*) AS c FROM waitlist WHERE class_id = ? AND promoted = 0 AND id <= ?').get(class_id, info.lastInsertRowid).c;
  res.status(201).json({ waitlistId: info.lastInsertRowid, position });
});

/**
 * If a class has a free seat, promotes the longest-waiting person on its
 * waitlist into a real booking and emails them. Called after any cancellation.
 * Returns the promoted booking, or null if there was no seat or no one waiting.
 */
function promoteFromWaitlist(classId) {
  const promote = db.transaction((cId) => {
    const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(cId);
    if (!cls) return null;
    const taken = db.prepare('SELECT COUNT(*) AS c FROM bookings WHERE class_id = ? AND cancelled = 0').get(cId).c;
    if (taken >= cls.capacity) return null; // still full

    const next = db.prepare('SELECT * FROM waitlist WHERE class_id = ? AND promoted = 0 ORDER BY created_at ASC LIMIT 1').get(cId);
    if (!next) return null; // no one waiting

    const cancelToken = crypto.randomBytes(16).toString('hex');
    const info = db.prepare(`
      INSERT INTO bookings (class_id, name, email, phone, created_at, cancel_token, from_waitlist)
      VALUES (?, ?, ?, ?, datetime('now'), ?, 1)
    `).run(cId, next.name, next.email, next.phone, cancelToken);
    db.prepare('UPDATE waitlist SET promoted = 1 WHERE id = ?').run(next.id);
    return { bookingId: info.lastInsertRowid, cls, name: next.name, email: next.email, cancelToken };
  });
  return promote(classId);
}

// POST /api/bookings/cancel — cancel by the token emailed to the guest at booking time.
// No login required — the token itself is the credential, same pattern most
// booking systems use for "manage my booking" links.
router.post('/cancel', bookingLimiter, async (req, res) => {
  const { token } = req.body || {};
  if (!token) return res.status(400).json({ error: 'Missing cancellation token.' });

  const booking = db.prepare('SELECT b.*, c.name AS class_name, c.starts_at, c.id AS class_id FROM bookings b JOIN classes c ON c.id = b.class_id WHERE b.cancel_token = ?').get(token);
  if (!booking) return res.status(404).json({ error: 'Booking not found.' });
  if (booking.cancelled) return res.status(409).json({ error: 'This booking is already cancelled.' });

  db.prepare('UPDATE bookings SET cancelled = 1 WHERE id = ?').run(booking.id);

  const promoted = promoteFromWaitlist(booking.class_id);
  if (promoted) {
    await sendMail({
      to: promoted.email,
      subject: `A spot opened up — you're in! ${promoted.cls.name}`,
      body: `Hi ${promoted.name},\n\nA spot opened up in ${promoted.cls.name} at ${classWhen(promoted.cls)} and you were next on the waitlist — you're booked in.\n\n` +
        `Add to calendar: /api/bookings/${promoted.bookingId}/ics?token=${promoted.cancelToken}\n` +
        `Need to cancel? /cancel-booking.html?token=${promoted.cancelToken}\n\nSolstice Pilates & Movement`,
    });
  }

  res.json({ ok: true, promotedFromWaitlist: Boolean(promoted) });
});

// GET /api/bookings/lookup?token= — used by the cancel-booking page to show details before cancelling.
router.get('/lookup', (req, res) => {
  const { token } = req.query;
  const booking = db.prepare('SELECT b.id, b.name, b.cancelled, c.name AS class_name, c.starts_at, c.instructor FROM bookings b JOIN classes c ON c.id = b.class_id WHERE b.cancel_token = ?').get(token);
  if (!booking) return res.status(404).json({ error: 'Booking not found.' });
  res.json(booking);
});

// GET /api/bookings/:id/ics?token= — a real downloadable calendar invite.
router.get('/:id/ics', (req, res) => {
  const booking = db.prepare('SELECT b.*, c.name AS class_name, c.starts_at, c.duration_min, c.location FROM bookings b JOIN classes c ON c.id = b.class_id WHERE b.id = ?').get(req.params.id);
  if (!booking || booking.cancel_token !== req.query.token) return res.status(404).send('Not found.');

  const start = new Date(booking.starts_at);
  const end = new Date(start.getTime() + booking.duration_min * 60000);
  const fmt = (d) => d.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Solstice Pilates//Booking//EN', 'BEGIN:VEVENT',
    `UID:booking-${booking.id}@solsticepilates.local`,
    `DTSTAMP:${fmt(new Date())}`, `DTSTART:${fmt(start)}`, `DTEND:${fmt(end)}`,
    `SUMMARY:${booking.class_name} at Solstice Pilates`,
    `LOCATION:${booking.location}, 22 Rokeby Road, Subiaco WA 6008`,
    `DESCRIPTION:Booking for ${booking.name}. Manage: /cancel-booking.html?token=${booking.cancel_token}`,
    'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');

  res.set('Content-Type', 'text/calendar');
  res.set('Content-Disposition', `attachment; filename="solstice-${booking.class_name.replace(/\s+/g, '-')}.ics"`);
  res.send(ics);
});

router.promoteFromWaitlist = promoteFromWaitlist;
module.exports = router;
