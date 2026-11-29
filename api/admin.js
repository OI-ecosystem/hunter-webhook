// api/admin.js v1.1 — the owner's controls. Every request needs X-Hunter-Key.
// v1.1, 29 Nov 2026: the weekly issues and whether each is public.
//
//   GET                                   everything the admin page shows
//   POST ?action=settings {patch}         plan switches and rule numbers
//   POST ?action=partner {slug, decision} approve or decline an application
//   POST ?action=paid {slug, amount_gbp}  record a payout made to a partner
//
// Settings live in Upstash, so a change takes effect at once with no
// redeploy.
import { kv, getJSON, setJSON } from './_lib/kv.js';
import { cors, jsonBody, keyMatches, randomToken } from './_lib/http.js';
import { PLANS, PLAN_KEYS, MODULES, planStates, saveSettings, stripeMode } from './_lib/plans.js';
import { SLUG, partnerFigures } from './_lib/partners.js';
import { sendOne, partnerEmail, noticeEmail, links } from './_lib/mail.js';
import { issueStatus } from './_lib/issues.js';

export default async function handler(req, res) {
  cors(res, 'GET, POST', 'Content-Type, X-Hunter-Key');
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (!keyMatches(req.headers['x-hunter-key'])) return res.status(401).json({ error: 'Wrong key' });

  if (req.method === 'GET') {
    const { settings, counters, priced, states } = await planStates();
    const [pending, approved, unmapped, renewals, unknown, members, free] = await Promise.all([
      kv(['SMEMBERS', 'partners:pending']), kv(['SMEMBERS', 'partners:approved']),
      kv(['SMEMBERS', 'review:unmapped_prices']), kv(['SMEMBERS', 'review:renewal_without_code']),
      kv(['SMEMBERS', 'review:unknown_partner']), kv(['SCARD', 'list:charter']), kv(['SCARD', 'list:free'])]);
    const apps = async slugs => (await Promise.all((slugs || []).map(s => getJSON(`partner:app:${s}`)))).filter(Boolean);
    const approvedRows = [];
    for (const a of await apps(approved)) approvedRows.push({ ...a, ...(await partnerFigures(a.slug)) });
    return res.status(200).json({
      stripe_mode: stripeMode(),
      settings, counters,
      plans: PLAN_KEYS.map(k => ({ key: k, name: PLANS[k].name, seats: PLANS[k].seats, ...states[k],
                                   price_ids: priced[k] })),
      partner: states.partner,
      modules: Object.entries(MODULES).map(([k, m]) => ({ key: k, label: m.label, rule: m.rule, ...settings.modules[k] })),
      partners_pending: await apps(pending),
      partners: approvedRows,
      members: { paying: members || 0, free_list: free || 0 },
      issues: await issueStatus().catch(e => { console.error('issue status:', e.message); return []; }),
      issues_url: `${links.API_BASE}/issues`,
      review: { unmapped_prices: unmapped || [], renewal_without_code: renewals || [], unknown_partner: unknown || [] },
    });
  }
  if (req.method !== 'POST') return res.status(405).end();
  const action = String(req.query?.action || '');
  const b = jsonBody(req);

  if (action === 'settings') {
    const r = await saveSettings(b.patch);
    return res.status(r.ok ? 200 : 400).json(r);
  }

  if (action === 'partner') {
    const slug = String(b.slug || '');
    if (!SLUG.test(slug)) return res.status(400).json({ error: 'bad slug' });
    const app = await getJSON(`partner:app:${slug}`);
    if (!app) return res.status(404).json({ error: 'no such application' });
    if (b.decision === 'approve') {
      const t = app.token || randomToken(18);
      Object.assign(app, { status: 'approved', approved: new Date().toISOString(), token: t });
      await setJSON(`partner:app:${slug}`, app);
      await kv(['SET', `partner:token:${t}`, slug]);
      await kv(['SREM', 'partners:pending', slug]);
      await kv(['SADD', 'partners:approved', slug]);
      const { settings } = await planStates();
      await sendOne({ to: app.email, ...partnerEmail({ name: app.name, link: `${links.SITE}/?partner=${slug}`,
        statsUrl: `${links.SITE}/partner.html?t=${t}`, sharePct: settings.partner.share_pct }) }, `partner-approved-${slug}`);
      return res.status(200).json({ ok: true, status: 'approved' });
    }
    if (b.decision === 'decline') {
      // The record is deleted so the link name is free again; nobody has been paid on it.
      await kv(['DEL', `partner:app:${slug}`]);
      await kv(['SREM', 'partners:pending', slug]);
      try {
        await sendOne({ to: app.email, ...noticeEmail('Your Hunter partner application',
          [`Thank you for applying, ${app.name}. We are not able to offer a partner licence right now.`]) });
      } catch (e) { console.error('decline notice failed (non-fatal):', e.message); }
      return res.status(200).json({ ok: true, status: 'declined' });
    }
    return res.status(400).json({ error: "decision must be 'approve' or 'decline'" });
  }

  if (action === 'paid') {
    const slug = String(b.slug || '');
    const pence = Math.round(Number(b.amount_gbp) * 100);
    if (!SLUG.test(slug) || !(pence > 0) || pence > 10000000) return res.status(400).json({ error: 'bad slug or amount' });
    const app = await getJSON(`partner:app:${slug}`);
    if (!app || app.status !== 'approved') return res.status(404).json({ error: 'not an approved partner' });
    await kv(['INCRBY', `partner:${slug}:paid_pence`, pence]);
    await kv(['RPUSH', `partner:${slug}:payouts`, JSON.stringify({ pence, at: new Date().toISOString() })]);
    return res.status(200).json({ ok: true, ...(await partnerFigures(slug)) });
  }
  return res.status(400).json({ error: 'unknown action' });
}
