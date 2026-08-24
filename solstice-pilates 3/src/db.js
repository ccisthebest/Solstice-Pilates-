const path = require('path');
const Database = require('better-sqlite3');

// DB_PATH lets tests (and anyone else) point at an isolated database —
// ':memory:' for a throwaway in-process DB, or any file path.
const dbPath = process.env.DB_PATH || path.join(__dirname, '..', 'data.sqlite');
const db = new Database(dbPath);
if (dbPath !== ':memory:') db.pragma('journal_mode = WAL'); // WAL needs a real file
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS classes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    instructor TEXT NOT NULL,
    starts_at TEXT NOT NULL,
    duration_min INTEGER NOT NULL,
    capacity INTEGER NOT NULL,
    location TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    class_id INTEGER NOT NULL REFERENCES classes(id),
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT,
    created_at TEXT NOT NULL,
    cancelled INTEGER NOT NULL DEFAULT 0,
    cancel_token TEXT,
    from_waitlist INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS waitlist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    class_id INTEGER NOT NULL REFERENCES classes(id),
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT,
    created_at TEXT NOT NULL,
    promoted INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    price_cents INTEGER NOT NULL,
    stock_qty INTEGER NOT NULL,
    emoji TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_name TEXT NOT NULL,
    email TEXT NOT NULL,
    items_json TEXT NOT NULL,
    total_cents INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    stripe_session_id TEXT,
    created_at TEXT NOT NULL,
    paid_at TEXT
  );

  CREATE TABLE IF NOT EXISTS contact_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`);

// ---- seed data, only if empty ----
function seed() {
  const classCount = db.prepare('SELECT COUNT(*) AS c FROM classes').get().c;
  if (classCount === 0) {
    const insertClass = db.prepare(`
      INSERT INTO classes (name, instructor, starts_at, duration_min, capacity, location)
      VALUES (@name, @instructor, @starts_at, @duration_min, @capacity, @location)
    `);
    // Perth (Australia/Western Standard Time) is a fixed UTC+8 all year — no
    // daylight saving — so "7:00am Perth" is always "23:00 UTC the previous
    // calendar day". We resolve "today" in Perth explicitly rather than using
    // the server's own local time, since a host machine typically runs UTC
    // and naive local-time math would silently shift every class by 8 hours.
    function perthTodayParts() {
      const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Perth', year: 'numeric', month: '2-digit', day: '2-digit' });
      const map = {};
      fmt.formatToParts(new Date()).forEach((p) => { map[p.type] = p.value; });
      return { year: Number(map.year), month: Number(map.month), day: Number(map.day) };
    }
    function at(dayOffset, hour, minute) {
      const today = perthTodayParts();
      const base = new Date(Date.UTC(today.year, today.month - 1, today.day));
      base.setUTCDate(base.getUTCDate() + dayOffset);
      return new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), hour - 8, minute, 0)).toISOString();
    }
    const sessions = [
      { name: 'Reformer Fundamentals', instructor: 'Kate Sorensen', capacity: 8, location: 'Studio A', slots: [[0, 7, 0], [2, 7, 0], [4, 7, 0]] },
      { name: 'Mat Pilates Flow', instructor: 'Ben Ohlsson', capacity: 16, location: 'Studio B', slots: [[0, 9, 0], [1, 18, 0], [3, 9, 0], [5, 9, 0]] },
      { name: 'Reformer Flow', instructor: 'Kate Sorensen', capacity: 8, location: 'Studio A', slots: [[1, 6, 15], [3, 17, 30], [5, 8, 0]] },
      { name: 'Barre Fusion', instructor: 'Priya Nair', capacity: 14, location: 'Studio B', slots: [[2, 18, 15], [4, 18, 15]] },
      { name: 'Deep Stretch & Mobility', instructor: 'Ben Ohlsson', capacity: 16, location: 'Studio B', slots: [[6, 9, 30]] },
      { name: 'Prenatal Pilates', instructor: 'Priya Nair', capacity: 10, location: 'Studio A', slots: [[2, 10, 30], [6, 11, 0]] },
    ];
    const durationByType = { 'Reformer Fundamentals': 50, 'Reformer Flow': 50, 'Mat Pilates Flow': 45, 'Barre Fusion': 45, 'Deep Stretch & Mobility': 40, 'Prenatal Pilates': 45 };
    for (const s of sessions) {
      for (const [dayOffset, hour, minute] of s.slots) {
        insertClass.run({
          name: s.name,
          instructor: s.instructor,
          starts_at: at(dayOffset, hour, minute),
          duration_min: durationByType[s.name],
          capacity: s.capacity,
          location: s.location,
        });
      }
    }
  }

  const productCount = db.prepare('SELECT COUNT(*) AS c FROM products').get().c;
  if (productCount === 0) {
    const insertProduct = db.prepare(`
      INSERT INTO products (name, description, price_cents, stock_qty, emoji)
      VALUES (@name, @description, @price_cents, @stock_qty, @emoji)
    `);
    const products = [
      { name: 'Grip Socks', description: 'Non-slip studio socks, ankle length', price_cents: 1800, stock_qty: 42, emoji: '🧦' },
      { name: 'Studio Mat', description: '6mm alignment-line pilates mat', price_cents: 8900, stock_qty: 15, emoji: '🧘' },
      { name: 'Reformer Towel', description: 'Non-slip terry towel, fits standard reformer', price_cents: 3900, stock_qty: 25, emoji: '🩹' },
      { name: 'Studio Hoodie', description: 'Heavyweight cotton, Solstice embroidery', price_cents: 8500, stock_qty: 20, emoji: '👕' },
      { name: 'Resistance Band Set', description: 'Light / medium / heavy, carry pouch included', price_cents: 4500, stock_qty: 30, emoji: '🎗️' },
      { name: 'Insulated Bottle', description: '750ml, keeps cold for 24 hours', price_cents: 3200, stock_qty: 18, emoji: '🍶' },
    ];
    for (const p of products) insertProduct.run(p);
  }
}
seed();

module.exports = db;
