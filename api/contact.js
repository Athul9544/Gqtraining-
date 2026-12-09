/* Contact page enquiry form -> email, sent through Resend.
 *
 * POST /api/contact  { name, phone, email, category, message, interests, website }
 *   -> 200 { ok: true }                 sent
 *   -> 400 { ok: false, error, message } something missing or invalid
 *   -> 429                              too many from one address
 *   -> 503                              RESEND_API_KEY not set on this deployment
 *   -> 502                              Resend refused or could not be reached
 *
 * Environment variables (Vercel -> Settings -> Environment Variables, or
 * .env.local for dev-server.js). The key is never sent to the browser and must
 * never be committed — this repository is public.
 *   RESEND_API_KEY  required.
 *   CONTACT_TO      where enquiries go. Defaults to info@goldenqube.com.
 *   CONTACT_FROM    the sender. Defaults to Resend's test sender, which only
 *                   delivers to the address the Resend account belongs to.
 *                   Once goldenqube.com is verified in Resend, set this to
 *                   e.g. "Golden Qube Website <website@goldenqube.com>".
 *
 * Replies go straight to the visitor: their address is set as reply-to.
 */

const DEFAULT_TO = 'info@goldenqube.com';
const DEFAULT_FROM = 'Golden Qube Website <onboarding@resend.dev>';

const LIMITS = { name: 120, phone: 40, email: 200, category: 60, message: 5000, interests: 300 };

/* Per warm instance only — enough to stop one browser hammering the form. */
const recent = new Map();
const WINDOW_MS = 10 * 60 * 1000;
const MAX_PER_WINDOW = 5;

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'method_not_allowed' });

  const body = parseBody(req);

  /* Honeypot: a field people never see. Bots fill it in; pretend it worked. */
  if (clean(body.website, 200)) return res.status(200).json({ ok: true });

  const form = {
    name: clean(body.name, LIMITS.name),
    phone: clean(body.phone, LIMITS.phone),
    email: clean(body.email, LIMITS.email),
    category: clean(body.category, LIMITS.category),
    message: String(body.message == null ? '' : body.message).trim().slice(0, LIMITS.message),
    interests: clean(body.interests, LIMITS.interests)
  };

  if (!form.name || !form.email) {
    return res.status(400).json({ ok: false, error: 'missing', message: 'Please add your name and e-mail so we can reply.' });
  }
  if (!/^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]{2,}$/.test(form.email)) {
    return res.status(400).json({ ok: false, error: 'bad_email', message: 'That e-mail address does not look right.' });
  }
  if (!form.category) {
    return res.status(400).json({ ok: false, error: 'missing_category', message: 'Please choose a category.' });
  }

  if (tooMany(req)) {
    return res.status(429).json({ ok: false, error: 'too_many', message: 'Too many messages from here. Please try again in a few minutes.' });
  }

  /* A value pasted or piped in from Windows can carry an invisible byte-order
     mark, which breaks the Authorization header outright — strip it. */
  const key = String(process.env.RESEND_API_KEY || '').replace(/^﻿/, '').trim();
  if (!key) {
    return res.status(503).json({ ok: false, error: 'not_configured', message: 'The form is not connected yet. Please call or e-mail us directly.' });
  }

  const subject = 'Website enquiry — ' + form.name + (form.category ? ' (' + form.category + ')' : '');

  let response;
  try {
    response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: process.env.CONTACT_FROM || DEFAULT_FROM,
        to: [process.env.CONTACT_TO || DEFAULT_TO],
        reply_to: form.email,
        subject: subject.replace(/[\r\n]+/g, ' '),
        text: asText(form),
        html: asHtml(form)
      })
    });
  } catch (err) {
    console.error('Could not reach Resend:', err && err.message, err && err.cause && (err.cause.code || err.cause.message));
    return res.status(502).json({ ok: false, error: 'unreachable', message: 'Your message could not be sent. Please try again.' });
  }

  if (!response.ok) {
    let detail = '';
    try { detail = (await response.json()).message || ''; } catch (err) { /* not JSON */ }
    console.error('Resend refused the enquiry:', response.status, detail);
    return res.status(502).json({ ok: false, error: 'send_failed', message: 'Your message could not be sent. Please try again, or call us.' });
  }

  noteSent(req);
  return res.status(200).json({ ok: true });
};

/* ------------------------------------------------------------------------ */

function parseBody(req) {
  if (!req.body) return {};
  if (typeof req.body === 'object') return req.body;
  try { return JSON.parse(req.body); } catch (err) { return {}; }
}

const clean = (value, max) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);

const escapeHtml = (value) => String(value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function rows(form) {
  return [
    ['Name', form.name],
    ['Email', form.email],
    ['Phone', form.phone || '—'],
    ['Category', form.category],
    form.interests ? ['Interested in', form.interests] : null,
    ['Message', form.message || '—']
  ].filter(Boolean);
}

function asText(form) {
  return 'New enquiry from the Golden Qube website contact page.\n\n' +
    rows(form).map(([label, value]) => label + ': ' + value).join('\n') +
    '\n\nReply to this e-mail to answer ' + form.name + ' directly.';
}

function asHtml(form) {
  const cells = rows(form).map(([label, value]) =>
    '<tr><td style="padding:8px 14px 8px 0;color:#7a6a3a;font-weight:600;vertical-align:top;white-space:nowrap">' +
    escapeHtml(label) + '</td><td style="padding:8px 0;color:#1a1a1a;white-space:pre-wrap">' +
    escapeHtml(value) + '</td></tr>').join('');
  return '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5">' +
    '<p style="margin:0 0 14px">New enquiry from the Golden Qube website contact page.</p>' +
    '<table style="border-collapse:collapse">' + cells + '</table>' +
    '<p style="margin:18px 0 0;color:#666;font-size:13px">Reply to this e-mail to answer ' +
    escapeHtml(form.name) + ' directly.</p></div>';
}

function clientKey(req) {
  const fwd = (req.headers && req.headers['x-forwarded-for']) || '';
  return String(fwd).split(',')[0].trim() || 'unknown';
}

function tooMany(req) {
  const entry = recent.get(clientKey(req));
  if (!entry || Date.now() - entry.first > WINDOW_MS) return false;
  return entry.count >= MAX_PER_WINDOW;
}

function noteSent(req) {
  const key = clientKey(req);
  const entry = recent.get(key);
  if (!entry || Date.now() - entry.first > WINDOW_MS) recent.set(key, { first: Date.now(), count: 1 });
  else entry.count += 1;
}
