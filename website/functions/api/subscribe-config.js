// Only the public site key is returned. The verification secret stays server-side.
export function onRequestGet({ env }) {
  if (!env.TURNSTILE_SITE_KEY) return new Response('Inschrijven tijdelijk niet beschikbaar.', { status: 503 });
  return Response.json({ siteKey: env.TURNSTILE_SITE_KEY }, { headers: { 'Cache-Control': 'no-store' } });
}
