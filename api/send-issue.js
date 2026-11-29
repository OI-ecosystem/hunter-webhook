// api/send-issue.js v1.1 — server-triggered email to the lists.
// v1.1, 29 Nov 2026: every dated issue is also kept for the public issue
// pages (published seven days later), and its wording is tidied first, so
// the email and the page say the same thing (see _lib/issues.js).
//
// Called by the Hetzner server with X-Hunter-Key. The server never holds
// the Resend key. Two kinds:
//
//   {type:'issue', issue_id, edition:'charter'|'free', subject, markdown}
//       the weekly issue. Charter members get the current week; the free
//       list gets the previous week's.
//   {type:'alert', scan_id, events:[{headline, detail}]}
//       a change worth acting on, to Charter members within one scan.
//
// Each send is recorded so a retried call never emails anyone twice.
import { kv } from './_lib/kv.js';
import { jsonBody, keyMatches } from './_lib/http.js';
import { listMembers } from './_lib/lists.js';
import { activeCodes } from './_lib/access.js';
import { issueEmail, alertEmail, sendMany, links } from './_lib/mail.js';
import { keepIssue, tidyIssue } from './_lib/issues.js';

export const config = { api: { bodyParser: { sizeLimit: '1mb' } } };

const unsubUrl = (m, scope) => `${links.SITE}/confirm.html?u=${m.unsub}${scope ? '&scope=' + scope : ''}`;

// A Charter member gets member email only while their access is valid.
async function activeCharter() {
  const members = (await listMembers('charter')).filter(m => m.code);
  const live = await activeCodes(members.map(m => m.code));
  return members.filter(m => live.has(String(m.code).toUpperCase()));
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  if (!keyMatches(req.headers['x-hunter-key'])) return res.status(401).json({ error: 'Unauthorised' });
  const b = jsonBody(req);

  if (b.type === 'issue') {
    const edition = b.edition === 'free' ? 'free' : 'charter';
    if (!b.issue_id || !b.subject || !b.markdown) return res.status(400).json({ error: 'issue_id, subject, markdown required' });
    // Kept before the send guard, so re-posting an issue that was already
    // emailed stores it without emailing anyone again.
    try { await keepIssue(b); } catch (e) { console.error('issue not kept (non-fatal):', e.message); }
    const tidy = tidyIssue(b.markdown, b.subject);
    const guard = `sent:issue:${b.issue_id}:${edition}`;
    if ((await kv(['SET', guard, 'sending', 'NX', 'EX', 30 * 86400])) !== 'OK') {
      return res.status(200).json({ status: 'already_sent', edition });
    }
    try {
      const to = edition === 'free' ? await listMembers('free') : await activeCharter();
      const n = await sendMany(to, m => issueEmail({ subject: tidy.subject, markdown: tidy.markdown,
                                                     edition, unsubscribeUrl: unsubUrl(m) }),
                               `issue-${b.issue_id}-${edition}`);
      await kv(['SET', guard, `sent:${n}`, 'EX', 30 * 86400]);
      return res.status(200).json({ status: 'sent', edition, recipients: n });
    } catch (e) {
      await kv(['DEL', guard]);                  // allow a clean retry
      console.error('issue send failed:', e.message);
      return res.status(502).json({ error: 'send failed', detail: e.message.slice(0, 200) });
    }
  }

  if (b.type === 'alert') {
    // audience 'charter': every material change, to active members.
    // audience 'free': safety events only, to the free list minus anyone
    // who is also an active member (they already got the charter alert).
    const audience = b.audience === 'free' ? 'free' : 'charter';
    const events = (Array.isArray(b.events) ? b.events : []).slice(0, 20);
    if (!b.scan_id || !events.length) return res.status(400).json({ error: 'scan_id and events required' });
    const guard = `sent:alert:${b.scan_id}:${audience}`;
    if ((await kv(['SET', guard, 'sending', 'NX', 'EX', 30 * 86400])) !== 'OK') {
      return res.status(200).json({ status: 'already_sent', audience });
    }
    try {
      const charter = await activeCharter();
      let to;
      if (audience === 'charter') {
        to = charter;
      } else {
        const members = new Set(charter.map(m => m.email));
        to = (await listMembers('free')).filter(m => !members.has(m.email));
      }
      to = to.filter(m => m.alerts !== false);
      const n = await sendMany(to, m => alertEmail({ events, unsubscribeUrl: unsubUrl(m, 'alerts') }),
                               `alert-${b.scan_id}-${audience}`);
      await kv(['SET', guard, `sent:${n}`, 'EX', 30 * 86400]);
      return res.status(200).json({ status: 'sent', audience, recipients: n });
    } catch (e) {
      await kv(['DEL', guard]);
      console.error('alert send failed:', e.message);
      return res.status(502).json({ error: 'send failed', detail: e.message.slice(0, 200) });
    }
  }
  return res.status(400).json({ error: "type must be 'issue' or 'alert'" });
}
