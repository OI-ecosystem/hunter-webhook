// api/_lib/partners.js — partner figures, shared by partner.js and admin.js.
import { kv } from './kv.js';
import { getSettings } from './plans.js';

export const SLUG = /^[a-z0-9][a-z0-9_-]{1,39}$/;

export async function partnerFigures(slug) {
  const [pence, payments, paid] = await Promise.all([
    kv(['GET', `partner:${slug}:pence`]), kv(['GET', `partner:${slug}:payments`]), kv(['GET', `partner:${slug}:paid_pence`])]);
  const settings = await getSettings();
  const pct = settings.partner.share_pct;
  const gross = parseInt(pence, 10) || 0, paidP = parseInt(paid, 10) || 0;
  const share = Math.floor(gross * pct / 100);
  return { payments: parseInt(payments, 10) || 0, gross_pence: gross, share_pct: pct,
           share_pence: share, paid_pence: paidP, owed_pence: Math.max(0, share - paidP) };
}

