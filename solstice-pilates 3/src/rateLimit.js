// A small, dependency-free rate limiter for the public write endpoints
// (booking, checkout, contact) that are most worth protecting from abuse or
// a runaway script. Keyed by IP + route. Good enough for a single-instance
// deployment; if this ever runs behind multiple server instances, swap the
// in-memory Map for a shared store (e.g. Redis) — the interface stays the same.

const buckets = new Map();

function rateLimit({ windowMs, max }) {
  return (req, res, next) => {
    const key = `${req.ip}:${req.baseUrl}${req.path}`;
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || now - bucket.start > windowMs) {
      bucket = { start: now, count: 0 };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > max) {
      const retryAfterSec = Math.ceil((bucket.start + windowMs - now) / 1000);
      res.set('Retry-After', String(retryAfterSec));
      return res.status(429).json({ error: 'Too many requests — please wait a moment and try again.' });
    }
    next();
  };
}

// Periodically forget old buckets so this doesn't grow forever.
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (now - bucket.start > 60 * 60 * 1000) buckets.delete(key);
  }
}, 10 * 60 * 1000).unref();

module.exports = { rateLimit };
