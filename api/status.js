// api/status.js v2.1 — what is on sale, for the pricing page; and, since
// 29 Nov 2026, the public weekly-issue pages (one function serves both, to
// stay inside Vercel Hobby's limit of 12).
//
//   GET ?view=plans    every plan: open or not, and its prices from Stripe
//   GET ?view=charter  (older pages) Charter places left
//   GET ?view=issues | issue&id=YYYY-MM-DD | sitemap | rss | robots
//       HTML and XML pages, reached through the rewrites in vercel.json:
//       /issues, /issues/<date>, /sitemap.xml, /issues/feed.xml, /robots.txt
//
// Reasons a plan is closed, and counts other than Charter places, are for
// the admin page only.
import Stripe from 'stripe';
import { cors } from './_lib/http.js';
import { PLANS, PLAN_KEYS, planStates, priceInfo, stripeMode } from './_lib/plans.js';
import { allIssues, isPublic, publicFrom, issuePage, indexPage, notFoundPage, sitemap, rss, robots } from './_lib/issues.js';

const PAGE_VIEWS = new Set(['issues', 'issue', 'sitemap', 'rss', 'robots']);

async function pages(view, req, res) {
  const send = (code, type, body, maxAge = 3600) => {
    res.setHeader('Content-Type', type);
    res.setHeader('Cache-Control', `public, max-age=300, s-maxage=${maxAge}`);
    return res.status(code).send(body);
  };
  if (view === 'robots') return send(200, 'text/plain; charset=utf-8', robots(), 86400);
  let all;
  try { all = await allIssues(); }
  catch (e) { console.error('issues unavailable:', e.message); return send(503, 'text/plain; charset=utf-8', 'Temporarily unavailable', 60); }
  const pub = all.filter(r => isPublic(r));                       // newest first
  if (view === 'sitemap') return send(200, 'application/xml; charset=utf-8', sitemap(pub));
  if (view === 'rss') return send(200, 'application/rss+xml; charset=utf-8', rss(pub));
  if (view === 'issues') {
    const waiting = all.filter(r => !isPublic(r) && !(r.flagged || []).length).map(r => publicFrom(r.id)).sort();
    return send(200, 'text/html; charset=utf-8', indexPage(pub, waiting[0]));
  }
  const id = String(req.query?.id || '');
  const i = pub.findIndex(r => r.id === id);
  if (i < 0) return send(404, 'text/html; charset=utf-8', notFoundPage(), 300);
  return send(200, 'text/html; charset=utf-8', issuePage(pub[i], pub[i + 1], pub[i - 1]));
}

export default async function handler(req, res) {
  cors(res, 'GET');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).end();
  const view = String(req.query?.view || 'plans');
  if (PAGE_VIEWS.has(view)) return pages(view, req, res);
  const { settings, counters, priced, states } = await planStates();
  const cap = settings.charter.cap;
  const charter = { open: states.charter.open, taken: counters.charter_taken, cap,
                    remaining: Math.max(0, cap - counters.charter_taken) };
  res.setHeader('Cache-Control', 'public, max-age=120');

  if (view === 'charter') return res.status(200).json(charter);
  if (view !== 'plans') return res.status(400).json({ error: "view must be 'plans' or 'charter'" });

  const mode = stripeMode();
  const stripe = mode === 'none' ? null : new Stripe(process.env.STRIPE_SECRET_KEY);
  const plans = [];
  for (const k of PLAN_KEYS) {
    const [m, a] = stripe ? await Promise.all([priceInfo(stripe, priced[k].monthly), priceInfo(stripe, priced[k].annual)]) : [null, null];
    plans.push({ key: k, name: PLANS[k].name, seats: PLANS[k].seats, open: states[k].open,
                 monthly: m && m.active ? { amount: m.amount, currency: m.currency } : null,
                 annual: a && a.active ? { amount: a.amount, currency: a.currency } : null,
                 ...(k === 'charter' ? { taken: charter.taken, cap, remaining: charter.remaining } : {}) });
  }
  return res.status(200).json({
    selling: mode === 'live',          // false while Stripe is in test mode: the page shows "opens shortly"
    partner_open: states.partner.open,
    partner_share_pct: settings.partner.share_pct,
    // Public-page module switches (the free page reads these).
    modules_public: Object.fromEntries(Object.entries(settings.modules).map(([k, v]) => [k, v.public])),
    plans,
  });
}
