// api/validate-code.js v2.0 — dashboard login.
//
// v2.0 (28 Nov 2026): uses the shared check in _lib/access.js, the same
// one /api/feed uses, so login and data access can never disagree. Codes
// are read from code:<CODE>. Demo codes only from the DEMO_CODES env var:
// until this version five were hardcoded in this PUBLIC repository and
// gave anyone free paid access.
import { checkAccessCode } from './_lib/access.js';
import { clientIp, cors, jsonBody } from './_lib/http.js';

export default async function handler(req, res) {
  cors(res, 'POST');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { code } = jsonBody(req);
  if (!code) return res.status(400).json({ valid: false, error: 'No code provided' });

  const r = await checkAccessCode(code, clientIp(req));
  if (!r.ok) return res.status(200).json({ valid: false, error: r.error });
  return res.status(200).json({
    valid: true, tier: r.tier, expires: r.expires.toISOString().slice(0, 10),
    daysLeft: r.daysLeft, demo: !!r.demo,
  });
}
