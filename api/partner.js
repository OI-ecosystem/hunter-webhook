// api/partner.js v1.0 — the free Partner licence.
//
//   POST ?action=apply {name, email, slug, url, note}   apply (approval by Garry)
//   GET  ?action=stats&t=<token>                         a partner's own figures
//
// Flow: a publisher applies; Garry approves on the admin page; the partner is
// emailed their link (…?partner=slug) and a private earnings page. Only an
// approved partner's referrals earn a share (see creditPartner in
// stripe-handler.js). Payouts are made by hand and recorded on the admin page.
import { kv, getJSON, setJSON, hit } from './_lib/kv.js';
import { clientIp, cors, jsonBody } from './_lib/http.js';
import { normaliseEmail } from './_lib/lists.js';
import { getSettings } from './_lib/plans.js';
import { SLUG, partnerFigures } from './_lib/partners.js';
import { sendOne, noticeEmail, links } from './_lib/mail.js';

const clean = (v, n) => String(v || '').trim().slice(0, n);

export default async function handler(req, res) {
  cors(res, 'GET, POST');
  if (req.method === 'OPTIONS') return res.status(200).end();
  const action = String(req.query?.action || '');

  if (action === 'apply' && req.method === 'POST') {
    const settings = await getSettings();
    if (settings.partner.mode === 'off') return res.status(409).json({ ok: false, error: 'Partner applications are closed right now.' });
    const n = await hit(`ratelimit:partner:${clientIp(req)}`, 3600);
    if (n !== null && n > 5) return res.status(429).json({ ok: false, error: 'Too many requests. Please try again later.' });
    const b = jsonBody(req);
    const email = normaliseEmail(b.email);
    const slug = clean(b.slug, 40).toLowerCase();
    const name = clean(b.name, 80);
    if (!name) return res.status(400).json({ ok: false, error: 'Please give the name of your publication or channel.' });
    if (!email) return res.status(400).json({ ok: false, error: 'Please enter a valid email address.' });
    if (!SLUG.test(slug)) return res.status(400).json({ ok: false, error: 'Your link name can use letters, numbers, - and _, 2 to 40 characters.' });
    const app = { slug, name, email, url: clean(b.url, 200), note: clean(b.note, 600),
                  status: 'pending', applied: new Date().toISOString() };
    // NX: a link name can only ever belong to one partner.
    const created = await kv(['SET', `partner:app:${slug}`, JSON.stringify(app), 'NX']);
    if (created !== 'OK') return res.status(409).json({ ok: false, error: 'That link name is taken. Please choose another.' });
    await kv(['SADD', 'partners:pending', slug]);
    try {
      await sendOne({ to: email, ...noticeEmail('Your Hunter partner application',
        [`Thank you, ${name}. Your application for the link name "${slug}" has been received.`,
         'You will hear back by email, usually within two working days.']) });
      if (process.env.ADMIN_EMAIL) {
        await sendOne({ to: process.env.ADMIN_EMAIL, ...noticeEmail(`Partner application: ${name}`,
          [`${name} (${email}) applied for "${slug}".`, app.url ? `Audience: ${app.url}` : '', app.note,
           'Approve or decline on the admin page.'].filter(Boolean)) });
      }
    } catch (e) { console.error('partner notice failed (non-fatal):', e.message); }
    return res.status(200).json({ ok: true, message: 'Application received. You will hear back by email, usually within two working days.' });
  }

  if (action === 'stats' && req.method === 'GET') {
    res.setHeader('Cache-Control', 'private, no-store');
    const t = clean(req.query?.t, 64);
    const n = await hit(`ratelimit:partnerstats:${clientIp(req)}`, 600);
    if (n !== null && n > 60) return res.status(429).json({ ok: false, error: 'Too many requests.' });
    const slug = t ? await kv(['GET', `partner:token:${t}`]) : null;
    const app = slug ? await getJSON(`partner:app:${slug}`) : null;
    if (!app || app.status !== 'approved') return res.status(404).json({ ok: false, error: 'This link is not valid.' });
    return res.status(200).json({ ok: true, name: app.name, slug, link: `${links.SITE}/?partner=${slug}`,
                                  since: app.approved, ...(await partnerFigures(slug)) });
  }
  return res.status(400).json({ ok: false, error: 'Unknown action.' });
}
