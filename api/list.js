// api/list.js v1.0 — the free weekly email: subscribe, confirm, unsubscribe.
//
//   POST ?action=subscribe   {email}       sends a confirmation email
//   POST ?action=confirm     {t}           confirms (double opt-in)
//   POST ?action=unsubscribe {t, scope}    scope 'alerts' or 'all'
//
// Until 28 Nov the site had no way to capture anyone: the Free button
// scrolled back to the top of the page. Double opt-in is required so an
// address can only be added by its owner.
import { kv, getJSON, setJSON, hit } from './_lib/kv.js';
import { clientIp, cors, jsonBody, randomToken } from './_lib/http.js';
import { normaliseEmail, getMember, addToList, unsubscribe } from './_lib/lists.js';
import { confirmEmail, sendOne, links } from './_lib/mail.js';

const OK = { ok: true, message: 'Check your inbox for a confirmation link.' };

export default async function handler(req, res) {
  cors(res, 'POST');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const action = String(req.query?.action || '');
  const body = jsonBody(req);

  if (action === 'subscribe') {
    const email = normaliseEmail(body.email);
    if (!email) return res.status(400).json({ ok: false, error: 'Please enter a valid email address.' });
    const ipN = await hit(`ratelimit:sub:ip:${clientIp(req)}`, 600);
    const emN = await hit(`ratelimit:sub:email:${email}`, 86400);
    if ((ipN !== null && ipN > 5) || (emN !== null && emN > 3)) {
      return res.status(429).json({ ok: false, error: 'Too many requests. Please try again later.' });
    }
    // The same reply whether or not the address is already on the list,
    // so the form cannot be used to test who subscribes.
    const m = await getMember(email);
    if (m && m.lists.includes('free')) return res.status(200).json(OK);
    const t = randomToken(18);
    await setJSON(`pending:${t}`, { email, created: new Date().toISOString() }, 3 * 86400);
    try {
      await sendOne({ to: email, ...confirmEmail(`${links.SITE}/confirm.html?t=${t}`) });
    } catch (e) {
      console.error('confirmation send failed:', e.message);
      return res.status(503).json({ ok: false, error: 'We could not send the email just now. Please try again.' });
    }
    return res.status(200).json(OK);
  }

  if (action === 'confirm') {
    const t = String(body.t || '').slice(0, 64);
    const p = t && await getJSON(`pending:${t}`);
    if (!p) return res.status(400).json({ ok: false, error: 'This link has expired or was already used.' });
    await addToList(p.email, 'free', { confirmed: new Date().toISOString() });
    await kv(['DEL', `pending:${t}`]);
    return res.status(200).json({ ok: true, message: "You're on the list. Hunter's weekly email comes once a week, and safety warnings as soon as they are published." });
  }

  if (action === 'unsubscribe') {
    const scope = body.scope === 'alerts' ? 'alerts' : 'all';
    const r = await unsubscribe(body.t, scope);
    if (!r) return res.status(400).json({ ok: false, error: 'This unsubscribe link is not valid.' });
    return res.status(200).json({ ok: true, message: scope === 'alerts'
      ? 'Alert emails stopped. You will still receive the weekly issue.'
      : 'Unsubscribed. You will receive no further newsletters or alerts.' });
  }
  return res.status(400).json({ ok: false, error: 'Unknown action' });
}
