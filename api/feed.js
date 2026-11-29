// api/feed.js v1.1 — the subscriber feed.
//
// POST  from hunter_app.py, authenticated with X-Hunter-Key: stores the
//       full scan (current research, routes, deadlines, briefing, record).
// GET   from the dashboard, authenticated with X-Access-Code: returns it.
// GET   server to server, authenticated with X-Hunter-Key (v1.1, 29 Nov
//       2026): rcloop-proxy's /api/ai-paid reads it to build a paid 1LINE
//       Crypto report after the Lemon Squeezy order is confirmed. The key
//       never reaches a browser.
//
// This is what the paid product IS. Until 28 Nov all of it was served by
// a public endpoint with no authentication; now the public endpoint gets
// an allowlisted subset and this is the only route to the rest.
import { checkAccessCode } from './_lib/access.js';
import { kv, getJSON } from './_lib/kv.js';
import { clientIp, cors, jsonBody, keyMatches } from './_lib/http.js';
import { getSettings, MODULES } from './_lib/plans.js';

export const config = { api: { bodyParser: { sizeLimit: '2mb' } } };
const KEY = 'hunter:subscriber';

export default async function handler(req, res) {
  cors(res, 'GET, POST', 'Content-Type, X-Access-Code, X-Hunter-Key');
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method === 'POST') {
    if (!keyMatches(req.headers['x-hunter-key'])) return res.status(401).json({ error: 'Unauthorised' });
    const body = jsonBody(req);
    if (!Array.isArray(body.protocols) || body.schema !== 'subscriber-1.0') {
      return res.status(400).json({ error: 'subscriber-1.0 payload with protocols required' });
    }
    const storedAt = new Date().toISOString();
    try {
      await kv(['SET', KEY, JSON.stringify({ payload: body, storedAt })]);
      // A small copy of the record's headline numbers, so the plan rules
      // (e.g. "close Charter at 20 resolved cases") never load the full feed.
      const r = body.record || {};
      if (Number.isInteger(r.resolved)) {
        await kv(['SET', 'hunter:record_summary', JSON.stringify({ resolved: r.resolved, denominator: r.denominator, at: storedAt })]);
      }
    } catch (e) {
      console.error('feed store failed:', e.message);
      return res.status(503).json({ error: 'store unavailable' });
    }
    return res.status(200).json({ status: 'stored', stored_at: storedAt.replace('T', ' ').slice(0, 16) + ' UTC',
                                  kept_in: 'store', count: body.protocols.length });
  }

  if (req.method === 'GET' && req.headers['x-hunter-key']) {
    if (!keyMatches(req.headers['x-hunter-key'])) return res.status(401).json({ error: 'Unauthorised' });
    let saved;
    try { saved = await getJSON(KEY); }
    catch (e) { return res.status(503).json({ status: 'error', error: 'Feed temporarily unavailable.' }); }
    if (!saved) return res.status(200).json({ status: 'pending', protocols: [] });
    return res.status(200).json({ ...saved.payload, stored_at: saved.storedAt, access: { tier: 'server' } });
  }

  if (req.method === 'GET') {
    const r = await checkAccessCode(req.headers['x-access-code'], clientIp(req));
    if (!r.ok) return res.status(r.status || 401).json({ status: 'denied', error: r.error });
    let saved;
    try { saved = await getJSON(KEY); }
    catch (e) { return res.status(503).json({ status: 'error', error: 'Feed temporarily unavailable.' }); }
    if (!saved) return res.status(200).json({ status: 'pending', protocols: [] });
    // Which dashboard modules members see. Read at request time, so a switch
    // changed on the admin page applies on the next page load.
    let modules = {};
    try {
      const st = await getSettings();
      for (const [k, m] of Object.entries(MODULES)) modules[k] = { mode: st.modules[k].member, rule: m.rule };
    } catch (e) { modules = null; }
    return res.status(200).json({
      ...saved.payload, stored_at: saved.storedAt, modules,
      access: { tier: r.tier, expires: r.expires.toISOString().slice(0, 10), daysLeft: r.daysLeft },
    });
  }
  return res.status(405).json({ error: 'Method not allowed' });
}
