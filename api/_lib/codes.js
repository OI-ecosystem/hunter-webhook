// api/_lib/codes.js — issuing and extending access codes.
//
// This was an HTTP endpoint (/api/generate-code) with no authentication:
// anyone could POST an email and a tier and be sent a working code. It is
// now a library the Stripe handler calls directly, so there is nothing
// to call from outside.

import crypto from 'crypto';
import { kv, getJSON, setJSON } from './kv.js';
import { codeKey } from './access.js';

// No I, O, 0 or 1: codes are typed by hand from an email.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const GRACE_DAYS = 3;          // a failed card retry should not lock anyone out
const KEEP_AFTER_EXPIRY = 60;  // days a lapsed code stays on file for support

function block(n) {
  const bytes = crypto.randomBytes(n);
  let s = '';
  for (let i = 0; i < n; i++) s += ALPHABET[bytes[i] % ALPHABET.length];
  return s;
}
export function newCode() { return `HUNT-${block(4)}-${block(4)}`; }

function ttlFor(expires) {
  return Math.ceil((expires - Date.now()) / 1000) + KEEP_AFTER_EXPIRY * 86400;
}

// periodEnd: Unix seconds from Stripe (subscription current_period_end).
export function expiryFrom(periodEnd, fallbackDays = 31) {
  const base = periodEnd ? new Date(periodEnd * 1000)
                         : new Date(Date.now() + fallbackDays * 86400000);
  return new Date(base.getTime() + GRACE_DAYS * 86400000);
}

export async function issueCode({ email, tier, customerId = null, subscriptionId = null,
                                  partner = null, periodEnd = null, source = 'stripe',
                                  days = null }) {
  let code;
  for (let i = 0; i < 5; i++) {               // collision is ~1 in 10^12; check anyway
    const c = newCode();
    const taken = await kv(['EXISTS', codeKey(c)]);
    if (!taken) { code = c; break; }
  }
  if (!code) throw new Error('could not allocate a unique code');

  const expires = days ? new Date(Date.now() + days * 86400000) : expiryFrom(periodEnd);
  const record = {
    email, tier, expires: expires.toISOString(), created: new Date().toISOString(),
    customerId, subscriptionId, partner, source,
  };
  await setJSON(codeKey(code), record, ttlFor(expires));
  if (customerId) {
    await setJSON(`customer:${customerId}`, { code, codes: [code], email, tier, partner, subscriptionId });
  }
  return { code, codes: [code], expires };
}

// Plans with more than one seat (Research: three people) get one code per
// seat, all tied to the same Stripe customer, all renewed together.
export async function issueSeats(opts, seats = 1) {
  const first = await issueCode(opts);
  const codes = [first.code];
  for (let i = 1; i < seats; i++) {
    codes.push((await issueCode({ ...opts, customerId: null })).code);
  }
  if (opts.customerId && seats > 1) {
    const { email, tier, partner = null, subscriptionId = null } = opts;
    await setJSON(`customer:${opts.customerId}`, { code: codes[0], codes, email, tier, partner, subscriptionId });
    for (const c of codes.slice(1)) {
      const rec = await getJSON(codeKey(c));
      if (rec) { rec.customerId = opts.customerId; rec.seat = codes.indexOf(c) + 1; await setJSON(codeKey(c), rec, ttlFor(first.expires)); }
    }
  }
  return { code: codes[0], codes, expires: first.expires };
}

// Renewal: push the SAME code's expiry forward. Previously every renewal
// minted a new code and emailed it, so a subscriber's saved login simply
// stopped working each month until they found the new email.
export async function extendForCustomer(customerId, periodEnd) {
  const cust = await getJSON(`customer:${customerId}`);
  if (!cust || !cust.code) return null;
  const codes = cust.codes && cust.codes.length ? cust.codes : [cust.code];
  const expires = expiryFrom(periodEnd);
  let latest = null;
  for (const c of codes) {                      // every seat renews together
    const rec = await getJSON(codeKey(c));
    if (!rec) continue;
    if (new Date(rec.expires) > expires) { latest = latest || new Date(rec.expires); continue; }
    rec.expires = expires.toISOString();
    rec.renewed = new Date().toISOString();
    await setJSON(codeKey(c), rec, ttlFor(expires));
    latest = expires;
  }
  return latest ? { code: codes[0], codes, expires: latest } : null;
}

// Stripe delivers each event at least once, and retries for up to three
// days whenever we return an error. Three rules follow:
//   - an event already handled is acknowledged and skipped;
//   - "handled" is recorded only AFTER success, so a failure (say Resend
//     down) makes Stripe retry rather than silently losing a paid code;
//   - a short lock stops two simultaneous deliveries both issuing.
export async function alreadyHandled(eventId) {
  return (await kv(['EXISTS', `stripe:done:${eventId}`])) === 1;
}
export async function markHandled(eventId) {
  await kv(['SET', `stripe:done:${eventId}`, '1', 'EX', 30 * 86400]);
}
export async function acquire(eventId) {
  return (await kv(['SET', `stripe:lock:${eventId}`, '1', 'NX', 'EX', 120])) === 'OK';
}
export async function release(eventId) {
  try { await kv(['DEL', `stripe:lock:${eventId}`]); } catch (e) { /* expires anyway */ }
}

// A checkout session must map to exactly one code, even if its event is
// processed twice through different paths.
export async function codeForSession(sessionId) {
  return getJSON(`session:${sessionId}`);
}
export async function rememberSession(sessionId, issued) {
  await setJSON(`session:${sessionId}`, { code: issued.code, codes: issued.codes || [issued.code],
                                         expires: issued.expires }, 90 * 86400);
}
