// api/_lib/plans.js — which plans are on sale, at what price, and why.
//
// Every plan exists from day one. Each has a switch, kept in Upstash so it
// changes instantly from the admin page with no redeploy:
//   auto  the plan follows its rule (below)
//   on    open now
//   off   closed now
//
// Rules for "auto" (numbers editable on the admin page):
//   Charter   open until 100 places are taken. Optionally also closes when
//             the record reaches N resolved cases (off unless N is set).
//   Standard  opens the moment Charter is closed, for whatever reason.
//   Creator   opens after N paid sign-ups (default 20).
//   Research  opens after N paid sign-ups (default 20).
//   Partner   applications open.
// The Charter cap is a promise ("the first 100"), so even "on" respects it.
//
// Prices are read from Stripe itself, so the site can never show an amount
// that differs from what the customer is charged.
import { kv, getJSON, setJSON } from './kv.js';

export const PLANS = {
  charter:  { name: 'Charter',  seats: 1, env: { monthly: 'STRIPE_PRICE_CHARTER_MONTHLY',  annual: 'STRIPE_PRICE_CHARTER_ANNUAL' } },
  standard: { name: 'Standard', seats: 1, env: { monthly: 'STRIPE_PRICE_STANDARD_MONTHLY', annual: 'STRIPE_PRICE_STANDARD_ANNUAL' } },
  creator:  { name: 'Creator',  seats: 1, env: { monthly: 'STRIPE_PRICE_CREATOR_MONTHLY',  annual: 'STRIPE_PRICE_CREATOR_ANNUAL' } },
  research: { name: 'Research', seats: 3, env: { monthly: 'STRIPE_PRICE_RESEARCH_MONTHLY', annual: 'STRIPE_PRICE_RESEARCH_ANNUAL' } },
};
export const PLAN_KEYS = Object.keys(PLANS);

export const DEFAULTS = {
  charter:  { mode: 'auto', cap: 100, close_at_resolved: 0 },
  standard: { mode: 'auto' },
  creator:  { mode: 'auto', open_at_sales: 20 },
  research: { mode: 'auto', open_at_sales: 20 },
  partner:  { mode: 'auto', share_pct: 30 },
  modules:  {},   // filled from MODULES below
};

// Dashboard modules. Each has a switch for members and one for the public
// pages: on (always shown, with an honest empty state if data is short),
// off (hidden), auto (shown once its minimum-data rule is met; the rule is
// checked by the page against the live feed). Defaults follow Grok's
// design brief of 28 Nov 2026.
export const MODULES = {
  board:            { label: 'The board (hero chart)',           member: 'on',   public: 'off',  rule: 'protocols present' },
  factor_heatmap:   { label: 'Factor heatmap',                   member: 'on',   public: 'off',  rule: 'at least 1 protocol with factors' },
  score_strip:      { label: 'Score by scan and sparklines',     member: 'auto', public: 'off',  rule: 'at least 4 scans of score history' },
  tvl:              { label: 'TVL history and TVL against the market', member: 'auto', public: 'off', rule: 'at least 5 protocols with 7 or more TVL points' },
  calendar:         { label: 'Calendar',                         member: 'on',   public: 'off',  rule: 'at least 1 future dated item' },
  launches:         { label: 'Launches and claims',              member: 'on',   public: 'off',  rule: 'at least 1 dated milestone' },
  safety_watch:     { label: 'Safety watch',                     member: 'auto', public: 'on',   rule: 'any active warning, or a check in the last 24 hours' },
  since_last_visit: { label: 'Since your last visit',            member: 'on',   public: 'off',  rule: 'events carry scan ids' },
  watchlist:        { label: 'Watchlist (this device only)',     member: 'on',   public: 'off',  rule: 'always' },
  funnel:           { label: 'Discovery funnel',                 member: 'auto', public: 'auto', rule: 'funnel present in the latest scan' },
  regime:           { label: 'Top three average score',          member: 'auto', public: 'off',  rule: 'protocols present' },
  record:           { label: 'The record',                       member: 'on',   public: 'on',   rule: 'record present' },
};
for (const [k, m] of Object.entries(MODULES)) DEFAULTS.modules[k] = { member: m.member, public: m.public };
const SETTINGS_KEY = 'settings:plans';
const MODES = ['auto', 'on', 'off'];

export async function getSettings() {
  let saved = {};
  try { saved = (await getJSON(SETTINGS_KEY)) || {}; } catch (e) { /* defaults */ }
  const out = {};
  for (const k of Object.keys(DEFAULTS)) out[k] = { ...DEFAULTS[k], ...(saved[k] || {}) };
  out.modules = {};
  for (const k of Object.keys(MODULES)) out.modules[k] = { ...DEFAULTS.modules[k], ...((saved.modules || {})[k] || {}) };
  return out;
}

// Accepts a partial patch from the admin page; anything not recognised is
// refused rather than stored.
export async function saveSettings(patch) {
  const cur = await getSettings();
  const errors = [];
  const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  for (const [plan, fields] of Object.entries(patch || {})) {
    if (plan === 'modules') {
      for (const [m, aud] of Object.entries(fields || {})) {
        if (!MODULES[m] || typeof aud !== 'object') { errors.push(`unknown module ${m}`); continue; }
        for (const [who, v] of Object.entries(aud)) {
          if ((who === 'member' || who === 'public') && MODES.includes(v)) cur.modules[m][who] = v;
          else errors.push(`modules.${m}.${who}: not allowed`);
        }
      }
      continue;
    }
    if (!cur[plan] || typeof fields !== 'object') { errors.push(`unknown plan ${plan}`); continue; }
    for (const [f, v] of Object.entries(fields)) {
      if (f === 'mode' && MODES.includes(v)) cur[plan].mode = v;
      else if (f === 'cap' && plan === 'charter' && intIn(v, 1, 100000)) cur[plan].cap = v;
      else if (f === 'close_at_resolved' && plan === 'charter' && intIn(v, 0, 10000)) cur[plan].close_at_resolved = v;
      else if (f === 'open_at_sales' && (plan === 'creator' || plan === 'research') && intIn(v, 0, 100000)) cur[plan].open_at_sales = v;
      else if (f === 'share_pct' && plan === 'partner' && intIn(v, 0, 100)) cur[plan].share_pct = v;
      else errors.push(`${plan}.${f}: not allowed`);
    }
  }
  if (errors.length) return { ok: false, errors };
  await setJSON(SETTINGS_KEY, cur);
  return { ok: true, settings: cur };
}

export async function counters() {
  const [taken, sales, summary] = await Promise.all([
    kv(['GET', 'charter:taken']).catch(() => null),
    kv(['GET', 'sales:total']).catch(() => null),
    getJSON('hunter:record_summary').catch(() => null),
  ]);
  return {
    charter_taken: parseInt(taken, 10) || 0,
    sales_total: parseInt(sales, 10) || 0,
    resolved: summary && Number.isInteger(summary.resolved) ? summary.resolved : 0,
  };
}

export function priceIds(planKey) {
  const env = PLANS[planKey].env;
  const id = k => (process.env[env[k]] || '').trim() || null;
  return { monthly: id('monthly'), annual: id('annual') };
}

export function stripeMode() {
  const k = process.env.STRIPE_SECRET_KEY || '';
  return k.startsWith('sk_live_') || k.startsWith('rk_live_') ? 'live'
       : k ? 'test' : 'none';
}

// Pure: the same inputs always give the same answer, so it is tested
// directly. Returns { plan: {open, reason} } plus partner.
export function evaluate(settings, c, priced) {
  const out = {};
  const ch = settings.charter;
  const full = c.charter_taken >= ch.cap;
  const proved = ch.close_at_resolved > 0 && c.resolved >= ch.close_at_resolved;
  if (ch.mode === 'off') out.charter = { open: false, reason: 'switched off' };
  else if (full) out.charter = { open: false, reason: `all ${ch.cap} places taken` };
  else if (ch.mode === 'auto' && proved) out.charter = { open: false, reason: `record reached ${ch.close_at_resolved} resolved cases` };
  else out.charter = { open: true, reason: ch.mode === 'on' ? 'switched on' : `${ch.cap - c.charter_taken} of ${ch.cap} places left` };

  const st = settings.standard;
  out.standard = st.mode === 'on' ? { open: true, reason: 'switched on' }
    : st.mode === 'off' ? { open: false, reason: 'switched off' }
    : out.charter.open ? { open: false, reason: 'opens when Charter closes' }
    : { open: true, reason: 'Charter has closed' };

  for (const k of ['creator', 'research']) {
    const s = settings[k];
    out[k] = s.mode === 'on' ? { open: true, reason: 'switched on' }
      : s.mode === 'off' ? { open: false, reason: 'switched off' }
      : c.sales_total >= s.open_at_sales ? { open: true, reason: `${c.sales_total} paid sign-ups reached ${s.open_at_sales}` }
      : { open: false, reason: `opens at ${s.open_at_sales} paid sign-ups (now ${c.sales_total})` };
  }

  // A plan with no Stripe price set cannot be sold, whatever its switch says.
  for (const k of PLAN_KEYS) {
    if (out[k].open && !(priced[k].monthly || priced[k].annual)) out[k] = { open: false, reason: 'no Stripe price set in Vercel' };
  }
  out.partner = { open: settings.partner.mode !== 'off', reason: settings.partner.mode === 'off' ? 'switched off' : 'applications open' };
  return out;
}

export async function planStates() {
  const [settings, c] = await Promise.all([getSettings(), counters()]);
  const priced = Object.fromEntries(PLAN_KEYS.map(k => [k, priceIds(k)]));
  return { settings, counters: c, priced, states: evaluate(settings, c, priced) };
}

// Amount and interval for a price, from Stripe, cached for an hour.
export async function priceInfo(stripe, id) {
  if (!id) return null;
  const key = `prices:cache:${id}`;
  try { const hit = await getJSON(key); if (hit) return hit; } catch (e) {}
  try {
    const p = await stripe.prices.retrieve(id);
    const info = { amount: p.unit_amount, currency: p.currency, interval: p.recurring?.interval || null, active: p.active !== false };
    try { await setJSON(key, info, 3600); } catch (e) {}
    return info;
  } catch (e) {
    console.error(`price ${id} lookup failed:`, e.message);
    return null;
  }
}

// Every price ID we know -> plan key. Used by the webhook to file a
// purchase under the right plan.
export function planForPrice(priceId) {
  for (const k of PLAN_KEYS) {
    const ids = priceIds(k);
    if (priceId && (priceId === ids.monthly || priceId === ids.annual)) return k;
  }
  return null;
}
