// api/_lib/http.js — request helpers shared by every endpoint.
import crypto from 'crypto';

export function clientIp(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
}

export function cors(res, methods, headers = 'Content-Type') {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', `${methods}, OPTIONS`);
  res.setHeader('Access-Control-Allow-Headers', headers);
}

export async function rawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export function jsonBody(req) {
  const b = req.body;
  if (!b) return {};
  if (typeof b === 'string') { try { return JSON.parse(b); } catch (e) { return {}; } }
  return b;
}

// Constant-time comparison for the shared server key. A plain !== leaks,
// through timing, how many leading characters of a guess were right.
export function keyMatches(provided) {
  const secret = String(process.env.HUNTER_KEY || '');
  if (!secret) return false;                    // fail closed when unset
  const a = Buffer.from(String(provided || ''));
  const b = Buffer.from(secret);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}
