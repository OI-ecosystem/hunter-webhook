// api/_lib/access.js — the one access-code check.
//
// Used by /api/validate-code (login) and /api/feed (the subscriber data),
// so the two can never disagree about who is a subscriber.

import { getJSON, hit, kv } from './kv.js';

export const CODE_PATTERN = /^HUNT-[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const IP_LIMIT = 30, IP_WINDOW = 600;      // per IP, per 10 minutes
const CODE_LIMIT = 20, CODE_WINDOW = 600;  // against one code, per 10 minutes

export const GENERIC_INVALID =
  'Invalid or expired access code. Check your email or contact support.';
export const RATE_LIMITED = 'Too many attempts. Please try again in a few minutes.';

// Codes are stored under code:<CODE>. The prefix keeps every other key in
// the store (lists, feeds, counters) out of reach of a code lookup.
export const codeKey = code => `code:${code}`;

export function cleanCode(code) {
  return String(code || '').trim().toUpperCase();
}

function demoCodes() {
  // Demo codes come only from the DEMO_CODES env var. Five were hardcoded
  // in this public repo until 28 Nov, giving anyone free paid access.
  try { return process.env.DEMO_CODES ? JSON.parse(process.env.DEMO_CODES) : {}; }
  catch (e) { console.error('DEMO_CODES is not valid JSON - ignored'); return {}; }
}

function daysLeft(expires) {
  return Math.ceil((expires - new Date()) / 86400000);
}

// Returns { ok:true, tier, expires, daysLeft, demo } or { ok:false, error, status }.
// The same error text is used for not-found, expired and corrupt, so the
// endpoint cannot be used to discover which codes exist.
export async function checkAccessCode(rawCode, ip) {
  const code = cleanCode(rawCode);
  if (!CODE_PATTERN.test(code)) return { ok: false, status: 400, error: GENERIC_INVALID };

  const [ipN, codeN] = await Promise.all([
    hit(`ratelimit:ip:${ip}`, IP_WINDOW),
    hit(`ratelimit:code:${code}`, CODE_WINDOW),
  ]);
  if ((ipN !== null && ipN > IP_LIMIT) || (codeN !== null && codeN > CODE_LIMIT)) {
    return { ok: false, status: 429, error: RATE_LIMITED };
  }

  const demo = demoCodes()[code];
  if (demo) {
    const exp = new Date(demo.expires);
    if (isNaN(exp) || exp < new Date()) return { ok: false, status: 401, error: GENERIC_INVALID };
    return { ok: true, tier: demo.tier || 'Charter', expires: exp, daysLeft: daysLeft(exp), demo: true };
  }

  let data;
  try { data = await getJSON(codeKey(code)); }
  catch (e) {
    console.error('code lookup failed:', e.message);
    return { ok: false, status: 503, error: 'Unable to check the code just now. Please try again.' };
  }
  if (!data) return { ok: false, status: 401, error: GENERIC_INVALID };
  const exp = new Date(data.expires);
  if (isNaN(exp) || exp < new Date()) return { ok: false, status: 401, error: GENERIC_INVALID };
  return { ok: true, tier: data.tier, expires: exp, daysLeft: daysLeft(exp), demo: false };
}

// For the server's own sends only: which of these codes are currently
// valid. No rate limiting (that exists to stop guessing from outside, and
// every server-side check would otherwise share one counter and be cut
// off at the 30th member), and one MGET per hundred codes.
export async function activeCodes(codes) {
  const live = new Set();
  const list = [...new Set(codes.map(cleanCode).filter(c => CODE_PATTERN.test(c)))];
  const demo = demoCodes();
  for (const c of list) {
    if (demo[c] && new Date(demo[c].expires) > new Date()) live.add(c);
  }
  for (let i = 0; i < list.length; i += 100) {
    const chunk = list.slice(i, i + 100);
    const vals = (await kv(['MGET', ...chunk.map(codeKey)])) || [];
    vals.forEach((v, j) => {
      if (!v) return;
      try {
        const d = typeof v === 'string' ? JSON.parse(v) : v;
        const exp = new Date(d.expires);
        if (!isNaN(exp) && exp > new Date()) live.add(chunk[j]);
      } catch (e) {}
    });
  }
  return live;
}
