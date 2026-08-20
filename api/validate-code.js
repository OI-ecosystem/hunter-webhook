// api/validate-code.js
// Validates Hunter Intelligence access codes against Upstash Redis
// Called by dashboard.html on login
//
// v1.1 — added rate limiting (existing Upstash infra, same KV_REST_API_URL/
// TOKEN already used for code lookup — no new service). Also unified the
// post-format-check error messages so a probe can no longer distinguish
// "not found" from "expired" from "data error" — closes a small oracle.

const IP_LIMIT        = 15;   // max attempts per IP
const IP_WINDOW_SEC   = 600;  // per 10 minutes
const CODE_LIMIT      = 5;    // max attempts against one specific code
const CODE_WINDOW_SEC = 600;  // per 10 minutes

const GENERIC_INVALID = 'Invalid or expired access code. Check your email or contact support.';
const RATE_LIMITED    = 'Too many attempts. Please try again in a few minutes.';

/**
 * Increments a counter in the same Upstash Redis instance already used
 * for code storage, using a separate key namespace so it never collides
 * with real access-code keys. Sets expiry only on the first hit in a
 * window, so it resets automatically. Returns null on any error —
 * caller fails open rather than blocking logins over a rate-limiter blip.
 */
async function incrementCounter(key, windowSeconds) {
  try {
    const incrUrl = `${process.env.KV_REST_API_URL}/incr/${encodeURIComponent(key)}`;
    const incrRes = await fetch(incrUrl, {
      headers: { Authorization: `Bearer ${process.env.KV_REST_API_TOKEN}` },
      signal: AbortSignal.timeout(3000),
    });
    if (!incrRes.ok) return null;
    const incrData = await incrRes.json();
    const count = incrData.result;

    if (count === 1) {
      const expireUrl = `${process.env.KV_REST_API_URL}/expire/${encodeURIComponent(key)}/${windowSeconds}`;
      await fetch(expireUrl, {
        headers: { Authorization: `Bearer ${process.env.KV_REST_API_TOKEN}` },
        signal: AbortSignal.timeout(3000),
      });
    }
    return count;
  } catch (e) {
    console.error('Rate limit check failed:', e.message);
    return null; // fail open
  }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { code } = req.body;
  if (!code) return res.status(400).json({ valid: false, error: 'No code provided' });

  const cleanCode = code.trim().toUpperCase();

  // Validate format: HUNT-XXXX-XXXX
  const codePattern = /^HUNT-[A-Z0-9]{4}-[A-Z0-9]{4}$/;
  if (!codePattern.test(cleanCode)) {
    return res.status(200).json({
      valid: false,
      error: 'Invalid code format. Check your email for your access code.',
    });
  }

  // ── RATE LIMIT — applied before any lookup, including demo codes ──
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';

  const [ipCount, codeCount] = await Promise.all([
    incrementCounter(`ratelimit:ip:${ip}`, IP_WINDOW_SEC),
    incrementCounter(`ratelimit:code:${cleanCode}`, CODE_WINDOW_SEC),
  ]);

  if ((ipCount !== null && ipCount > IP_LIMIT) ||
      (codeCount !== null && codeCount > CODE_LIMIT)) {
    return res.status(200).json({ valid: false, error: RATE_LIMITED });
  }
  // ── END RATE LIMIT ──

  // Demo codes — always work (for testing)
  const DEMO_CODES = {
    'HUNT-DEMO-0001': { tier: 'Standard', protocols: 10, expires: '2026-12-31' },
    'HUNT-S001-2026': { tier: 'Standard', protocols: 10, expires: '2026-12-31' },
    'HUNT-S002-2026': { tier: 'Standard', protocols: 10, expires: '2026-12-31' },
    'HUNT-P001-2026': { tier: 'Pro',      protocols: 20, expires: '2026-12-31' },
    'HUNT-P002-2026': { tier: 'Pro',      protocols: 20, expires: '2026-12-31' },
  };
  if (DEMO_CODES[cleanCode]) {
    const demo = DEMO_CODES[cleanCode];
    const expires = new Date(demo.expires);
    const daysLeft = Math.ceil((expires - new Date()) / (1000 * 60 * 60 * 24));
    return res.status(200).json({
      valid: true,
      tier: demo.tier,
      protocols: demo.protocols,
      expires: demo.expires,
      daysLeft,
      demo: true,
    });
  }

  // Look up in Upstash Redis
  try {
    const url = `${process.env.KV_REST_API_URL}/get/${encodeURIComponent(cleanCode)}`;
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${process.env.KV_REST_API_TOKEN}`,
      },
    });
    if (!response.ok) {
      console.error('Redis lookup failed:', response.status);
      return res.status(200).json({
        valid: false,
        error: 'Unable to validate code. Please try again.',
      });
    }
    const data = await response.json();

    // Key not found — same message as expired/data-error below,
    // so a probe can't distinguish "never existed" from "expired".
    if (data.result === null || data.result === undefined) {
      return res.status(200).json({ valid: false, error: GENERIC_INVALID });
    }

    let codeData;
    try {
      codeData = typeof data.result === 'string'
        ? JSON.parse(data.result)
        : data.result;
    } catch (e) {
      console.error('Failed to parse code data:', e);
      return res.status(200).json({ valid: false, error: GENERIC_INVALID });
    }

    const expires = new Date(codeData.expires);
    const now = new Date();
    if (expires < now) {
      return res.status(200).json({ valid: false, error: GENERIC_INVALID });
    }

    const daysLeft = Math.ceil((expires - now) / (1000 * 60 * 60 * 24));
    return res.status(200).json({
      valid: true,
      tier: codeData.tier,
      protocols: codeData.protocols || (codeData.tier === 'Pro' ? 20 : 10),
      expires: expires.toISOString().split('T')[0],
      daysLeft,
    });
  } catch (err) {
    console.error('Validation error:', err);
    return res.status(200).json({
      valid: false,
      error: 'Validation service temporarily unavailable. Please try again.',
    });
  }
}
