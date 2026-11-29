// api/generate-code.js v2.0 — ADMIN ONLY: issue a complimentary code.
//
// Until 28 Nov this endpoint had no authentication. Anyone could POST an
// email and "tier":"Pro" and be emailed a working code. Purchases no
// longer pass through here at all (the Stripe handler calls the library
// directly); this remains only so Garry can comp access, e.g. a Desk
// sample for a publisher, and it requires the server key.
import { issueCode } from './_lib/codes.js';
import { welcomeEmail, sendOne } from './_lib/mail.js';
import { normaliseEmail } from './_lib/lists.js';
import { jsonBody, keyMatches } from './_lib/http.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  if (!keyMatches(req.headers['x-hunter-key'])) return res.status(401).json({ error: 'Unauthorised' });
  const { email, tier = 'Charter', days = 30, send_email = true } = jsonBody(req);
  const e = normaliseEmail(email);
  if (!e) return res.status(400).json({ error: 'valid email required' });
  const d = Math.min(Math.max(parseInt(days, 10) || 30, 1), 400);
  const issued = await issueCode({ email: e, tier, days: d, source: 'admin' });
  if (send_email) await sendOne({ to: e, ...welcomeEmail(issued.code, tier, issued.expires) });
  return res.status(200).json({ code: issued.code, expires: issued.expires.toISOString(), emailed: !!send_email });
}
