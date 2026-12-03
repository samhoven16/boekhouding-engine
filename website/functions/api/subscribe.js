/**
 * functions/api/subscribe.js — e-mailinschrijving voor de Light-versie lead magnet.
 *
 * Aangeroepen vanaf /gratis. Stuurt contact naar Brevo zodat een
 * automation-flow ("welkom + Light-sheet-link") getriggerd kan worden.
 *
 * Env vars (Cloudflare Pages → Settings → Environment variables):
 *   BREVO_API_KEY   — verplicht voor live operatie. Type: secret.
 *   BREVO_LIST_ID   — optioneel. Numerieke ID van de Brevo-lijst waar
 *                     nieuwe contacts in komen. Zonder dit komen ze in
 *                     "no list" en moet de Brevo-automation op
 *                     attribuut BRON='gratis-light' triggeren.
 *
 * BREVO_API_KEY en TURNSTILE_SECRET_KEY zijn verplicht.
 * Ontbrekende configuratie geeft 503; nooit succes voor verloren inschrijvingen.
 */

function geldigEmail(s) {
  if (typeof s !== 'string') return false;
  if (s.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

function veilig(s, max) {
  if (typeof s !== 'string') return '';
  return s.trim().slice(0, max);
}

export async function onRequestPost(context) {
  const { request, env } = context;

  const origin = request.headers.get('origin');
  if (!origin || origin !== new URL(request.url).origin) return new Response('Ongeldige herkomst.', { status: 403 });
  if (!env.BREVO_API_KEY || !env.TURNSTILE_SECRET_KEY) {
    return new Response('Inschrijven is tijdelijk niet beschikbaar. Probeer later opnieuw.', { status: 503 });
  }
  let data;
  try {
    // Bound the streamed body rather than trusting Content-Length.
    const reader = request.body && request.body.getReader();
    if (!reader) return new Response('Ongeldige verzoekdata.', { status: 400 });
    const chunks = []; let size = 0;
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 4096) { await reader.cancel(); return new Response('Verzoek te groot.', { status: 413 }); }
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    data = JSON.parse(new TextDecoder().decode(bytes));
  } catch (_) {
    return new Response('Ongeldige verzoekdata.', { status: 400 });
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) return new Response('Ongeldige verzoekdata.', { status: 400 });
  if (data.toestemming !== true) return new Response('Bevestig je aanvraag voor de gratis sheet.', { status: 400 });
  if (typeof data.email !== 'string' || data.email.length > 254) return new Response('Ongeldig e-mailadres.', { status: 400 });
  const email = data.email.trim().toLowerCase();
  if (!geldigEmail(email)) {
    return new Response('Vul een geldig e-mailadres in.', { status: 400 });
  }

  const token = data['cf-turnstile-response'];
  if (typeof token !== 'string' || !token || token.length > 2048) return new Response('Voltooi de botverificatie.', { status: 400 });
  try {
    const verification = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
      body: new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: token }),
    });
    if (!verification.ok) return new Response('Verificatie tijdelijk niet beschikbaar.', { status: 503 });
    const result = await verification.json();
    if (result.success !== true || result.hostname !== new URL(request.url).hostname || result.action !== 'gratis-sheet') {
      return new Response('Botverificatie mislukt. Vernieuw de pagina.', { status: 403 });
    }
  } catch (_) { return new Response('Verificatie tijdelijk niet beschikbaar.', { status: 503 }); }

  const naam = veilig(data.naam, 64);
  const bron = veilig(data.bron, 64) || 'website';

  const payload = {
    email,
    attributes: {
      VOORNAAM: naam,
      BRON: bron,
      INGESCHREVEN_OP: new Date().toISOString(),
      MARKETING_TOESTEMMING: data.marketing === true,
      TOESTEMMING_VERSIE: '2026-12-02',
    },
    // Existing contacts are not silently re-subscribed or overwritten.
    updateEnabled: false,
  };
  if (data.marketing === true && env.BREVO_LIST_ID) {
    const id = parseInt(env.BREVO_LIST_ID, 10);
    if (Number.isFinite(id) && id > 0) payload.listIds = [id];
  }

  try {
    const resp = await fetch('https://api.brevo.com/v3/contacts', {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'api-key': env.BREVO_API_KEY,
      },
      body: JSON.stringify(payload),
    });

    // 201 = nieuw contact, 204 = bestaand contact bijgewerkt
    if (resp.ok || resp.status === 204) {
      return new Response('OK', { status: 200 });
    }

    console.error('[subscribe] Brevo error', resp.status);
    return new Response('Inschrijven lukte niet. Mail support@boekhoudbaar.nl als dit blijft hangen.', { status: 502 });
  } catch (err) {
    console.error('[subscribe] Fetch error', err && err.message);
    return new Response('Verbindingsprobleem. Probeer het zo opnieuw.', { status: 502 });
  }
}

export function onRequest() {
  return new Response('Method not allowed.', { status: 405, headers: { allow: 'POST' } });
}
