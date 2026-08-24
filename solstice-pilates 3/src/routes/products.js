const express = require('express');
const db = require('../db');

const router = express.Router();

router.get('/', (req, res) => {
  const rows = db.prepare('SELECT id, name, description, price_cents, stock_qty, emoji FROM products ORDER BY id').all();
  res.json(rows);
});

module.exports = router;
