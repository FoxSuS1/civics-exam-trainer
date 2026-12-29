// Vercel Serverless Function: GET / POST /api/sync
// Optional cloud sync backed by Upstash Redis / Vercel KV REST API.
// If Redis env vars are not configured, returns 503 cleanly so the app keeps using localStorage.

const crypto = require('crypto');

const MAX_PAYLOAD_BYTES = 120 * 1024; // 120 KB safety limit
const TTL_SECONDS = 60 * 60 * 24 * 180; // 180 days

function getRedisConfig() {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ''), token };
}

function normalizeCode(raw) {
  return String(raw || '').trim();
}

function validateCode(code) {
  return code.length >= 4 && code.length <= 64 && /^[a-zA-Z0-9_-]+$/.test(code);
}

function buildKey(code) {
  const hash = crypto.createHash('sha256').update(code.toLowerCase()).digest('hex');
  return `civics_exam_trainer:${hash}`;
}

async function redisCommand(cfg, commandArray) {
  const resp = await fetch(cfg.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(commandArray)
  });

  if (!resp.ok) {
    throw new Error(`Redis HTTP ${resp.status}`);
  }
  return resp.json();
}

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');

  const cfg = getRedisConfig();
  if (!cfg) {
    return res.status(503).json({
      configured: false,
      error: 'סנכרון ענן (Upstash Redis / Vercel KV) עדיין לא מוגדר בשרת. בינתיים ניתן להשתמש בכפתורי העתק/הדבק.'
    });
  }

  try {
    if (req.method === 'GET') {
      const code = normalizeCode(req.query?.code);
      if (!validateCode(code)) {
        return res.status(400).json({
          error: 'קוד הסנכרון חייב להכיל 4–64 תווים באנגלית, ספרות, מקף או קו תחתון.'
        });
      }

      const key = buildKey(code);
      const out = await redisCommand(cfg, ['GET', key]);
      if (!out || out.result === null || out.result === undefined) {
        return res.status(404).json({
          found: false,
          error: 'לא נמצאו נתונים שמורים עבור קוד הסנכרון הזה.'
        });
      }

      let parsed;
      try {
        parsed = typeof out.result === 'string' ? JSON.parse(out.result) : out.result;
      } catch (_) {
        return res.status(500).json({ error: 'הנתונים השמורים בענן פגומים.' });
      }

      return res.status(200).json({
        found: true,
        updatedAt: parsed.updatedAt || null,
        data: parsed.data || parsed
      });
    }

    if (req.method === 'POST') {
      let body = req.body;
      if (typeof body === 'string') {
        try {
          body = JSON.parse(body);
        } catch (_) {
          return res.status(400).json({ error: 'JSON לא תקין בבקשה.' });
        }
      }
      if (!body || typeof body !== 'object') {
        return res.status(400).json({ error: 'גוף הבקשה חסר או לא תקין.' });
      }

      const code = normalizeCode(body.code);
      if (!validateCode(code)) {
        return res.status(400).json({
          error: 'קוד הסנכרון חייב להכיל 4–64 תווים באנגלית, ספרות, מקף או קו תחתון.'
        });
      }

      if (!body.data || typeof body.data !== 'object') {
        return res.status(400).json({ error: 'נתוני ההתקדמות חסרים.' });
      }

      const record = {
        updatedAt: new Date().toISOString(),
        data: body.data
      };
      const serialized = JSON.stringify(record);
      if (Buffer.byteLength(serialized, 'utf8') > MAX_PAYLOAD_BYTES) {
        return res.status(413).json({ error: 'נפח הנתונים גדול מדי לשמירה.' });
      }

      const key = buildKey(code);
      await redisCommand(cfg, ['SET', key, serialized, 'EX', TTL_SECONDS]);

      return res.status(200).json({
        ok: true,
        updatedAt: record.updatedAt
      });
    }

    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    return res.status(502).json({
      configured: true,
      error: 'תקלה זמנית בתקשורת עם מסד הנתונים בענן. הנתונים שלך עדיין שמורים מקומית בדפדפן.'
    });
  }
};
