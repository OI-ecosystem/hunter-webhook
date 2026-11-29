// api/_lib/stripe-handler.js — the one Stripe webhook handler.
//
// Both /api/stripe-webhook and /api/webhook import this, so the purchase
// works whichever URL Stripe is configured to call. Until 28 Nov there
// were two different handlers: /api/webhook imported a package that was
// never installed and issued codes the validator rejects.
//
// Fixes in this version:
//   - tier comes from the PRICE (line items are expanded explicitly; the
//     webhook payload omits them, which made annual plans fall through to
//     an amount check and be filed as Pro);
//   - access runs to the end of the PAID PERIOD plus a short grace, not a
//     flat 30 days, so annual members are not cut off after a month;
//   - renewals extend the SAME code instead of minting a new one;
//   - a Stripe retry can never issue a second code or a second email;
//   - code issuing is a library call, not an open HTTP endpoint.

import Stripe from 'stripe';
import { rawBody } from './http.js';
import { kv, getJSON } from './kv.js';
import { issueSeats, extendForCustomer, alreadyHandled, markHandled,
         acquire, release, codeForSession, rememberSession } from './codes.js';
import { PLANS, planForPrice } from './plans.js';
import { welcomeEmail, sendOne } from './mail.js';
import { addToList } from './lists.js';

// Price IDs live in the Vercel environment (see plans.js), so a new price
// never needs a code change. The two legacy IDs stay mapped so any historic
// test purchase still resolves.
const LEGACY = {
  price_1Tax6tCPEYT0QuWDzka6GrVn: 'standard',   // the old £49, superseded
  price_1TaxC5CPEYT0QuWDTG955MgO: 'charter',    // the old £149 Pro, archived 27 Nov
};
function planFor(priceId, session) {
  return planForPrice(priceId) || LEGACY[priceId]
      || (PLANS[session?.metadata?.plan] ? session.metadata.plan : null);
}

function cleanPartner(v) {
  const s = String(v || '').trim().toLowerCase();
  return /^[a-z0-9_-]{2,40}$/.test(s) ? s : null;
}

// API versions differ on where the paid-period end lives.
function periodEndOf(sub) {
  if (!sub || typeof sub !== 'object') return null;
  return sub.current_period_end
      || sub.items?.data?.[0]?.current_period_end
      || null;
}

async function partnerFromSession(stripe, session) {
  const direct = cleanPartner(session.client_reference_id) || cleanPartner(session.metadata?.partner);
  if (direct) return direct;
  try {
    const promo = session.discounts?.[0]?.promotion_code;
    if (!promo) return null;
    const pc = typeof promo === 'string' ? await stripe.promotionCodes.retrieve(promo) : promo;
    return cleanPartner(pc?.metadata?.partner);
  } catch (e) {
    console.error('partner lookup failed (non-fatal):', e.message);
    return null;
  }
}

// Only an approved partner earns a share. A slug nobody has applied for
// (someone typing ?partner=anything) is noted for review, never paid.
async function creditPartner(partner, pence, ref) {
  if (!partner || !pence) return;
  try {
    const app = await getJSON(`partner:app:${partner}`);
    if (!app || app.status !== 'approved') {
      await kv(['SADD', 'review:unknown_partner', `${partner} ${ref}`]);
      return;
    }
    await kv(['INCRBY', `partner:${partner}:pence`, pence]);
    await kv(['INCR', `partner:${partner}:payments`]);
  } catch (e) { console.error('partner credit failed (non-fatal):', e.message); }
}

async function onCheckout(stripe, event) {
  const s0 = event.data.object;
  // Re-fetch with line items and subscription expanded: the event payload
  // carries neither, which is why tier detection used to fall back on price.
  const session = await stripe.checkout.sessions.retrieve(s0.id,
    { expand: ['line_items', 'subscription'] });

  if (session.payment_status && session.payment_status !== 'paid'
      && session.payment_status !== 'no_payment_required') {
    console.log(`checkout ${session.id} not paid (${session.payment_status}) - no code`);
    return;
  }
  const email = session.customer_details?.email || session.customer_email;
  if (!email) throw new Error(`no email on session ${session.id}`);

  // Every step below is idempotent on its own marker, so a Stripe retry
  // resumes exactly where a failure happened. Before this, a retry after a
  // failed welcome email found the code already issued, returned early,
  // and the customer was never sent the code they had paid for.
  let issued = await codeForSession(session.id);
  let tier, partner, plan;
  if (issued) {
    const rec = await getJSON(`code:${issued.code}`);
    tier = rec?.tier || 'Charter'; partner = rec?.partner || null;
    plan = Object.keys(PLANS).find(k => PLANS[k].name === tier) || 'charter';
    issued = { code: issued.code, codes: issued.codes || [issued.code], expires: new Date(issued.expires) };
  } else {
    const priceId = session.line_items?.data?.[0]?.price?.id;
    plan = planFor(priceId, session);
    if (!plan) {
      // They paid. Never refuse access over our own configuration gap;
      // issue Charter and record the price for review.
      console.error(`UNMAPPED PRICE ${priceId} on ${session.id} - issuing Charter`);
      await kv(['SADD', 'review:unmapped_prices', String(priceId)]);
      plan = 'charter';
    }
    tier = PLANS[plan].name;
    const sub = typeof session.subscription === 'object' ? session.subscription : null;
    partner = await partnerFromSession(stripe, session);
    issued = await issueSeats({
      email, tier, partner,
      customerId: session.customer || null,
      subscriptionId: sub?.id || session.subscription || null,
      periodEnd: periodEndOf(sub),
      // A test-mode purchase gets a working code for one day only, so the
      // joint test leaves no lasting free access behind.
      days: event.livemode ? null : 1,
      source: event.livemode ? 'stripe' : 'stripe-test',
    }, PLANS[plan].seats);
    await rememberSession(session.id, issued);
  }

  // Test-mode purchases never take a Charter place or earn a partner share.
  if (event.livemode && (await kv(['SET', `sale:counted:${session.id}`, '1', 'NX'])) === 'OK') {
    await kv(['INCR', 'sales:total']);            // drives the Creator / Research auto rule
    if (plan === 'charter') await kv(['INCR', 'charter:taken']);
  }
  if (event.livemode && partner && (await kv(['SET', `partner:credited:${session.id}`, '1', 'NX'])) === 'OK') {
    await creditPartner(partner, session.amount_total, session.id);
  }
  await addToList(email, 'charter', { code: issued.code });

  if (!(await kv(['EXISTS', `welcome:sent:${session.id}`]))) {
    await sendOne({ to: email, ...welcomeEmail(issued.codes || [issued.code], tier, issued.expires) },
                  `welcome-${session.id}`);
    await kv(['SET', `welcome:sent:${session.id}`, '1', 'EX', 90 * 86400]);
  }
  console.log(`issued ${(issued.codes || [issued.code]).join(', ')} (${tier}${partner ? ', partner ' + partner : ''}) to ${email}`);
}

async function onInvoicePaid(event) {
  const inv = event.data.object;
  if (inv.billing_reason !== 'subscription_cycle') return;   // first payment handled at checkout
  const line = inv.lines?.data?.[0];
  const periodEnd = line?.period?.end || null;
  const extended = inv.customer ? await extendForCustomer(inv.customer, periodEnd) : null;
  if (!extended) {
    console.error(`renewal for ${inv.customer} but no code on file - needs manual issue`);
    await kv(['SADD', 'review:renewal_without_code', String(inv.customer)]);
    return;
  }
  const cust = await getJSON(`customer:${inv.customer}`);
  if (event.livemode && cust?.partner && (await kv(['SET', `partner:credited:${inv.id}`, '1', 'NX'])) === 'OK') {
    await creditPartner(cust.partner, inv.amount_paid, inv.id);
  }
  console.log(`renewed ${extended.code} to ${extended.expires.toISOString()}`);
}

export async function handleStripe(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

  let event;
  try {
    const body = await rawBody(req);
    event = stripe.webhooks.constructEvent(body, req.headers['stripe-signature'],
                                           process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('signature verification failed:', err.message);
    return res.status(400).json({ error: 'bad signature' });
  }

  try {
    if (await alreadyHandled(event.id)) return res.status(200).json({ received: true, duplicate: true });
    if (!(await acquire(event.id))) return res.status(503).json({ error: 'in progress, retry' });
  } catch (e) {
    console.error('store unavailable:', e.message);
    return res.status(503).json({ error: 'store unavailable, retry' });
  }

  try {
    if (event.type === 'checkout.session.completed') await onCheckout(stripe, event);
    else if (event.type === 'invoice.payment_succeeded') await onInvoicePaid(event);
    // customer.subscription.deleted: nothing to do. Access already runs to
    // the end of the period the customer paid for, then lapses by itself.
    await markHandled(event.id);
    return res.status(200).json({ received: true });
  } catch (err) {
    // Not marked handled, so Stripe retries. A paid customer must never be
    // silently left without a code because one dependency had a bad minute.
    console.error(`handling ${event.type} ${event.id} failed:`, err.message);
    return res.status(500).json({ error: 'handler failed, will retry' });
  } finally {
    await release(event.id);
  }
}
