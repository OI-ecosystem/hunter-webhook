// api/checkout.js v2.0 — start a purchase, or open a member's Stripe portal.
//
//   POST {plan, interval:'monthly'|'annual', partner?}  -> {url} Stripe Checkout
//   POST ?action=portal {code}                          -> {url} Stripe portal
//
// Which plans can be bought is decided in one place (_lib/plans.js), the
// same place the pricing page and admin page read, so they cannot disagree.
//
// While Stripe is in TEST mode only the owner can buy (the admin page sends
// the server key). A stranger on the pricing page cannot use the public
// test card to get a working code.
import Stripe from 'stripe';
import { hit, getJSON } from './_lib/kv.js';
import { checkAccessCode, codeKey, cleanCode } from './_lib/access.js';
import { clientIp, cors, jsonBody, keyMatches } from './_lib/http.js';
import { PLANS, planStates, stripeMode } from './_lib/plans.js';
import { links } from './_lib/mail.js';

export default async function handler(req, res) {
  cors(res, 'POST', 'Content-Type, X-Hunter-Key');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const n = await hit(`ratelimit:checkout:${clientIp(req)}`, 600);
  if (n !== null && n > 10) return res.status(429).json({ error: 'Too many attempts. Please try again shortly.' });

  // A member opens Stripe's own portal to update a card or cancel. The
  // customer is looked up from their code, so nobody can open another's.
  if (String(req.query?.action || '') === 'portal') {
    const code = cleanCode(jsonBody(req).code);
    const ok = await checkAccessCode(code, clientIp(req));
    if (!ok.ok) return res.status(401).json({ error: ok.error });
    const rec = await getJSON(codeKey(code));
    if (!rec || !rec.customerId) {
      return res.status(404).json({ error: 'This code is not linked to a paid membership.' });
    }
    try {
      const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
      const portal = await stripe.billingPortal.sessions.create({
        customer: rec.customerId, return_url: links.DASHBOARD });
      return res.status(200).json({ url: portal.url });
    } catch (e) {
      console.error('portal failed:', e.message);
      return res.status(502).json({ error: 'Membership management is unavailable right now.' });
    }
  }

  const { plan, interval, partner } = jsonBody(req);
  const admin = keyMatches(req.headers['x-hunter-key']);
  const mode = stripeMode();
  if (mode === 'none' || (mode === 'test' && !admin)) {
    return res.status(503).json({ error: 'Membership opens shortly.' });
  }
  if (!PLANS[plan]) return res.status(400).json({ error: 'Unknown plan.' });

  const { states, priced } = await planStates();
  if (!states[plan].open) {
    return res.status(409).json({ error: `${PLANS[plan].name} is not open right now.`,
                                  ...(admin ? { reason: states[plan].reason } : {}) });
  }
  const price = interval === 'annual' ? priced[plan].annual : priced[plan].monthly;
  if (!price) return res.status(400).json({ error: `${PLANS[plan].name} has no ${interval === 'annual' ? 'annual' : 'monthly'} option.` });

  const ref = /^[a-z0-9_-]{2,40}$/i.test(String(partner || '')) ? String(partner).toLowerCase() : undefined;
  try {
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      line_items: [{ price, quantity: 1 }],
      allow_promotion_codes: true,
      client_reference_id: ref,
      metadata: { plan },
      subscription_data: { metadata: { plan, ...(ref ? { partner: ref } : {}) } },
      success_url: `${links.SITE}/pricing.html?paid=1`,
      cancel_url: `${links.SITE}/pricing.html`,
    });
    return res.status(200).json({ url: session.url });
  } catch (e) {
    console.error('checkout create failed:', e.message);
    return res.status(502).json({ error: 'Checkout is unavailable right now. Please try again.' });
  }
}
