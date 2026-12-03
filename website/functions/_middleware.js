/**
 * functions/_middleware.js — Cloudflare Pages middleware (draait op elke request).
 *
 * CYCLE-62: noindex voor niet-canonieke hosts.
 *
 * PROBLEEM (bewezen via search): de Cloudflare Pages deploy-URLs
 *   <hash>.boekhouding-engine.pages.dev
 * waren publiek crawlbaar en verschenen in Brave/Google naast
 * www.boekhoudbaar.nl. Gevolg: duplicate content → merk-autoriteit
 * verdund + koper-verwarring ("welke site is de echte?"). Canonical-tags
 * alleen lossen dit niet betrouwbaar op; een hard noindex-header is het
 * juiste signaal voor preview/staging-hosts.
 *
 * AANPAK: alleen de canonieke productie-host (www.boekhoudbaar.nl) mag
 * geïndexeerd worden. Alle andere hosts (*.pages.dev preview + apex
 * zonder www) krijgen `X-Robots-Tag: noindex, nofollow`. De apex
 * boekhoudbaar.nl → www redirect gebeurt al via Cloudflare Redirect
 * Rules; deze middleware is een vangnet voor wat daar doorheen komt.
 *
 * Geen tracking, geen state, geen externe calls — past binnen de
 * privacy-propositie (Layer 1). Eén header-mutatie, edge-side.
 */

// Pages _headers does not apply to Function responses. Keep parity tested.
const SECURITY_HEADERS = {
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), accelerometer=(), gyroscope=()",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "Cross-Origin-Opener-Policy": "same-origin",
  "X-Permitted-Cross-Domain-Policies": "none",
  "X-DNS-Prefetch-Control": "on",
  "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self' https://script.google.com https://script.googleusercontent.com https://cloudflareinsights.com https://challenges.cloudflare.com; frame-src https://docs.google.com https://challenges.cloudflare.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://script.google.com; upgrade-insecure-requests"
};

const CANONIEKE_HOST = 'www.boekhoudbaar.nl';

export async function onRequest(context) {
  const { request, next } = context;
  const upstream = await next();
  const response = new Response(upstream.body, upstream);
  Object.keys(SECURITY_HEADERS).forEach(function(name) {
    response.headers.set(name, SECURITY_HEADERS[name]);
  });

  let host = '';
  try {
    host = new URL(request.url).hostname.toLowerCase();
  } catch (_) {
    host = '';
  }

  // Alleen de canonieke host blijft indexeerbaar. Al het andere
  // (preview-deploys op *.pages.dev, apex zonder www, branch-previews)
  // krijgt een noindex-header zodat search-engines het niet opnemen.
  if (host !== CANONIEKE_HOST) {
    // Kloon de response zodat we headers kunnen muteren (response van
    // next() kan immutable headers hebben bij static assets).
    const nieuw = new Response(response.body, response);
    nieuw.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return nieuw;
  }

  return response;
}
