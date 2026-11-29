// api/_lib/issues.js v1.0, 29 Nov 2026: the weekly issue, kept and published.
//
// The server sends every weekly issue to /api/send-issue for email. That
// call now also keeps the issue here, so the site can publish it SEVEN DAYS
// after members received it, one page per issue at /issues/<date>. Nothing
// on the server changes, and nobody uploads anything: each Sunday's issue
// appears by itself a week later.
//
// Wording. Hunter states facts and never tells anyone what to do. Some event
// text was written by older engine code ("Conviction changed", "farming
// window closed", grade keys such as HIGH); tidyIssue() rewrites those. The
// AI-written opening paragraphs are dropped if they contain a banned word,
// and an issue that still contains one is kept off the public site and
// listed under Needs attention on the admin page.
import { kv, getJSON, setJSON } from './kv.js';
import { links } from './mail.js';

export const FIRST_PUBLIC_ISSUE = '2026-11-27';   // nothing before the 27 Nov audit
export const PUBLIC_DELAY_DAYS = 7;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

const BANNED = ['buy', 'sell', 'act', 'avoid', 'opportunity', 'opportunities', 'alpha', 'should',
  'conviction', 'profit', 'profits', 'returns', 'roi', 'farm', 'farms', 'farming', 'farmer',
  'farmers', 'farmable'];
const BANNED_RX = () => new RegExp(`\\b(${BANNED.join('|')})\\b`, 'gi');
export function bannedWords(text) {
  return [...new Set((String(text || '').match(BANNED_RX()) || []).map(w => w.toLowerCase()))];
}

const GRADE = { HIGH: 'High', MODERATE: 'Moderate', SUPPRESS: 'Low' };
const FIXES = [
  [/\bConviction changed\b/g, 'Grade changed'],
  [/\s*(?:—|–|-)\s*farming window closed\b/g, '; entry closed'],
  [/\bmoved from (HIGH|MODERATE|SUPPRESS) to (HIGH|MODERATE|SUPPRESS)\b/g,
    (_, a, b) => `moved from grade ${GRADE[a]} to grade ${GRADE[b]}`],
];

// Returns { markdown, subject, prose_removed, flagged }.
export function tidyIssue(markdown, subject = '') {
  const fix = s => FIXES.reduce((t, [rx, rep]) => t.replace(rx, rep), String(s || ''));
  const lines = fix(markdown).split('\n');
  // The AI paragraphs sit between the title line and the first bold lead,
  // heading or rule (see render_markdown in build_newsletter.py).
  let prose_removed = false;
  const h1 = lines.findIndex(l => l.startsWith('# '));
  if (h1 >= 0) {
    let end = h1 + 1;
    while (end < lines.length && !/^(\*\*|## |---)/.test(lines[end])) end++;
    if (bannedWords(lines.slice(h1 + 1, end).join('\n')).length) {
      lines.splice(h1 + 1, end - h1 - 1, '');
      prose_removed = true;
    }
  }
  const md = lines.join('\n').replace(/\n{3,}/g, '\n\n');
  const subj = fix(subject);
  return { markdown: md, subject: subj, prose_removed, flagged: bannedWords(md + '\n' + subj) };
}

const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
export const publicFrom = id => addDays(id, PUBLIC_DELAY_DAYS);
const today = () => new Date().toISOString().slice(0, 10);

// Called by send-issue for every issue it receives. Only dated issues from
// the audit onwards are kept. Saving the same issue again is harmless.
export async function keepIssue({ issue_id, subject, markdown }) {
  if (!ISO.test(String(issue_id)) || issue_id < FIRST_PUBLIC_ISSUE) return null;
  const t = tidyIssue(markdown, subject);
  const rec = { id: issue_id, subject: t.subject, markdown: t.markdown, flagged: t.flagged,
                prose_removed: t.prose_removed, kept_at: new Date().toISOString() };
  await setJSON(`issue:${issue_id}`, rec);
  await kv(['SADD', 'issues:all', issue_id]);
  return rec;
}

export async function allIssues() {
  const ids = ((await kv(['SMEMBERS', 'issues:all'])) || []).filter(id => ISO.test(id)).sort().reverse();
  return (await Promise.all(ids.map(id => getJSON(`issue:${id}`)))).filter(Boolean);
}
export const isPublic = (rec, on = today()) =>
  !!rec && rec.id >= FIRST_PUBLIC_ISSUE && publicFrom(rec.id) <= on && !(rec.flagged || []).length;

// For the admin page.
export async function issueStatus() {
  return (await allIssues()).map(r => ({ id: r.id, public_from: publicFrom(r.id),
    public: isPublic(r), flagged: r.flagged || [], prose_removed: !!r.prose_removed }));
}

// ── Pages ─────────────────────────────────────────────────────────────

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const human = iso => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const inline = s => esc(s)
  .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');

// The issue's markdown as page HTML. The title line becomes the page H1.
export function issueBody(md) {
  const out = []; let list = false; let title = '';
  for (const raw of String(md || '').split('\n')) {
    const l = raw.trimEnd();
    if (/^[-*] /.test(l)) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${inline(l.slice(2))}</li>`); continue; }
    if (list) { out.push('</ul>'); list = false; }
    if (!l.trim()) continue;
    if (l.startsWith('# ')) { title = l.slice(2); continue; }
    if (/^-{3,}$/.test(l)) { out.push('<hr>'); continue; }
    const h = l.match(/^(#{2,3}) (.*)$/);
    if (h) { out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); continue; }
    const it = l.match(/^_(.+)_$/);
    if (it) { out.push(`<p class="small">${inline(it[1])}</p>`); continue; }
    out.push(`<p>${inline(l)}</p>`);
  }
  if (list) out.push('</ul>');
  return { title, html: out.join('\n') };
}

const COMPANY = 'Hunter Intelligence is a service of Psinamic Ltd, a company registered in England and Wales, number 10461403. Registered office: 71-75 Shelton Street, Covent Garden, London WC2H 9JQ. Email: hello@alpha333.org.';

const CSS = `
:root{--bg:#F6F4EF;--paper:#fff;--paper2:#FBFAF7;--ink:#16191B;--ink2:#465056;--ink3:#646C72;--line:#E2DED5;--line2:#CFCAC0;--btn:#16191B;--btnink:#fff;--sans:"IBM Plex Sans",system-ui,sans-serif;--mono:"IBM Plex Mono",ui-monospace,monospace}
@media (prefers-color-scheme:dark){:root{--bg:#0B0D0E;--paper:#121517;--paper2:#171B1E;--ink:#E8ECEE;--ink2:#AEB7BD;--ink3:#8C969D;--line:#242A2E;--line2:#323A40;--btn:#E8ECEE;--btnink:#0B0D0E}}
*{box-sizing:border-box;margin:0;padding:0}
body{background:var(--bg);color:var(--ink);font:16px/1.6 var(--sans);-webkit-font-smoothing:antialiased}
a{color:inherit}
.w{max-width:760px;margin:0 auto;padding:0 22px}
header{border-bottom:1px solid var(--line);background:var(--bg)}
header .w{display:flex;align-items:center;justify-content:space-between;gap:16px;padding-top:14px;padding-bottom:14px;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:10px;font-weight:600;text-decoration:none}
.mark{width:26px;height:26px;border:1.8px solid var(--ink);border-radius:5px;display:grid;place-items:center;font:600 13px var(--mono)}
nav{display:flex;gap:18px;flex-wrap:wrap;font-size:14.5px}
nav a{text-decoration:none;color:var(--ink2)}nav a:hover,nav a[aria-current]{color:var(--ink)}
main{padding:44px 0 56px}
.crumb{font:500 12.5px var(--mono);color:var(--ink3);margin-bottom:14px}
.crumb a{text-decoration:none}
h1{font-size:clamp(26px,4vw,36px);line-height:1.15;letter-spacing:-.01em;margin-bottom:10px}
.dates{font-size:14px;color:var(--ink3);margin-bottom:28px}
article h2{font-size:20px;margin:30px 0 10px}
article h3{font-size:17px;margin:22px 0 8px}
article{overflow-wrap:anywhere}
article p{margin:0 0 14px;color:var(--ink)}
article ul{margin:0 0 16px 20px}
article li{margin:0 0 6px}
article hr{border:none;border-top:1px solid var(--line);margin:28px 0 16px}
article .small{font-size:13.5px;color:var(--ink3)}
.box{background:var(--paper);border:1px solid var(--line);border-radius:12px;padding:22px;margin:36px 0 8px}
.box p{margin-bottom:14px;color:var(--ink2)}
.btn{display:inline-block;font:600 15px var(--sans);padding:11px 18px;border-radius:8px;border:1.5px solid var(--ink);text-decoration:none;margin:4px 8px 4px 0}
.pri{background:var(--btn);color:var(--btnink);border-color:var(--btn)}
.pn{display:flex;justify-content:space-between;gap:16px;margin-top:28px;font-size:14.5px}
.list{list-style:none;margin:8px 0 0}
.list li{border-top:1px solid var(--line);padding:16px 0}
.list a{text-decoration:none;font-weight:600}
.list .d{font:500 12.5px var(--mono);color:var(--ink3);display:block;margin-bottom:2px}
.list .s{color:var(--ink2);font-size:15px}
.intro{color:var(--ink2);margin-bottom:22px}
footer{border-top:1px solid var(--line);padding:26px 0 40px;font-size:13px;color:var(--ink3)}
footer p{margin-bottom:8px}
a:focus-visible{outline:2px solid var(--ink);outline-offset:2px}`;

function page({ title, description, canonical, body, jsonLd, current }) {
  const S = links.SITE;
  const nav = [['Home', `${S}/`], ['Record', `${S}/record.html`], ['Method', `${S}/method.html`],
               ['Pricing', `${S}/pricing.html`], ['Issues', `${links.API_BASE}/issues`]]
    .map(([t, h]) => `<a href="${h}"${t === current ? ' aria-current="page"' : ''}>${t}</a>`).join('');
  return `<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${canonical}">
<meta property="og:type" content="article"><meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}"><meta property="og:url" content="${canonical}">
<meta property="og:site_name" content="Hunter Intelligence">
<link rel="alternate" type="application/rss+xml" title="Hunter weekly issues" href="${links.API_BASE}/issues/feed.xml">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@500&family=IBM+Plex+Sans:wght@400;600&display=swap" rel="stylesheet">
<style>${CSS}</style>
${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>` : ''}
</head><body>
<header><div class="w"><a class="brand" href="${S}/"><span class="mark">H</span>Hunter Intelligence</a><nav aria-label="Main">${nav}</nav></div></header>
<main><div class="w">${body}</div></main>
<footer><div class="w">
<p><strong>Information only, not financial advice.</strong> Hunter Intelligence publishes research about crypto protocols that have not yet launched a token. Nothing here is a recommendation or an invitation to deal in any asset or to take part in any programme. Crypto assets are high risk and you can lose everything you put in. Hunter never asks you to connect a wallet, sign a message or share a seed phrase.</p>
<p>${COMPANY}</p>
</div></footer>
</body></html>`;
}

const members = id => `<div class="box"><p>Members received this issue on ${human(id)}, a week before it appeared here, with the full terminal, every protocol's research and an email within six hours when anything changes.</p>
<a class="btn pri" href="${links.SITE}/pricing.html">See membership</a><a class="btn" href="${links.SITE}/#signup">Get the free weekly email</a></div>`;

function summary(rec) {
  const lead = String(rec.markdown || '').split('\n').find(l => /^\*\*.+\*\*$/.test(l.trim()));
  return lead ? lead.trim().replace(/^\*\*|\*\*$/g, '') : 'The week\'s changes, deadlines and where every tracked protocol stands.';
}

export function issuePage(rec, prev, next) {
  const { title, html } = issueBody(rec.markdown);
  const t = title || `Hunter weekly, ${human(rec.id)}`;
  const url = `${links.API_BASE}/issues/${rec.id}`;
  const desc = `${summary(rec)}. Hunter Intelligence weekly issue, ${human(rec.id)}.`.slice(0, 300);
  const pn = `<div class="pn"><span>${prev ? `<a href="${links.API_BASE}/issues/${prev.id}">&larr; ${esc(human(prev.id))}</a>` : ''}</span><span>${next ? `<a href="${links.API_BASE}/issues/${next.id}">${esc(human(next.id))} &rarr;</a>` : ''}</span></div>`;
  return page({ title: `${t} | Hunter Intelligence`, description: desc, canonical: url, current: 'Issues',
    jsonLd: { '@context': 'https://schema.org', '@type': 'Article', headline: t, description: desc,
              datePublished: publicFrom(rec.id), mainEntityOfPage: url,
              author: { '@type': 'Organization', name: 'Hunter Intelligence' },
              publisher: { '@type': 'Organization', name: 'Psinamic Ltd' } },
    body: `<p class="crumb"><a href="${links.API_BASE}/issues">Weekly issues</a></p>
<h1>${inline(t)}</h1>
<p class="dates">Sent to members ${human(rec.id)} &middot; published here ${human(publicFrom(rec.id))}</p>
<article>${html}</article>${members(rec.id)}${pn}` });
}

export function indexPage(pub, nextFrom) {
  const items = pub.map(r => `<li><span class="d">${human(r.id)}</span><a href="${links.API_BASE}/issues/${r.id}">${esc(issueBody(r.markdown).title || 'Hunter weekly')}</a><div class="s">${esc(summary(r))}</div></li>`).join('');
  const empty = `<p class="intro">The first issue appears here on ${nextFrom ? human(nextFrom) : 'the seventh day after it is sent to members'}.</p>`;
  return page({ title: 'Weekly issues | Hunter Intelligence', canonical: `${links.API_BASE}/issues`, current: 'Issues',
    description: 'Every Hunter Intelligence weekly issue: the changes, the deadlines and where each tracked crypto protocol stands. Published here seven days after members receive it.',
    body: `<h1>Weekly issues</h1>
<p class="intro">Each Sunday Hunter writes up the week: what changed, the dated deadlines and where every tracked protocol stands. Members receive it that day. It is published here seven days later, unedited, so anyone can check what Hunter said and when.</p>
${pub.length ? `<ul class="list">${items}</ul>` : empty}${members_index()}` });
}
const members_index = () => `<div class="box"><p>Members get each issue on the day it is written, with the full terminal and an email within six hours when a protocol changes state, gets a deadline or closes.</p>
<a class="btn pri" href="${links.SITE}/pricing.html">See membership</a><a class="btn" href="${links.SITE}/#signup">Get the free weekly email</a></div>`;

export function notFoundPage() {
  return page({ title: 'Not found | Hunter Intelligence', description: 'This issue is not published.',
    canonical: `${links.API_BASE}/issues`, current: 'Issues',
    body: `<h1>Not published</h1><p class="intro">That issue does not exist or is not public yet. Issues appear here seven days after members receive them.</p><p><a href="${links.API_BASE}/issues">All weekly issues</a></p>` });
}

export function sitemap(pub) {
  const urls = [`<url><loc>${links.API_BASE}/issues</loc>${pub[0] ? `<lastmod>${publicFrom(pub[0].id)}</lastmod>` : ''}</url>`,
    ...pub.map(r => `<url><loc>${links.API_BASE}/issues/${r.id}</loc><lastmod>${publicFrom(r.id)}</lastmod></url>`)];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

export function rss(pub) {
  const item = r => `<item><title>${esc(issueBody(r.markdown).title || 'Hunter weekly')}</title><link>${links.API_BASE}/issues/${r.id}</link><guid>${links.API_BASE}/issues/${r.id}</guid><pubDate>${new Date(publicFrom(r.id) + 'T00:00:00Z').toUTCString()}</pubDate><description>${esc(summary(r))}</description></item>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>Hunter Intelligence weekly issues</title><link>${links.API_BASE}/issues</link><description>Published seven days after members receive each issue. Information only, not financial advice.</description>${pub.slice(0, 30).map(item).join('')}</channel></rss>\n`;
}

export const robots = () => `User-agent: *\nAllow: /issues\nDisallow: /api/\nSitemap: ${links.API_BASE}/sitemap.xml\n`;
