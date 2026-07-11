const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const db = require('./db');

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 4000;
const CHECK_INTERVAL_MS = Number(process.env.CHECK_INTERVAL_MS || 60000); // ~1 minute
const CHECK_TIMEOUT_MS = Number(process.env.CHECK_TIMEOUT_MS || 5000);

// Cost/ops guardrail: this app's compute cost scales directly with how many
// URLs it's pinging every interval, so cap it rather than letting it grow
// unbounded (accidentally or otherwise). Comfortably above the "few dozen"
// scale this MVP targets.
const MAX_MONITORED_URLS = Number(process.env.MAX_MONITORED_URLS || 100);

// ---------- Helpers ----------

function isValidUrl(str) {
  try {
    const u = new URL(str);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

// Ping a single URL and record the result.
async function pingUrl(urlRow) {
  const start = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);

  let statusCode = null;
  let isUp = 0;
  let error = null;

  try {
    const res = await fetch(urlRow.url, {
      method: 'GET',
      signal: controller.signal,
      redirect: 'follow',
    });
    statusCode = res.status;
    isUp = res.status >= 200 && res.status < 400 ? 1 : 0;
  } catch (err) {
    error = err.name === 'AbortError' ? 'Request timed out' : err.message;
    isUp = 0;
  } finally {
    clearTimeout(timeout);
  }

  const responseTimeMs = Date.now() - start;

  db.prepare(
    `INSERT INTO checks (url_id, status_code, response_time_ms, is_up, error)
     VALUES (?, ?, ?, ?, ?)`
  ).run(urlRow.id, statusCode, responseTimeMs, isUp, error);
}

async function pingAllUrls() {
  const urls = db.prepare('SELECT * FROM urls').all();
  await Promise.all(urls.map((u) => pingUrl(u).catch(() => {})));
}

// ---------- Routes ----------

// Cost/ops guardrail: registering URLs is the one write path that drives
// ongoing compute cost (each registered URL gets pinged forever, every
// interval), so it's the one worth rate-limiting specifically.
const registerUrlLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  limit: 10, // 10 registrations per IP per minute is plenty for real usage
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many URLs registered too quickly. Please slow down.' },
});

// Register a new URL to monitor
app.post('/api/urls', registerUrlLimiter, (req, res) => {
  const { url, name } = req.body || {};

  if (!url || !isValidUrl(url)) {
    return res.status(400).json({ error: 'A valid http:// or https:// URL is required.' });
  }

  const { count } = db.prepare('SELECT COUNT(*) as count FROM urls').get();
  if (count >= MAX_MONITORED_URLS) {
    return res.status(429).json({
      error: `Monitored URL limit reached (${MAX_MONITORED_URLS}). Remove one before adding another.`,
    });
  }

  try {
    const stmt = db.prepare('INSERT INTO urls (url, name) VALUES (?, ?)');
    const info = stmt.run(url, name || null);
    const created = db.prepare('SELECT * FROM urls WHERE id = ?').get(info.lastInsertRowid);

    // Kick off an immediate check so the UI has data right away,
    // instead of waiting for the next interval tick.
    pingUrl(created).catch(() => {});

    res.status(201).json(created);
  } catch (err) {
    if (err.message && err.message.includes('UNIQUE')) {
      return res.status(409).json({ error: 'This URL is already being monitored.' });
    }
    res.status(500).json({ error: 'Failed to register URL.' });
  }
});

// List all monitored URLs with their latest check + up/down status
app.get('/api/urls', (req, res) => {
  const urls = db.prepare('SELECT * FROM urls ORDER BY created_at DESC').all();

  const withStatus = urls.map((u) => {
    const latest = db
      .prepare(
        `SELECT * FROM checks WHERE url_id = ? ORDER BY checked_at DESC, id DESC LIMIT 1`
      )
      .get(u.id);

    return {
      ...u,
      latest_check: latest || null,
      status: latest ? (latest.is_up ? 'up' : 'down') : 'pending',
    };
  });

  res.json(withStatus);
});

// Get check history for one URL
app.get('/api/urls/:id/checks', (req, res) => {
  const { id } = req.params;
  const limit = Math.min(Number(req.query.limit) || 50, 200);

  const checks = db
    .prepare(
      `SELECT * FROM checks WHERE url_id = ? ORDER BY checked_at DESC, id DESC LIMIT ?`
    )
    .all(id, limit);

  res.json(checks);
});

// Remove a monitored URL
app.delete('/api/urls/:id', (req, res) => {
  db.prepare('DELETE FROM urls WHERE id = ?').run(req.params.id);
  res.status(204).send();
});

// Manually trigger a check right now (handy for demos/testing)
app.post('/api/urls/:id/check-now', async (req, res) => {
  const urlRow = db.prepare('SELECT * FROM urls WHERE id = ?').get(req.params.id);
  if (!urlRow) return res.status(404).json({ error: 'Not found' });
  await pingUrl(urlRow);
  const latest = db
    .prepare('SELECT * FROM checks WHERE url_id = ? ORDER BY checked_at DESC, id DESC LIMIT 1')
    .get(urlRow.id);
  res.json(latest);
});

app.get('/api/health', (req, res) => res.json({ ok: true }));

// ---------- Boot ----------

app.listen(PORT, () => {
  console.log(`Uptime monitor API listening on port ${PORT}`);
  console.log(`Checking all URLs every ${CHECK_INTERVAL_MS / 1000}s`);

  // Run once at startup, then on a fixed interval.
  pingAllUrls();
  setInterval(pingAllUrls, CHECK_INTERVAL_MS);
});
