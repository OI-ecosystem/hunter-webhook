// api/_lib/mail.js — everything Hunter sends by email. (29 Nov 2026: rules
// and italic notes render properly in issues. 29 Nov 2026: company
// details in every email footer; replies go to hello@alpha333.org.)
//
// The sender address is a setting (MAIL_FROM), not a literal. The previous
// welcome email sent from hello@hunterintelligence.io, a domain that may
// never have been verified in this Resend account; Resend refuses to send
// from an unverified domain. Set MAIL_FROM to an address on a domain that
// IS verified.
//
// Every claim in these templates must be something Hunter actually does.
// The previous welcome email promised "the top 10 protocols", "weekly
// Telegram delivery" and, to Pro, "snapshot probability scores, TVL
// correlation matrix, whale tracker". None of those existed.

const RESEND = 'https://api.resend.com';
const SITE = process.env.PUBLIC_SITE_URL || 'https://oi-ecosystem.github.io/airdrop-ecosystem/hunter-intelligence';
const DASHBOARD = process.env.DASHBOARD_URL || `${SITE}/dashboard.html`;
const FROM = () => process.env.MAIL_FROM || 'Hunter Intelligence <hello@hunterintelligence.io>';
const BATCH = 100;   // Resend's documented maximum per batch call

const API_BASE = process.env.API_BASE_URL || 'https://hunter-webhook.vercel.app';
export const links = { SITE, DASHBOARD, API_BASE };

async function resend(path, payload, idempotencyKey) {
  const headers = { Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
                    'Content-Type': 'application/json' };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey.slice(0, 256);
  const r = await fetch(`${RESEND}${path}`, {
    method: 'POST', headers, body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.json();
}

export async function sendOne({ to, subject, html, text }, idempotencyKey) {
  return resend('/emails', { from: FROM(), reply_to: REPLY_TO(), to, subject, html, text }, idempotencyKey);
}

// Sends one message per recipient (never a shared To: list), in batches.
// messageFor(email) returns {subject, html, text} so each carries its own
// unsubscribe link. Returns how many were accepted.
export async function sendMany(recipients, messageFor, idempotencyBase) {
  let sent = 0;
  for (let i = 0; i < recipients.length; i += BATCH) {
    const chunk = recipients.slice(i, i + BATCH);
    const payload = chunk.map(r => ({ from: FROM(), reply_to: REPLY_TO(), to: r.email, ...messageFor(r) }));
    await resend('/emails/batch', payload, `${idempotencyBase}-${i / BATCH}`);
    sent += chunk.length;
  }
  return sent;
}

// ── Minimal, safe markdown → HTML for issues and alerts ───────────────
function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
                  .replace(/"/g, '&quot;');
}
function inline(s) {
  return esc(s)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" style="color:#1C5B52;">$1</a>');
}
export function markdownToHtml(md) {
  const out = []; let list = false;
  for (const raw of String(md || '').split('\n')) {
    const l = raw.trimEnd();
    if (/^[-*] /.test(l)) { if (!list) { out.push('<ul style="padding-left:18px;margin:0 0 14px;">'); list = true; }
      out.push(`<li style="margin:0 0 6px;">${inline(l.slice(2))}</li>`); continue; }
    if (list) { out.push('</ul>'); list = false; }
    if (!l.trim()) continue;
    if (/^-{3,}$/.test(l)) { out.push('<hr style="border:none;border-top:1px solid #E3DFD6;margin:22px 0 14px;">'); continue; }
    const it = l.match(/^_(.+)_$/);
    if (it) { out.push(`<p style="margin:0 0 14px;line-height:1.6;font-size:13px;color:#8A8476;">${inline(it[1])}</p>`); continue; }
    const h = l.match(/^(#{1,3}) (.*)$/);
    if (h) { const size = { 1: 20, 2: 16, 3: 14 }[h[1].length];
      out.push(`<h${h[1].length} style="font-family:Georgia,serif;font-size:${size}px;font-weight:600;margin:22px 0 8px;color:#1A1814;">${inline(h[2])}</h${h[1].length}>`); continue; }
    out.push(`<p style="margin:0 0 14px;line-height:1.6;">${inline(l)}</p>`);
  }
  if (list) out.push('</ul>');
  return out.join('\n');
}

// Replies go to a mailbox that is read: the sending address is on a send-only
// subdomain (29 Nov 2026). REPLY_TO in the Vercel env overrides it.
const REPLY_TO = () => process.env.REPLY_TO || 'hello@alpha333.org';

// The company behind Hunter, required on business email by the Companies
// (Trading Disclosures) Regulations 2015 (29 Nov 2026).
const COMPANY = 'Hunter Intelligence is a service of Psinamic Ltd, registered in England and Wales, company number 10461403. Registered office: 71-75 Shelton Street, Covent Garden, London WC2H 9JQ.';

function shell(bodyHtml, footerHtml) {
  return `<!doctype html><html><body style="margin:0;background:#F6F4EF;">
<div style="max-width:600px;margin:0 auto;padding:32px 24px;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;font-size:15px;color:#2B2823;">
<div style="font-family:Georgia,serif;font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#8A8476;margin-bottom:20px;">Hunter Intelligence</div>
${bodyHtml}
<div style="margin-top:32px;padding-top:16px;border-top:1px solid #E3DFD6;font-size:12px;line-height:1.6;color:#8A8476;">
Information only, not financial advice. Hunter never asks you to connect a wallet, sign a message or share a seed phrase.<br>${footerHtml}<br>${COMPANY}
</div></div></body></html>`;
}

// ── Templates ─────────────────────────────────────────────────────────

// codes: one per seat (Research has three). tier: the plan name.
export function welcomeEmail(codes, tier, expires) {
  codes = Array.isArray(codes) ? codes : [codes];
  const until = new Date(expires).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const subject = `Your Hunter Intelligence ${tier} access`;
  const codeBox = c => `<p style="font-family:'SFMono-Regular',Consolas,monospace;font-size:22px;letter-spacing:.06em;background:#fff;border:1px solid #E3DFD6;border-radius:6px;padding:14px 16px;margin:0 0 10px;">${esc(c)}</p>`;
  const intro = codes.length > 1
    ? `<p style="margin:0 0 14px;line-height:1.6;">Your plan includes ${codes.length} seats. One access code per person; please give each colleague their own:</p>`
    : `<p style="margin:0 0 14px;line-height:1.6;">Your access code:</p>`;
  const extra = {
    Creator: `<li>A licence to republish Hunter's member research in your own newsletter or channel, credited "Source: Hunter Intelligence" with a link</li>
<li>The members' feed as JSON for your own tools: <span style="font-family:monospace">GET ${API_BASE}/api/feed</span> with your code in the <span style="font-family:monospace">X-Access-Code</span> header</li>`,
    Research: `<li>${codes.length} seats for people in your organisation</li>
<li>The full scan archive on request: reply to this email</li>`,
  }[tier] || '';
  const body = `
<h1 style="font-family:Georgia,serif;font-size:22px;font-weight:600;margin:0 0 16px;">Welcome to Hunter ${esc(tier)}</h1>
${intro}${codes.map(codeBox).join('')}
<p style="margin:8px 0 18px;"><a href="${DASHBOARD}" style="display:inline-block;background:#1C5B52;color:#fff;text-decoration:none;padding:11px 18px;border-radius:5px;">Open your dashboard</a></p>
<p style="margin:0 0 8px;line-height:1.6;">What your membership includes:</p>
<ul style="padding-left:18px;margin:0 0 16px;line-height:1.6;">
<li>The current research for every tracked protocol, refreshed every six hours</li>
<li>The published eligibility criteria and their source: the protocol's own site, a report, or a rumour, labelled as such</li>
<li>Dated deadlines with countdowns</li>
<li>An email within six hours when a protocol changes state, gets a deadline, or closes</li>
<li>The current AI briefing every six hours, and the weekly issue a week before the free list</li>
<li>The full record: every protocol's history since August 2026, change by change, as Hunter recorded it</li>
${extra}
</ul>
<p style="margin:0 0 14px;line-height:1.6;">Your ${codes.length > 1 ? 'codes stay' : 'code stays'} valid while your subscription is active (currently until ${until}) and renews automatically. You keep the same ${codes.length > 1 ? 'codes' : 'code'}. To cancel or update your card, use Account in your dashboard.</p>`;
  const text = `Your Hunter Intelligence ${tier} access ${codes.length > 1 ? 'codes' : 'code'}: ${codes.join(', ')}\nDashboard: ${DASHBOARD}\nValid while your subscription is active (currently until ${until}); renews automatically with the same ${codes.length > 1 ? 'codes' : 'code'}.`;
  return { subject, html: shell(body, 'Reply to this email with any question.'), text };
}

export function partnerEmail({ name, link, statsUrl, sharePct }) {
  const subject = 'You are a Hunter Intelligence partner';
  const body = `
<h1 style="font-family:Georgia,serif;font-size:22px;font-weight:600;margin:0 0 16px;">Welcome, ${esc(name)}</h1>
<p style="margin:0 0 14px;line-height:1.6;">You may republish Hunter's public material, credited "Source: Hunter Intelligence" with a link. Anyone who joins through your link earns you ${sharePct}% of what they pay, for as long as they stay a member.</p>
<p style="margin:0 0 6px;line-height:1.6;">Your link:</p>
<p style="font-family:'SFMono-Regular',Consolas,monospace;font-size:14px;background:#fff;border:1px solid #E3DFD6;border-radius:6px;padding:12px 14px;margin:0 0 16px;word-break:break-all;">${esc(link)}</p>
<p style="margin:0 0 18px;"><a href="${statsUrl}" style="display:inline-block;background:#1C5B52;color:#fff;text-decoration:none;padding:11px 18px;border-radius:5px;">See your referrals and earnings</a></p>
<p style="margin:0;line-height:1.6;color:#8A8476;font-size:13px;">Keep the earnings link private: it shows your figures to anyone who has it.</p>`;
  return { subject, html: shell(body, 'Reply to this email with any question.'),
           text: `Your Hunter partner link: ${link}\nYour referrals and earnings: ${statsUrl}` };
}

export function noticeEmail(subject, lines) {
  return { subject, html: shell(lines.map(l => `<p style="margin:0 0 10px;line-height:1.6;">${esc(l)}</p>`).join(''), ''),
           text: lines.join('\n') };
}

export function confirmEmail(confirmUrl) {
  const subject = 'Confirm your Hunter Intelligence subscription';
  const body = `
<h1 style="font-family:Georgia,serif;font-size:20px;font-weight:600;margin:0 0 14px;">One click to confirm</h1>
<p style="margin:0 0 16px;line-height:1.6;">You asked to receive Hunter's free weekly email: the week's changes, the deadlines and where every tracked protocol stands, plus safety warnings as soon as they are published. Confirm to start receiving it.</p>
<p style="margin:0 0 18px;"><a href="${confirmUrl}" style="display:inline-block;background:#1C5B52;color:#fff;text-decoration:none;padding:11px 18px;border-radius:5px;">Confirm my email</a></p>
<p style="margin:0;line-height:1.6;color:#8A8476;font-size:13px;">If you did not ask for this, ignore this email and nothing will be sent.</p>`;
  return { subject, html: shell(body, 'Sent once. No further email without your confirmation.'),
           text: `Confirm your Hunter Intelligence weekly email: ${confirmUrl}\nIf you did not ask for this, ignore it.` };
}

export function issueEmail({ subject, markdown, edition, unsubscribeUrl }) {
  const note = edition === 'free'
    ? `<p style="margin:0 0 18px;font-size:13px;color:#8A8476;">This is the free edition, published a week after members receive it. <a href="${SITE}/pricing.html" style="color:#1C5B52;">Members</a> get it a week earlier, with current routes and alerts.</p>`
    : '';
  return {
    subject,
    html: shell(note + markdownToHtml(markdown),
                `<a href="${unsubscribeUrl}" style="color:#8A8476;">Unsubscribe</a> from these emails.`),
    text: `${markdown}\n\nUnsubscribe: ${unsubscribeUrl}`,
  };
}

export function alertEmail({ events, unsubscribeUrl }) {
  const subject = events.length === 1 ? `Hunter: ${events[0].headline}`
                                      : `Hunter: ${events.length} changes since the last scan`;
  const items = events.map(e => `- **${e.headline}**${e.detail ? ' ' + e.detail : ''}`).join('\n');
  const md = `## What changed\n${items}\n\n[Open your dashboard](${DASHBOARD})`;
  return { subject,
           html: shell(markdownToHtml(md), `<a href="${unsubscribeUrl}" style="color:#8A8476;">Stop alert emails</a>.`),
           text: `${events.map(e => '- ' + e.headline).join('\n')}\n\n${DASHBOARD}\n\nStop alerts: ${unsubscribeUrl}` };
}
