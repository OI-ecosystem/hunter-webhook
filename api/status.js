// api/status.js v2.0 — what is on sale, for the pricing page.
//
//   GET ?view=plans    every plan: open or not, and its prices from Stripe
//   GET ?view=charter  (older pages) Charter places left
//
// Reasons a plan is closed, and counts other than Charter places, are for
// the admin page only.
import Stripe from 'stripe';
import { cors } from './_lib/http.js';
import { PLANS, PLAN_KEYS, planStates, priceInfo, stripeMode } from './_lib/plans.js';

export default async function handler(req, res) {
  cors(res, 'GET');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).end();
  const view = String(req.query?.view || 'plans');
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
