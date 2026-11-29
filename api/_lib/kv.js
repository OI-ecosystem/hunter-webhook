// api/_lib/kv.js — Upstash Redis over REST.
//
// Every command is sent as a JSON array in a POST body to the base URL:
// ["SET","key","value","EX",3600]. This is the same form rcloop-proxy's
// /api/scores uses, which was verified end to end against the live store
// on 27 Nov.
//
// It replaces generate-code.js's POST to /set/<key> with a JSON body.
// Upstash appends a POST body to that path as the VALUE, so the old code
// stored a {"value":…,"ex":…} wrapper as every code's data: the expiry
// was never applied and every purchased code failed at login.
//
// Files under api/_lib are not deployed as endpoints (leading underscore).

const TIMEOUT_MS = 4000;

function env(k) { return String(process.env[k] || '').trim(); }
function kvUrl() { return env('KV_REST_API_URL') || env('UPSTASH_REDIS_REST_URL'); }
function kvTok() { return env('KV_REST_API_TOKEN') || env('UPSTASH_REDIS_REST_TOKEN'); }

export async function kv(cmd) {
  if (!kvUrl() || !kvTok()) throw new Error('store not configured');
  const r = await fetch(kvUrl(), {
    method: 'POST',
    headers: { Authorization: `Bearer ${kvTok()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  let j;
  try { j = await r.json(); } catch (e) { throw new Error(`store ${r.status}`); }
  if (!r.ok || j.error) throw new Error(`store ${j.error || r.status}`);
  return j.result;
}

export async function getJSON(key) {
  const v = await kv(['GET', key]);
  if (v === null || v === undefined) return null;
  try { return typeof v === 'string' ? JSON.parse(v) : v; } catch (e) { return null; }
}

export async function setJSON(key, obj, ttlSeconds) {
  const cmd = ['SET', key, JSON.stringify(obj)];
  if (ttlSeconds) cmd.push('EX', Math.max(1, Math.floor(ttlSeconds)));
  return kv(cmd);
}

// Counter with a window: sets the expiry only on the first hit, so the
// window resets by itself. Returns null on error so a rate limiter blip
// never locks a paying customer out.
export async function hit(key, windowSeconds) {
  try {
    const n = await kv(['INCR', key]);
    if (n === 1) await kv(['EXPIRE', key, windowSeconds]);
    return n;
  } catch (e) {
    console.error('rate counter failed:', e.message);
    return null;
  }
}
