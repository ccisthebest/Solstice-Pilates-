const express = require('express');
const db = require('../db');

const router = express.Router();

// GET /api/classes — upcoming classes with live seat counts
router.get('/', (req, res) => {
  const rows = db.prepare(`
    SELECT
      c.id, c.name, c.instructor, c.starts_at, c.duration_min, c.capacity, c.location,
      c.capacity - COALESCE((
        SELECT COUNT(*) FROM bookings b WHERE b.class_id = c.id AND b.cancelled = 0
      ), 0) AS seats_left
    FROM classes c
    WHERE c.starts_at >= datetime('now', '-1 hour')
    ORDER BY c.starts_at ASC
  `).all();
  res.json(rows);
});

module.exports = router;
