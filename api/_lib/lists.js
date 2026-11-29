// api/_lib/lists.js — who receives what by email.
//
//   list:free     confirmed free-list addresses (weekly issue, a week late)
//   list:charter  paying members (weekly issue on time, plus alerts)
//   member:<email> one record per address: lists, alert preference,
//                 unsubscribe token
//   unsub:<token>  -> email
//
// Membership of list:charter is necessary but not sufficient: at send time
// a member's access code must still be valid, so a lapsed subscription
// stops receiving member email without anyone having to remember to
// remove them.

import { kv, getJSON, setJSON } from './kv.js';
import { randomToken } from './http.js';

export function normaliseEmail(e) {
  const s = String(e || '').trim().toLowerCase();
  if (s.length < 6 || s.length > 254) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) ? s : null;
}

export async function getMember(email) { return getJSON(`member:${email}`); }

async function saveMember(m) { await setJSON(`member:${m.email}`, m); return m; }

export async function ensureMember(email) {
  let m = await getMember(email);
  if (!m) {
    m = { email, lists: [], alerts: true, unsub: randomToken(18),
          created: new Date().toISOString() };
    await kv(['SET', `unsub:${m.unsub}`, email]);
  }
  return m;
}

export async function addToList(email, list, extra = {}) {
  const e = normaliseEmail(email);
  if (!e) throw new Error(`invalid email for list ${list}`);
  const m = await ensureMember(e);
  if (!m.lists.includes(list)) m.lists.push(list);
  Object.assign(m, extra, { updated: new Date().toISOString() });
  await saveMember(m);
  await kv(['SADD', `list:${list}`, e]);
  return m;
}

// scope 'alerts' stops alert emails only; 'all' stops every non-
// transactional email (issues and alerts). Receipts and access codes
// are transactional and still go out.
export async function unsubscribe(token, scope = 'all') {
  const email = await kv(['GET', `unsub:${String(token || '').slice(0, 64)}`]);
  if (!email) return null;
  const m = await getMember(email);
  if (!m) return null;
  if (scope === 'alerts') {
    m.alerts = false;
  } else {
    for (const l of m.lists) await kv(['SREM', `list:${l}`, email]);
    m.lists = []; m.alerts = false; m.unsubscribed = new Date().toISOString();
  }
  await saveMember(m);
  return { email, scope };
}

// One MGET per hundred members rather than one round trip each, so a list
// of a few thousand still reads well inside a function's time limit.
export async function listMembers(list) {
  const emails = (await kv(['SMEMBERS', `list:${list}`])) || [];
  const out = [];
  for (let i = 0; i < emails.length; i += 100) {
    const chunk = emails.slice(i, i + 100);
    const vals = (await kv(['MGET', ...chunk.map(e => `member:${e}`)])) || [];
    vals.forEach(v => { if (v) { try { out.push(typeof v === 'string' ? JSON.parse(v) : v); } catch (e) {} } });
  }
  return out;
}
