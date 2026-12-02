/**
 * Boekhoudbaar — Licentieverificatieserver
 *
 * Publiceer dit script als aparte Web App (eigen Google-account):
 *   Implementeren → Nieuwe implementatie → Web-app
 *   Uitvoeren als: Ik zelf  |  Toegang: Iedereen (anoniem)
 *
 * Vereiste Script Properties (Projectinstellingen → Script Properties):
 *   LICENTIE_SHEET_ID   — ID van de licentie-spreadsheet (zie setupLicentieSheet_())
 *   MOLLIE_API_KEY      — test_xxx of live_xxx (dashboard.mollie.com)
 *   ADMIN_WACHTWOORD    — wachtwoord voor het beheerpaneel
 *   INSTALLER_URL       — URL van de installatie-webapp (Installer.gs doGet)
 *   PRODUCT_NAAM        — standaard "Boekhoudbaar"
 *   PRODUCT_PRIJS       — bijv. "49.00"  (incl. BTW, in EUR — géén centen)
 *
 * Vul na publicatie de Web App URL in als LICENTIE_SERVER_URL in de
 * boekhouding-spreadsheet (tabblad Instellingen).
 */

// ─────────────────────────────────────────────
//  ROUTING
// ─────────────────────────────────────────────
function doGet(e) {
  // Auto-initialize licence sheet on first request
  if (!PropertiesService.getScriptProperties().getProperty('LICENTIE_SHEET_ID')) {
    try { setupLicentieSheet_(); } catch (err) { Logger.log('Auto-setup fout: ' + err.message); }
  }

  // Zelfherstellende config — corrigeert historische fouten (prijs in centen,
  // oude productnaam). Idempotent: runt elke request maar schrijft alleen
  // wanneer de waarde écht gecorrigeerd moet worden.
  try { zelfHerstelProductConfig_(); } catch (err) { Logger.log('Self-heal fout: ' + err.message); }

  const actie = (e && e.parameter && e.parameter.actie) || '';

  if (actie === 'health')        return healthEndpoint_();
  // valideer/config/telemetry worden door ELKE klant-kopie geraakt en zijn de
  // gedeelde hot path; zonder globale cap kan één runaway-loop of anonieme
  // flood de hele klantenbasis platleggen (full-sheet-read per valideer,
  // appendRow+deleteRows per telemetry). Globale cap is ruim (raakt honderden
  // legitieme klanten à ~1/dag nooit) en rateLimit_ faalt OPEN bij cache-
  // storing, dus dit kan nooit zélf alle klanten buitensluiten. valideer houdt
  // daarnaast z'n bestaande per-sleutel cap (10/u) binnen valideerEndpoint_.
  if (actie === 'valideer')      return rateLimit_(e, { actie: 'valideer', globaal: 6000, windowMin: 60 }) || valideerEndpoint_(e);
  // Globaal-cap verplaatst NAAR BINNEN aanvraagOtpEndpoint_ na klant-bekend-check.
  // Voorkomt dat aanvaller met fake emails de globale 500/u cap saturen → legitieme
  // klant zou anders 429 krijgen ondanks dat hij echt is (red-team #2 vondst).
  if (actie === 'aanvraag-otp')  return rateLimit_(e, { actie: 'aanvraag-otp', perEmail: 5, windowMin: 60 }) || aanvraagOtpEndpoint_(e);
  if (actie === 'activeer-otp')  return rateLimit_(e, { actie: 'activeer-otp', perEmail: 12, globaal: 500, windowMin: 60 }) || activeerOtpEndpoint_(e);
  if (actie === 'herstuur-licentie') return rateLimit_(e, { actie: 'herstuur-licentie', perEmail: 3, globaal: 200, windowMin: 60 }) || herstuurLicentieEndpoint_(e);
  if (actie === 'onboarded')     return rateLimit_(e, { actie: 'onboarded', globaal: 500, windowMin: 60 }) || onboardedEndpoint_(e);
  if (actie === 'config')        return rateLimit_(e, { actie: 'config', globaal: 6000, windowMin: 60 }) || configEndpoint_(e);
  if (actie === 'update-bundle') return rateLimit_(e, { actie: 'update-bundle', perEmail: 10, globaal: 500, windowMin: 60 }) || updateBundleEndpoint_(e);
  if (actie === 'telemetry')     return rateLimit_(e, { actie: 'telemetry', globaal: 2000, windowMin: 60 }) || telemetryEndpoint_(e);
  if (actie === 'drip-uit')      return rateLimit_(e, { actie: 'drip-uit', globaal: 2000, windowMin: 60 }) || dripUitEndpoint_(e);
  if (actie === 'bedankt')       return bedanktPagina_(e);
  // CYCLE-41: rate-limit admin-login om brute-force op ADMIN_WACHTWOORD
  // te voorkomen. Voorheen kon attacker onbeperkt wachtwoorden proberen
  // (veiligVergelijk_ stopt timing-attack maar niet rate-attack).
  // 20 pogingen/uur globaal — voldoende voor legitieme typo's, voorkomt
  // brute-force scanning.
  //
  // Audit-finding #3 ronde 2: globaal counter = self-DoS risico (attacker
  // kan eigenaar uitsluiten door 20× verkeerd te raden). Twee mitigaties:
  //   1. Bij overschrijding mailt server Sam ÉÉN keer per uur (alert)
  //   2. ScriptProperty 'ADMIN_NOODSLEUTEL' (Sam-only) bypasst rate-limit
  //      mits query-param ?noodsleutel=<waarde> matched. Sam weet, attacker
  //      niet. Tijdelijk gebruiken bij lockout incident.
  if (actie === 'admin') {
    // Centraal beheer-dashboard (AdminDashboard.gs). De pagina zelf vraagt om
    // login via google.script.run; wachtwoord-check + rate-limit gebeuren
    // server-side in adminLogin(). Het renderen van de (nog niet-ingelogde)
    // SPA-shell vereist geen wachtwoord — er staat geen data in tot login.
    if (typeof renderAdminDashboard_ === 'function') return renderAdminDashboard_();
    // Dashboard-bestand ontbreekt (niet gepusht?). Verwijs naar legacy i.p.v.
    // adminPaneel_ hier direct aan te roepen — houdt alle ongegate-paneel-
    // calls binnen het admin-legacy-blok (regressie-guard cycle 41).
    return HtmlService.createHtmlOutput(
      'Beheer-dashboard niet beschikbaar. Gebruik <a href="?actie=admin-legacy" target="_top">het klassieke paneel</a>.'
    ).setTitle('Beheer');
  }
  // Legacy admin-endpoint (oud paneel). Behouden voor backward-compat met
  // bookmarks; het nieuwe dashboard (actie=admin) gebruikt google.script.run.
  // Volledige oude bescherming intact: noodsleutel-bypass + rate-limit + alert.
  if (actie === 'admin-legacy') {
    if (_adminNoodsleutelOk_(e)) {
      const bypassBlocked = rateLimit_(e, { actie: 'admin-met-noodsleutel', globaal: 200, windowMin: 60 });
      if (bypassBlocked) return bypassBlocked;
      return adminPaneel_(e);
    }
    const blocked = rateLimit_(e, { actie: 'admin-login', globaal: 20, windowMin: 60 });
    if (blocked) {
      try { _meldAdminLockoutAanOwner_(); } catch (_) {}
      return blocked;
    }
    return adminPaneel_(e);
  }
  // POST-actie's vanuit het oude admin-paneel — vereisen ADMIN_WACHTWOORD in body
  if (actie === 'admin-zet-prijs')   return adminZetPrijsEndpoint_(e);
  if (actie === 'admin-test-modus')  return adminTestModusEndpoint_(e);
  if (actie === 'roteer')        return rateLimit_(e, { actie: 'roteer', perEmail: 3, globaal: 100, windowMin: 60 }) || roteerEndpoint_(e);
  if (actie === 'revoke')        return revokeEndpoint_(e);
  // Cycle 80: GDPR Art. 17 — recht op vergetelheid. OTP-gated zodat alleen
  // de licentiehouder zelf z'n data kan laten pseudonymiseren.
  if (actie === 'verwijder')     return rateLimit_(e, { actie: 'verwijder', perEmail: 3, globaal: 50, windowMin: 60 }) || verwijderEndpoint_(e);

  // Standaard: betaalpagina tonen
  return betaalPagina_(e);
}


function doPost(e) {
  // Router: Mollie stuurt form-urlencoded met `id=tr_…`. Brevo stuurt JSON met
  // `event` veld. Admin-formulieren sturen form-urlencoded met `actie=admin-...`.
  const isBrevo = e && e.postData && e.postData.type &&
    /json/i.test(e.postData.type) && /"event"/.test(e.postData.contents || '');
  const adminActie = e && e.parameter && String(e.parameter.actie || '');
  const isAdminWrite = adminActie && adminActie.indexOf('admin-') === 0;

  try {
    // RFC 8058 One-Click unsubscribe: Gmail/Outlook POSTen naar de List-Unsubscribe-
    // URL (?actie=drip-uit&e=…&t=…). Honoreer dat net als de zichtbare GET-link,
    // anders zegt de mailclient "afgemeld" terwijl de server niets registreert.
    if (adminActie === 'drip-uit') return dripUitEndpoint_(e);
    if (isAdminWrite) {
      // Forward naar doGet's dispatcher (zelfde actie-routing).
      // Return is HtmlService HTML met JSON-body — bevestiging in browser.
      if (adminActie === 'admin-zet-prijs')   return _adminPostBevestiging_(adminZetPrijsEndpoint_(e), e);
      if (adminActie === 'admin-test-modus')  return _adminPostBevestiging_(adminTestModusEndpoint_(e), e);
      return _adminPostBevestiging_(jsonResp_({ ok: false, fout: 'Onbekende admin-actie.' }), e);
    }
    if (isBrevo) {
      verwerkBrevoBounce_(e);
    } else {
      verwerkMollieWebhook_(e);
    }
    return ContentService.createTextOutput('OK');
  } catch (err) {
    Logger.log('Webhook fout: ' + err.message + '\n' + (err.stack || ''));
    // Naast Logger.log óók naar de observability-feed in het beheer-dashboard
    // (en throttled mail naar OWNER_STATUS_EMAIL). Voorheen verdwenen
    // webhook-fouten in de Apps Script logs die niemand bekijkt.
    try {
      if (typeof logServerFout_ === 'function') {
        logServerFout_(isBrevo ? 'brevo-webhook' : 'mollie-webhook', err.message,
          { stack: String(err.stack || '').slice(0, 600) });
      }
    } catch (_) {}
    // Re-throw zodat Apps Script HTTP 500 retourneert. Mollie retried
    // (max 10x over 26 uur); Brevo retried tot 24u. Een returned ContentService
    // output zou 200 teruggeven en de retry-flow uitschakelen.
    throw err;
  }
}

// ─────────────────────────────────────────────
//  HEALTH-ENDPOINT
// ─────────────────────────────────────────────
function healthEndpoint_() {
  const props = PropertiesService.getScriptProperties();
  // Granulair status-niveau zodat externe monitor (UptimeRobot, Cloudflare
  // Worker, Healthchecks.io) op JSON-velden kan alerten i.p.v. HTTP 200/500.
  // - 'crit' = missende kritieke config → product is feitelijk down voor
  //            nieuwe klanten ondanks dat de webapp HTTP 200 geeft.
  const config = (typeof controleerKritiekeConfig_ === 'function')
    ? controleerKritiekeConfig_()
    : { ok: true, crit: [], warn: [] };
  const status = config.ok ? 'ok' : 'crit';

  return ContentService.createTextOutput(JSON.stringify({
    status: status,
    ts: new Date().toISOString(),
    version: '1.0.3',
    mollie: !!props.getProperty('MOLLIE_API_KEY'),
    templateReady: !!props.getProperty('TEMPLATE_SS_ID'),
    brevo: !!props.getProperty('BREVO_API_KEY'),
    config: { ok: config.ok, missend: config.crit, waarschuwingen: config.warn },
  })).setMimeType(ContentService.MimeType.JSON);
}

/**
 * Constant-time string comparison.
 *
 * Voorkomt timing-attacks waarbij een attacker byte-voor-byte de code
 * kan achterhalen door microseconde-verschillen te meten tussen een match
 * op byte 1 vs match op byte 1+2 etc.
 *
 * Werkt zonder crypto-module (Apps Script heeft beperkte primitives):
 * XOR elke byte, OR alle resultaten, eindcontrole = 0.
 *
 * @param {string} a
 * @param {string} b
 * @return {boolean}
 */
function veiligVergelijk_(a, b) {
  const s1 = String(a == null ? '' : a);
  const s2 = String(b == null ? '' : b);
  if (s1.length !== s2.length) return false;
  let mismatch = 0;
  for (let i = 0; i < s1.length; i++) {
    mismatch |= (s1.charCodeAt(i) ^ s2.charCodeAt(i));
  }
  return mismatch === 0;
}

/**
 * Zelfherstellende configuratie-laag.
 *
 * Repareert drie historische fouten die in live ScriptProperties kunnen staan:
 *   1. PRODUCT_PRIJS in centen (bv. "4900" → "49.00")
 *   2. PRODUCT_NAAM = "Boekhouding Engine" → "Boekhoudbaar"
 *   3. PRODUCT_PRIJS afwezig → default "49.00"
 *
 * Idempotent: draait op elke doGet maar schrijft alleen bij daadwerkelijke correctie.
 * Schrijft een audit-entry zodat we de correctie kunnen terugvinden.
 */
function zelfHerstelProductConfig_() {
  const props = PropertiesService.getScriptProperties();

  // 0. DRIP_UNSUB_SECRET — seed één random secret bij eerste run. Zonder dit valt
  //    _dripToken_ terug op een PUBLIEKE hardcoded string uit de open-source repo,
  //    waarmee iedereen afmeld-tokens voor elk adres kan vervalsen (red-team).
  //    Eénmalig random → tokens zijn niet meer te forgen.
  if (!props.getProperty('DRIP_UNSUB_SECRET')) {
    try { props.setProperty('DRIP_UNSUB_SECRET', Utilities.getUuid() + Utilities.getUuid()); } catch (_) {}
  }

  // 0b. ADMIN_REVOKE_TOKEN — seed één random 256-bit token bij eerste run, net als
  //     DRIP_UNSUB_SECRET. revoke heeft BEWUST geen rate-limit (cycle14: het token
  //     is de gate, constant-time vergeleken) — dat is alleen veilig als het token
  //     hoge entropie heeft. Niet-geseed liet de sterkte aan een handmatige keuze
  //     over → een zwak token was te brute-forcen (F-RED-164). Alleen-indien-leeg,
  //     zodat een bewust gezet token nooit wordt overschreven.
  if (!props.getProperty('ADMIN_REVOKE_TOKEN')) {
    try { props.setProperty('ADMIN_REVOKE_TOKEN', Utilities.getUuid() + Utilities.getUuid()); } catch (_) {}
  }

  // 0c. Test-modus auto-verloop (F-RED-331) — herstel de live-prijs vóór de
  //     prijs-normalisatie hieronder, zodat een vergeten "koop voor €0,01"-
  //     stand niet stil blijft staan. Draait op elke doGet (idempotent).
  _herstelVerlopenTestModus_(props);

  // 1. Prijs — als waarde parseet als geheel getal >= 100, is het waarschijnlijk
  //    in centen opgeslagen door een oude deploy. Converteer naar euro's.
  const huidigePrijs = props.getProperty('PRODUCT_PRIJS');
  if (!huidigePrijs) {
    props.setProperty('PRODUCT_PRIJS', '49.00');
  } else {
    const n = parseFloat(huidigePrijs);
    // Heuristiek: alleen corrigeren bij gehele waarden >= 100 ZONDER komma/punt.
    // "49.00" blijft ongemoeid, "4900" wordt "49.00".
    if (Number.isFinite(n) && n >= 100 && !/[.,]/.test(String(huidigePrijs).trim())) {
      const gecorrigeerd = (n / 100).toFixed(2);
      props.setProperty('PRODUCT_PRIJS', gecorrigeerd);
      Logger.log('PRODUCT_PRIJS zelfhersteld: ' + huidigePrijs + ' → ' + gecorrigeerd);
    }
  }

  // 2. Productnaam — corrigeer "Boekhouding Engine" → "Boekhoudbaar"
  const huidigeNaam = props.getProperty('PRODUCT_NAAM');
  if (!huidigeNaam || /boekhouding\s*engine/i.test(huidigeNaam)) {
    props.setProperty('PRODUCT_NAAM', 'Boekhoudbaar');
    if (huidigeNaam) Logger.log('PRODUCT_NAAM zelfhersteld: ' + huidigeNaam + ' → Boekhoudbaar');
  }
}

function betaalPagina_(e) {
  const props   = PropertiesService.getScriptProperties();
  const naam    = props.getProperty('PRODUCT_NAAM')  || 'Boekhoudbaar';
  const prijsRw = props.getProperty('PRODUCT_PRIJS') || '49.00';
  // Affiliate-code uit ?ref=<code> — alleen alfanumeriek/underscore/dash,
  // max 32 tekens. Wordt doorgegeven aan Mollie als metadata zodat we
  // bij webhook-verwerking de verwijzer kunnen vastleggen.
  const refRaw = (e && e.parameter && e.parameter.ref) || '';
  const refCode = String(refRaw).replace(/[^A-Za-z0-9_-]/g, '').substring(0, 32);
  // Dubbele fallback: zelfs als zelfHerstelProductConfig_ niet heeft gedraaid,
  // corrigeer alsnog in de render-laag zodat de pagina nooit €4900 toont.
  const prijsNum = (parseFloat(prijsRw) >= 100 && !/[.,]/.test(String(prijsRw).trim()))
    ? parseFloat(prijsRw) / 100
    : parseFloat(prijsRw) || 49;
  // Nederlandse weergave: komma ipv punt, geen trailing .00 bij ronde bedragen
  const prijs = (prijsNum % 1 === 0)
    ? prijsNum.toString()
    : prijsNum.toFixed(2).replace('.', ',');

  const html = `<!DOCTYPE html><html lang="nl"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#0D1B4E">
<!-- target="_top" zorgt dat een form-submit of link uit het Apps Script
     iframe doorbreekt naar het top-window. Cruciaal voor Mollie-redirect
     (Mollie heeft X-Frame-Options: DENY → laadt niet in iframe). -->
<base target="_top">
<title>${escHtml_(naam)} — Aankoop</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap">
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{
    font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;
    background:#F7F9FC;min-height:100vh;color:#1A1A1A;
    display:flex;align-items:center;justify-content:center;padding:24px;
    -webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;
  }
  .card{
    background:#fff;border:1px solid #E5EAF2;border-radius:16px;
    padding:36px 32px;max-width:460px;width:100%;
    box-shadow:0 20px 60px rgba(13,27,78,.08),0 2px 8px rgba(13,27,78,.04);
  }
  .brand{font-size:13px;font-weight:600;letter-spacing:1.5px;text-transform:uppercase;color:#2EC4B6;margin-bottom:6px}
  h1{color:#0D1B4E;font-size:22px;font-weight:700;letter-spacing:-0.01em;margin-bottom:12px}
  .prijs{font-size:44px;font-weight:800;color:#0D1B4E;letter-spacing:-0.02em;line-height:1;margin:8px 0 4px}
  .prijs sup{font-size:22px;font-weight:700;color:#0D1B4E;vertical-align:super;margin-right:4px}
  .sub{color:#5F6B7A;font-size:13px;margin-bottom:22px}
  .voordelen{list-style:none;margin:0 0 24px;padding:0}
  .voordelen li{display:flex;align-items:flex-start;gap:10px;padding:7px 0;font-size:14px;color:#1A1A1A;line-height:1.5}
  .voordelen .v{width:18px;height:18px;border-radius:50%;background:rgba(46,196,182,.14);color:#2EC4B6;font-size:12px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;margin-top:2px}
  label.veld{display:block;font-weight:600;font-size:13px;margin:0 0 6px;color:#1A1A1A}
  input[type=text],input[type=email]{
    width:100%;padding:12px 14px;border:1px solid #E5EAF2;border-radius:8px;
    font-size:14px;font-family:inherit;margin-bottom:14px;background:#fff;
    transition:border-color .15s ease,box-shadow .15s ease;
  }
  input[type=text]:focus,input[type=email]:focus{
    outline:none;border-color:#2EC4B6;box-shadow:0 0 0 3px rgba(46,196,182,.18);
  }
  .herroepingsrecht{
    background:#F7F9FC;border:1px solid #E5EAF2;border-radius:8px;
    padding:14px 16px;margin:4px 0 16px;font-size:12px;color:#5F6B7A;line-height:1.6;
  }
  .herroepingsrecht label{display:flex;gap:10px;align-items:flex-start;font-weight:normal;margin-bottom:8px;cursor:pointer}
  .herroepingsrecht label:last-child{margin-bottom:0}
  .herroepingsrecht input[type=checkbox]{width:18px;height:18px;margin-top:1px;flex-shrink:0;accent-color:#2EC4B6;cursor:pointer}
  .btn{
    width:100%;padding:15px 18px;background:#0D1B4E;color:#fff;border:none;
    border-radius:10px;font-size:15px;font-weight:600;cursor:pointer;
    font-family:inherit;letter-spacing:.1px;
    transition:background .15s ease,transform .15s ease,box-shadow .2s ease;
  }
  .btn:hover:not(:disabled){background:#1A2A6B;transform:translateY(-1px);box-shadow:0 6px 20px rgba(13,27,78,.22)}
  .btn:disabled{background:#94A3B8;cursor:not-allowed}
  .fout{
    background:#FDECEC;color:#B91C1C;padding:10px 14px;border-radius:6px;
    font-size:13px;margin-top:12px;display:none;border:1px solid #F5B3B3;
    animation:slideDown .25s ease;
  }
  @keyframes slideDown{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
  .prijs{animation:scaleIn .6s cubic-bezier(.34,1.56,.64,1)}
  @keyframes scaleIn{from{opacity:0;transform:scale(.9)}to{opacity:1;transform:scale(1)}}
  @media(max-width:480px){
    .card{padding:24px 18px}
    h1{font-size:19px}
    .prijs{font-size:36px}
    .voordelen li{font-size:13px}
    .btn{font-size:14px;padding:14px 16px}
  }
  .hint{font-size:12px;color:#5F6B7A;text-align:center;margin-top:14px;line-height:1.5}
  .hint strong{color:#1A1A1A;font-weight:600}
  .preframe{
    background:#FFF8E1;border:1px solid #FFECB3;border-radius:8px;
    padding:12px 14px;margin-top:14px;font-size:12px;color:#5A3F00;line-height:1.5;
  }
  ::selection{background:rgba(46,196,182,.28);color:#0D1B4E}
</style></head><body>
<div class="card">
  <div class="brand">${escHtml_(naam)}</div>
  <h1>Eenmalig — geen abonnement</h1>
  <div class="prijs"><sup>€</sup>${prijs}</div>
  <div class="sub">Licentiesleutel direct per e-mail. Altijd van jou.</div>

  <ul class="voordelen">
    <li><span class="v">✓</span>Volledige ZZP-boekhouding in Google Spreadsheets</li>
    <li><span class="v">✓</span>PDF-facturen aanmaken &amp; rechtstreeks mailen</li>
    <li><span class="v">✓</span>BTW-aangifte automatisch berekend per kwartaal</li>
    <li><span class="v">✓</span>Aftrekposten automatisch gesignaleerd</li>
    <li><span class="v">✓</span>Administratie in jouw Drive; optionele AI verwerkt bonnen bij Google Gemini</li>
  </ul>

  <label class="veld" for="naam">Jouw naam</label>
  <input type="text" id="naam" placeholder="Jan Jansen" autocomplete="name">

  <label class="veld" for="email">E-mailadres</label>
  <input type="email" id="email" placeholder="jan@uwbedrijf.nl" autocomplete="email">

  <div class="herroepingsrecht">
    <label>
      <input type="checkbox" id="cb1">
      <span>Ik verzoek uitdrukkelijk om directe levering van de digitale inhoud vóór het einde van de herroepingstermijn.</span>
    </label>
    <label>
      <input type="checkbox" id="cb2">
      <span>Ik begrijp dat ik hiermee mijn herroepingsrecht verlies zodra ik de digitale inhoud ga downloaden of activeren.</span>
    </label>
  </div>

  <p class="hint">Prijs inclusief btw. Lees de <a href="https://www.boekhoudbaar.nl/voorwaarden/">voorwaarden</a>, <a href="https://www.boekhoudbaar.nl/privacy/">privacyverklaring</a> en <a href="https://www.boekhoudbaar.nl/herroepingsrecht/">informatie over herroeping en terugbetaling</a>.</p>

  <input type="hidden" id="ref" value="${escHtml_(refCode)}">
  <button class="btn" id="btn" onclick="betaal()">Bestelling met betalingsverplichting · €${prijs}</button>
  <div class="fout" id="fout"></div>

  <div class="hint"><strong>Betaling via Mollie</strong> — iDEAL, creditcard of Bancontact. Factuur volgt per e-mail.</div>

  <div class="preframe"><strong>Wat na je betaling gebeurt:</strong> je krijgt binnen een minuut een e-mail met een link. Google vraagt dan toestemming om jouw boekhoudbestand in jóuw Drive te zetten — dat is precies de bedoeling. Je data blijft 100% van jou.</div>
</div>
<script>
function betaal() {
  var naam  = document.getElementById('naam').value.trim();
  var email = document.getElementById('email').value.trim();
  if (!naam)  { toonFout('Vul je naam in.'); return; }
  if (!email || !email.includes('@')) { toonFout('Vul een geldig e-mailadres in.'); return; }
  if (!document.getElementById('cb1').checked) { toonFout('Vink het eerste vakje aan om door te gaan.'); return; }
  if (!document.getElementById('cb2').checked) { toonFout('Vink het tweede vakje aan om door te gaan.'); return; }
  var btn = document.getElementById('btn');
  var oriBtnTxt = btn.textContent;
  btn.disabled = true; btn.textContent = 'Betaling aanmaken…';
  document.getElementById('fout').style.display = 'none';
  google.script.run
    .withSuccessHandler(function(res) {
      if (res.checkoutUrl) {
        // Cruciaal: Apps Script web-apps draaien in een nested iframe
        // (script.googleusercontent.com binnen script.google.com). Mollie
        // checkout heeft X-Frame-Options: DENY — een gewone
        // window.location.href = checkoutUrl breekt NIET uit het iframe,
        // dus de klant ziet 'www.mollie.com weigerde de verbinding'.
        // window.top.location.href forceert de redirect op het top-window
        // (de echte browser-tab), zodat Mollie correct laadt.
        try {
          window.top.location.href = res.checkoutUrl;
        } catch (e) {
          // Same-origin policy block? Fallback: open in dezelfde tab op
          // het wrap-iframe niveau. Werkt op de Apps Script-deployment
          // omdat die zelf niet meer in een ander iframe gewrap't is.
          window.location.href = res.checkoutUrl;
        }
      }
      else { toonFout(res.fout || 'Betaling aanmaken mislukt.'); btn.disabled=false; btn.textContent=oriBtnTxt; }
    })
    .withFailureHandler(function(e) { toonFout('Fout: '+e.message); btn.disabled=false; btn.textContent=oriBtnTxt; })
    .maakBetaling(naam, email, (document.getElementById('ref')||{}).value||'', {directeLevering: document.getElementById('cb1').checked, verliesHerroepingsrecht: document.getElementById('cb2').checked});
}
function toonFout(t){var e=document.getElementById('fout');e.textContent=t;e.style.display='block';}
</script></body></html>`;

  return HtmlService.createHtmlOutput(html)
    .setTitle(naam + ' — Aankoop')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

// ─────────────────────────────────────────────
//  REFERRAL — KORTING-VALIDATIE
// ─────────────────────────────────────────────
//
// De refCode in de URL is de eerste 10 chars van base64-websafe(SHA-256(email))
// van een bestaande Boekhoudbaar-klant (zie Referral.gs, klant-side dialog).
// Pas korting toe als én alleen als de ref overeenkomt met een ACTIEVE
// licentiehouder én NIET de koper zelf. Cycle 67: maakt de "jij €44 i.p.v.
// €49"-belofte echt waar; voorheen werd ref alleen als Mollie-metadata
// vastgelegd, zonder feitelijke prijsverlaging.

/** Reproduceert exact dezelfde hash als Referral.gs:toonReferralDialog(). */
function _refCodeVanEmail_(email) {
  const e = String(email || '').trim().toLowerCase();
  if (!e) return '';
  return Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, e)
  ).replace(/=+$/, '').slice(0, 10);
}

/**
 * Valideert een refCode: bestaat hij als ACTIEVE licentiehouder
 * (kolom 2 = email, kolom 4 = status startend met 'actief')? Self-referral
 * — de koper kan zichzelf niet verwijzen — geeft altijd false. Resultaat
 * cached 5 minuten om sheet-scans te beperken.
 */
function _isGeldigeRefCode_(ref, koperEmail) {
  if (!ref) return false;
  // Self-referral-guard: een (eerlijke) klant kan zichzelf niet €5 korting geven
  if (ref === _refCodeVanEmail_(koperEmail)) return false;

  const cache = CacheService.getScriptCache();
  const sleutel = 'refcode_geldig_' + ref;
  const cached = cache.get(sleutel);
  if (cached === '1') return true;
  if (cached === '0') return false;

  let geldig = false;
  try {
    const sheet = getLicentieSheet_();
    const data  = sheet.getDataRange().getValues();
    for (let i = 1; i < data.length; i++) {
      const rij = data[i];
      if (!String(rij[4] || '').toLowerCase().startsWith('actief')) continue;
      if (_refCodeVanEmail_(rij[2]) === ref) { geldig = true; break; }
    }
  } catch (e) {
    Logger.log('_isGeldigeRefCode_ fout: ' + e.message);
    return false;  // fail-closed: bij twijfel geen korting (geen revenue-leak)
  }
  try { cache.put(sleutel, geldig ? '1' : '0', 300); } catch (_) {}
  return geldig;
}

// ─────────────────────────────────────────────
//  BETAALPAGINA: BETALING AANMAKEN (Mollie)
// ─────────────────────────────────────────────
function maakBetaling(klantnaam, klantEmail, refCode, toestemming) {
  // Check before cache, rate-limit or provider calls: browser checks are bypassable.
  if (!toestemming || toestemming.directeLevering !== true || toestemming.verliesHerroepingsrecht !== true) {
    return { fout: 'Bevestig beide toestemmingen voor directe levering.' };
  }
  // F-RED-331: laatste vangnet — herstel een verlopen test-modus vóór we de
  // prijs lezen, zodat een echte klant nooit voor €0,01 afrekent omdat Sam de
  // teststand vergat uit te zetten (maakBetaling kan via google.script.run
  // worden geraakt zonder voorafgaande doGet-self-heal).
  try { _herstelVerlopenTestModus_(PropertiesService.getScriptProperties()); } catch (_) {}
  klantnaam  = String(klantnaam  || '').trim();
  klantEmail = String(klantEmail || '').trim().toLowerCase();
  // Sanitiseer ref opnieuw server-side: client kan alles sturen.
  const ref = String(refCode || '').replace(/[^A-Za-z0-9_-]/g, '').substring(0, 32);
  if (!klantnaam || !klantEmail) return { fout: 'Naam en e-mail zijn verplicht.' };
  // CYCLE-8 FIX: max-length defense (RFC 5321 email = 254 chars; klantnaam
  // > 200 chars wijst op script-attack of accidental paste). Voorheen geen
  // bovengrens → grote payloads konden GAS-quota verbruiken of Mollie
  // afkappen op onbekende manier.
  if (klantnaam.length > 200) {
    return { fout: 'Naam is te lang (max 200 tekens). Gebruik je gewone bedrijfs- of persoonsnaam.' };
  }
  if (klantEmail.length > 254) {
    return { fout: 'E-mailadres is te lang. Controleer of je geen typefout hebt gemaakt.' };
  }
  // Format-check zodat de licentie-mail later (na betaling) niet crasht.
  // Voor klant beter om vroeg te falen dan na betaling.
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(klantEmail)) {
    return { fout: 'Vul een geldig e-mailadres in (bijv. naam@voorbeeld.nl).' };
  }

  // CYCLE-8 FIX: idempotency tegen dubbel-klik. Als zelfde email net (binnen
  // 5 min) een checkout-URL kreeg, geef die TERUG ipv nieuwe Mollie-call.
  // Voorheen: klant die 2x op "Betalen" klikt = 2 separate Mollie-payments
  // aangemaakt → kans op 2x €49 afrekenen als ze beide doorlopen.
  const cache = CacheService.getScriptCache();
  const idemKey = 'maakBetaling_' + Utilities.computeDigest(
    Utilities.DigestAlgorithm.MD5, klantEmail
  ).map(function(b) { return (b < 0 ? b + 256 : b).toString(16).padStart(2, '0'); })
   .join('').slice(0, 16);
  const eerderUrl = cache.get(idemKey);
  if (eerderUrl) {
    Logger.log('maakBetaling idempotent retour van checkout-URL voor ' + klantEmail.slice(0, 3) + '***');
    return { checkoutUrl: eerderUrl };
  }

  // CYCLE-8 FIX: rate-limit per email (max 5 betalingen/uur). Voorkomt dat
  // attacker met geldig email-formaat de Mollie-API spamt en daarmee onze
  // quota uitput / Mollie ons blokkeert.
  const rateLimitKey = 'rate_maakBetaling_' + idemKey;
  const huidig = parseInt(cache.get(rateLimitKey) || '0', 10);
  if (huidig >= 5) {
    return { fout: 'Te veel betalingspogingen voor dit e-mailadres. Wacht een uur of neem contact op via support@boekhoudbaar.nl.' };
  }
  cache.put(rateLimitKey, String(huidig + 1), 3600);  // 1 uur

  const props     = PropertiesService.getScriptProperties();
  const mollieKey = props.getProperty('MOLLIE_API_KEY');
  const prijsRw   = props.getProperty('PRODUCT_PRIJS') || '49.00';
  const productnm = props.getProperty('PRODUCT_NAAM')  || 'Boekhoudbaar';
  const webAppUrl = ScriptApp.getService().getUrl();
  // Dubbele fallback — zelfs als self-heal niet draaide, reken geen €4900 af.
  const prijs = (parseFloat(prijsRw) >= 100 && !/[.,]/.test(String(prijsRw).trim()))
    ? (parseFloat(prijsRw) / 100).toFixed(2)
    : prijsRw;

  if (!mollieKey) return { fout: 'Betalingsprovider niet geconfigureerd. Neem contact op.' };

  // Cycle 67: pas €5 referral-korting toe bij geldige ref. fail-closed →
  // bij sheet-fout, lege/onbekende ref of self-referral blijft het volle
  // bedrag staan (geen revenue-leak).
  // Bij test-prijs (€0.01) zou korting de eindprijs onder Mollie's minimum
  // brengen → klem op €0.01 zodat de checkout altijd werkt.
  const REF_KORTING_RW = parseFloat(props.getProperty('REF_KORTING') || '5');
  const REF_KORTING   = isFinite(REF_KORTING_RW) && REF_KORTING_RW >= 0 ? REF_KORTING_RW : 5;
  const refGeldig   = _isGeldigeRefCode_(ref, klantEmail);
  const eindprijsRw = refGeldig
    ? Math.max(0.01, parseFloat(prijs) - REF_KORTING)
    : parseFloat(prijs);
  const eindprijs = eindprijsRw.toFixed(2);

  try {
    const resp = UrlFetchApp.fetch('https://api.mollie.com/v2/payments', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + mollieKey },
      payload: JSON.stringify({
        amount:      { value: eindprijs, currency: 'EUR' },
        description: productnm + ' — ' + klantnaam +
                     (refGeldig ? ' (€' + REF_KORTING + ' referral-korting)' : ''),
        // Website-bedanktpagina i.p.v. de kale Apps Script-kaart: daar staat
        // de 5-stappen-walkthrough incl. het "Google heeft deze app niet
        // geverifieerd"-scherm waar de meeste activaties op stranden.
        // Keep personal information out of browser history and referrers.
        redirectUrl: 'https://www.boekhoudbaar.nl/bedankt/',
        webhookUrl:  webAppUrl,
        metadata: {
          naam: klantnaam, email: klantEmail, ref: refGeldig ? ref : '',
          refKortingToegepast: refGeldig ? REF_KORTING : 0,
          toestemming: { directeLevering: true, verliesHerroepingsrecht: true,
            vastgelegdOp: new Date().toISOString(), versie: '2026-12-02' },
        },
        method:      ['ideal', 'creditcard', 'bancontact'],
      }),
      muteHttpExceptions: true,
    });

    let data;
    try { data = JSON.parse(resp.getContentText()); }
    catch (parseErr) {
      Logger.log('Mollie non-JSON response: ' + resp.getContentText().slice(0, 500));
      return { fout: 'Betalingsprovider gaf onverwachte respons. Probeer opnieuw of neem contact op.' };
    }

    if (data.status >= 400 || !data._links || !data._links.checkout || !data._links.checkout.href) {
      Logger.log('Mollie fout/onvolledige response: ' + resp.getContentText().slice(0, 500));
      return { fout: 'Betaling aanmaken mislukt. Probeer opnieuw.' };
    }
    // CYCLE-8 FIX: cache de checkout-URL voor idempotency bij dubbel-klik.
    // 5 min TTL — lang genoeg dat klant op "Betalen" kan klikken zonder
    // dubbel-charge-risico, kort genoeg dat een echte 2e betaling (later)
    // wel doorgaat.
    try { cache.put(idemKey, data._links.checkout.href, 300); } catch (_) {}
    return { checkoutUrl: data._links.checkout.href };
  } catch (err) {
    Logger.log('maakBetaling fout: ' + err.message);
    return { fout: 'Netwerkfout bij betaling aanmaken. Probeer over een minuut opnieuw.' };
  }
}

// ─────────────────────────────────────────────
//  MOLLIE WEBHOOK — betaling verwerken
// ─────────────────────────────────────────────
function verwerkMollieWebhook_(e) {
  const paymentId = e && e.parameter && e.parameter.id;
  if (typeof paymentId !== 'string' || !/^tr_[A-Za-z0-9_]{1,100}$/.test(paymentId)) return;

  const props     = PropertiesService.getScriptProperties();
  const mollieKey = props.getProperty('MOLLIE_API_KEY');
  if (!mollieKey) throw new Error('MOLLIE_API_KEY niet ingesteld');

  // Always retrieve current provider state: a paid ID can later be refunded.

  // Exclusieve lock — voorkomt race-condition bij gelijktijdige webhooks
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('Lock timeout voor ' + paymentId);

  try {
    // Haal status op bij Mollie (webhook bevat alleen id, geen status)
    const resp = UrlFetchApp.fetch('https://api.mollie.com/v2/payments/' + paymentId, {
      headers: { Authorization: 'Bearer ' + mollieKey },
      muteHttpExceptions: true,
    });
    if (resp.getResponseCode() !== 200) throw new Error('Mollie API ' + resp.getResponseCode());
    const betaling = JSON.parse(resp.getContentText());

    if (betaling.status !== 'paid') return; // Openstaand of geannuleerd — geen actie

    // CYCLE 79: refund/chargeback-flow. Mollie stuurt de webhook OPNIEUW
    // op hetzelfde paymentId zodra er een refund of chargeback plaatsvindt.
    // De payment-status blijft 'paid' maar amountRefunded/amountChargedBack
    // bevat dan een waarde. We trekken de licentie in zodra geld terug is.
    // Komt VOOR de mode/amount-check uit cycle 77: een refund-webhook hoeft
    // niet door provisioning-guards heen — we revoken alleen.
    //
    // VOORHEEN: refund-webhook werd genegeerd — klant kreeg geld terug maar
    // hield toegang. Financieel + reputatie-risico (precedent voor misbruik).
    //
    // Beleid:
    //   chargeback        → altijd revoke (bank heeft de transactie omgekeerd)
    //   volledige refund  → revoke (klant heeft geld terug)
    //   partiële refund   → laat licentie staan, log waarschuwing aan owner
    //
    // Idempotent: een rij die al 'Ingetrokken — …' is wordt niet opnieuw
    // bijgewerkt.
    const refunded    = parseFloat((betaling.amountRefunded   || {}).value || '0');
    const chargedBack = parseFloat((betaling.amountChargedBack || {}).value || '0');
    const betaaldVal  = parseFloat((betaling.amount            || {}).value || '0');
    if (chargedBack > 0 || (refunded > 0 && refunded >= betaaldVal - 0.001)) {
      const reden = chargedBack > 0 ? 'chargeback' : 'refund';
      trekLicentieIn_(paymentId, reden);
      // Revocation errors throw, keeping the event retryable.
      return;
    }
    if (refunded > 0) {
      // Partiële refund — laat licentie actief maar log voor handmatige opvolging.
      try { schrijfAuditLog_('Mollie partiële refund', 'paymentId=' + paymentId +
        ' refunded=€' + refunded.toFixed(2) + ' van €' + betaaldVal.toFixed(2)); } catch (_) {}
    }

    // CYCLE 77: defense-in-depth — verifieer mode + bedrag voordat we provisionen.
    // VOORHEEN: een attacker die een test-payment van €0,01 op dezelfde Mollie-
    // account aanmaakt, kon dat tr_-id naar de prod-webhook POSTen. De API gaf
    // status='paid' terug → licentie geactiveerd zonder dat er €49 was betaald.
    // Nu: een live-API-key eist mode='live', en het bedrag moet minimaal de
    // referral-korte prijs zijn (PRODUCT_PRIJS − REF_KORTING). Currency moet
    // EUR zijn (Mollie kan multi-currency; onze checkout doet alleen EUR).
    //
    // Falen = return (HTTP 200) i.p.v. throw: Mollie stopt direct met retryen
    // van een onterecht aangeleverd payment-id, en de log toont waarom.
    const verwachteMode = String(mollieKey).startsWith('live_') ? 'live' : 'test';
    if (betaling.mode !== verwachteMode) {
      Logger.log('Mollie webhook afgewezen: mode=' + betaling.mode +
        ' (verwacht ' + verwachteMode + ') voor ' + paymentId);
      return;
    }
    const prijsRw = props.getProperty('PRODUCT_PRIJS') || '49.00';
    const verwachtPrijs = (parseFloat(prijsRw) >= 100 && !/[.,]/.test(String(prijsRw).trim()))
      ? parseFloat(prijsRw) / 100
      : parseFloat(prijsRw);
    const REF_KORTING_RW = parseFloat(props.getProperty('REF_KORTING') || '5');
    const REF_KORTING = isFinite(REF_KORTING_RW) && REF_KORTING_RW >= 0 ? REF_KORTING_RW : 5;
    const minPrijs = Math.max(0.01, verwachtPrijs - REF_KORTING);
    const amount = betaling.amount || {};
    const betaaldBedrag = parseFloat(amount.value || '0');
    if (amount.currency !== 'EUR' || !isFinite(betaaldBedrag) || !isFinite(minPrijs) || betaaldBedrag < minPrijs) {
      Logger.log('Mollie webhook afgewezen: bedrag €' + betaaldBedrag + ' ' +
        (amount.currency || '?') + ' < minimum €' + minPrijs.toFixed(2) +
        ' EUR voor ' + paymentId);
      return;
    }

    // CYCLE 72: hard-guard op TEMPLATE_SS_ID. Zonder template kan de copy-link
    // niet worden opgebouwd. Throw VÓÓR enige provisioning (appendRow / cache /
    // mail), zodat (a) er niets wordt opgeslagen en (b) doPost een HTTP 500
    // teruggeeft → Mollie retryt de webhook (max 10× over 26u). Zodra
    // TEMPLATE_SS_ID is gezet slaagt die retry vanzelf en krijgt de klant
    // alsnog direct een werkende link.
    //
    // VOORHEEN: de licentie werd opgeslagen + er ging een valse "link volgt
    // binnen 24 uur"-mail uit. De idempotency-cache/sheet-check blokkeerde
    // daarna élke retry → klant had betaald, kreeg nooit een werkende link.
    if (!props.getProperty('TEMPLATE_SS_ID')) {
      throw new Error('TEMPLATE_SS_ID ontbreekt — provisioning afgebroken voor ' +
        paymentId + '. Mollie retryt; zet de Script Property en de volgende poging slaagt.');
    }

    // Dubbele check in sheet (CacheService kan verlopen zijn na GAS-restart)
    const sheet = getLicentieSheet_();
    borgExtraKolommen_(sheet);
    const data  = sheet.getDataRange().getValues();
    const mailCol = Math.max(14, (data[0] || []).indexOf('Licentiemail status'));
    const toestemmingCol = Math.max(15, (data[0] || []).indexOf('Checkouttoestemming'));
    for (let i = 1; i < data.length; i++) {
      if (String(data[i][8]) === paymentId) {
        // Retry only deliveries created by this version. Never re-mail legacy rows
        // merely because they predate the delivery marker.
        if (data[i][mailCol] === 'pending') {
          const toestemming = data[i][toestemmingCol] ? JSON.parse(data[i][toestemmingCol]) : undefined;
          stuurLicentiemail_(String(data[i][1]), String(data[i][2]), String(data[i][0]), toestemming);
          sheet.getRange(i + 1, mailCol + 1).setValue('aangeboden');
        }
        return; // Al verwerkt
      }
    }

    // Genereer en sla licentiesleutel op.
    // Defense-in-depth: strip HTML-actieve tekens al voor opslag.
    // Output-escaping blijft verplicht, maar zo zit vervuilde data
    // niet in de CRM.
    const meta    = betaling.metadata || {};
    const naam    = saneerNaam_(String(meta.naam  || 'Klant'));
    const email   = String(meta.email || '').trim().toLowerCase();
    const ref     = String(meta.ref   || '').replace(/[^A-Za-z0-9_-]/g, '').substring(0, 32);
    const sleutel = genereerSleutel_();

    const rij = [
      sleutel, _sheetTekst_(naam), _sheetTekst_(email), 'Standaard', 'Actief', '',
      '', new Date(), paymentId, new Date(), '', ref, '', '',
    ];
    rij[mailCol] = 'pending';
    rij[toestemmingCol] = meta.toestemming ? JSON.stringify(meta.toestemming) : '';
    const rijNummer = data.length + 1;
    sheet.appendRow(rij);

    // Durable pending state survives cache eviction, provider failure and restart.
    // A provider acceptance is not evidence of inbox delivery; bounce stays separate.
    if (!email) throw new Error('Licentiemail mist ontvanger voor ' + paymentId);
    stuurLicentiemail_(naam, email, sleutel, meta.toestemming);
    sheet.getRange(rijNummer, mailCol + 1).setValue('aangeboden');

    // Defense-in-depth: log alleen eerste 8 tekens van sleutel zodat
    // een gelekte log niet direct de volledige code onthult.
    Logger.log('Licentie aangemaakt: ' + sleutel.substring(0, 8) + '… voor ' + email);

  } finally {
    lock.releaseLock();
  }
}

// ─────────────────────────────────────────────
//  OTP — STAP 1: CODE AANVRAGEN
// ─────────────────────────────────────────────
function aanvraagOtpEndpoint_(e) {
  const email = String((e.parameter.email || '')).trim().toLowerCase();
  if (!email.includes('@')) return jsonResp_({ ok: false, fout: 'Ongeldig e-mailadres.' });

  const sheet = getLicentieSheet_();
  const data  = sheet.getDataRange().getValues();
  let gevonden = false;
  for (let i = 1; i < data.length; i++) {
    // CYCLE-29: startsWith('actief') ipv === 'actief' voor consistentie met
    // onboardedEndpoint_/herstuurLicentieEndpoint_/admin-counters. Anders
    // krijgen klanten met manueel-gezette varianten ('Actief (handmatig)',
    // 'Actief — trial', 'Actief — vervolg') silent 'geen actieve licentie'.
    if (String(data[i][2]).toLowerCase() === email &&
        String(data[i][4] || '').toLowerCase().startsWith('actief')) { gevonden = true; break; }
  }
  if (!gevonden) {
    // Massa-enumeratie throttelen via een APARTE globale bucket (niet de bekend-
    // bucket → geen DoS-saturatie van legitieme klanten). De behulpzame typo-
    // melding blijft intact: binnen de cap krijgt een onbekend adres gewoon nuttig
    // antwoord, maar een wordlist-aanval op het klantenbestand wordt globaal afgeknepen.
    const onbekendCap = rateLimit_(e, { actie: 'aanvraag-otp-onbekend', globaal: 200, windowMin: 60 });
    if (onbekendCap) return onbekendCap;
    return jsonResp_({ ok: false, fout: 'Dit e-mailadres is niet bekend als klant. Controleer het e-mailadres waarmee je hebt gekocht.' });
  }

  // Globaal-cap pas tellen voor BEKENDE klanten (red-team #2 fix). Unknown-email
  // requests passeren router's per-email-cap (5/u) maar mogen niet bijdragen
  // aan de globale bucket — anders kan 500 fake adressen de cap saturen.
  const globaalLimit = rateLimit_(e, { actie: 'aanvraag-otp-bekend', globaal: 500, windowMin: 60 });
  if (globaalLimit) return globaalLimit;

  // Rate limit: max 1 aanvraag per 60 seconden
  const props  = PropertiesService.getScriptProperties();
  const lastTs = parseInt(props.getProperty('otp_ts_' + email) || '0');
  if (Date.now() - lastTs < 60000) {
    return jsonResp_({ ok: false, fout: 'Even wachten — je kunt eens per minuut een code aanvragen.' });
  }

  // Crypto-secure 6-digit OTP via UUID-bytes (Math.random is voorspelbaar)
  const uuidHex = Utilities.getUuid().replace(/-/g, '');
  const otpInt = parseInt(uuidHex.substring(0, 8), 16) % 1000000;
  const otp = String(otpInt).padStart(6, '0');
  props.setProperty('otp_' + email, JSON.stringify({ code: otp, expiry: Date.now() + 15 * 60 * 1000 }));
  props.setProperty('otp_ts_' + email, String(Date.now()));
  stuurOtpMail_(email, otp);
  return jsonResp_({ ok: true });
}

// ─────────────────────────────────────────────
//  OTP — STAP 2: ACTIVEREN MET CODE
// ─────────────────────────────────────────────
function activeerOtpEndpoint_(e) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return jsonResp_({ ok: false, fout: 'Even druk. Probeer opnieuw.' });
  try { return activeerOtpEndpoint_ZonderLock_(e); }
  finally { lock.releaseLock(); }
}

function activeerOtpEndpoint_ZonderLock_(e) {
  const email = String((e.parameter.email || '')).trim().toLowerCase();
  const otp   = String((e.parameter.otp   || '')).trim();
  const ssId  = String((e.parameter.ssId  || '')).trim();

  if (!email || !otp) return jsonResp_({ ok: false, fout: 'E-mail en code zijn verplicht.' });

  const props  = PropertiesService.getScriptProperties();
  const otpRaw = props.getProperty('otp_' + email);
  if (!otpRaw) return jsonResp_({ ok: false, fout: 'Geen code aangevraagd of al gebruikt. Vraag opnieuw een code aan.' });

  let otpObj;
  try { otpObj = JSON.parse(otpRaw); } catch (_) { return jsonResp_({ ok: false, fout: 'Ongeldige code.' }); }

  if (Date.now() > otpObj.expiry) {
    props.deleteProperty('otp_' + email);
    props.deleteProperty('otp_pogingen_' + email);
    return jsonResp_({ ok: false, fout: 'Code verlopen (geldig 15 min). Vraag een nieuwe code aan.' });
  }

  // Brute-force bescherming — na 5 foute pogingen, OTP ongeldig verklaren
  // (attacker moet opnieuw rate-limited aanvraag doen = max 1/min)
  const pogingenKey = 'otp_pogingen_' + email;
  const pogingen = parseInt(props.getProperty(pogingenKey) || '0');
  if (pogingen >= 5) {
    props.deleteProperty('otp_' + email);
    props.deleteProperty(pogingenKey);
    return jsonResp_({ ok: false, fout: 'Te veel foute pogingen. Vraag een nieuwe code aan.' });
  }

  // Constant-time vergelijk voorkomt timing-attack (leak van code byte-voor-byte)
  if (!veiligVergelijk_(otpObj.code, otp)) {
    props.setProperty(pogingenKey, String(pogingen + 1));
    const resterend = 5 - (pogingen + 1);
    return jsonResp_({
      ok: false,
      fout: 'Onjuiste code. ' + (resterend > 0 ? 'Nog ' + resterend + ' poging(en).' : 'Vraag een nieuwe code aan.'),
    });
  }

  // Eenmalig gebruik — code + poging-teller direct verwijderen
  props.deleteProperty('otp_' + email);
  props.deleteProperty('otp_ts_' + email);
  props.deleteProperty(pogingenKey);

  // Zoek actieve licentie voor dit e-mailadres
  const sheet = getLicentieSheet_();
  const data  = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][2]).toLowerCase() !== email) continue;
    // CYCLE-29: zie aanvraagOtpEndpoint_ — startsWith('actief') voor
    // consistentie met varianten als 'Actief (handmatig)' etc.
    if (!String(data[i][4] || '').toLowerCase().startsWith('actief')) continue;

    const sleutel    = String(data[i][0]);
    const naam       = String(data[i][1]);
    const huidigSsId = String(data[i][6] || '');

    if (ssId) {
      if (!huidigSsId) {
        sheet.getRange(i + 1, 7).setValue(ssId); // Eerste activatie — bind spreadsheet-ID
      } else if (huidigSsId !== ssId) {
        return jsonResp_({ ok: false, fout: 'Licentie is al actief op een andere spreadsheet. Neem contact op via support@boekhoudbaar.nl' });
      }
    }
    sheet.getRange(i + 1, 10).setValue(new Date());
    return jsonResp_({ ok: true, sleutel, naam });
  }
  return jsonResp_({ ok: false, fout: 'Geen actieve licentie gevonden voor dit e-mailadres.' });
}

// ─────────────────────────────────────────────
//  OTP E-MAIL
// ─────────────────────────────────────────────
function stuurOtpMail_(email, otp) {
  const props    = PropertiesService.getScriptProperties();
  const brevoKey = props.getProperty('BREVO_API_KEY') || '';
  const vanEmail = props.getProperty('VAN_EMAIL')     || 'info@boekhoudbaar.nl';
  const vanNaam  = props.getProperty('VAN_NAAM')      || 'Sam van Boekhoudbaar';
  const replyTo  = props.getProperty('SUPPORT_EMAIL') || 'support@boekhoudbaar.nl';
  const kvk      = props.getProperty('KVK_NUMMER')    || '';
  const btw      = props.getProperty('BTW_NUMMER')    || '';

  const html = `<!DOCTYPE html><html lang="nl"><body style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:20px;background:#f8fafc">
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden">Je 6-cijferige activeringscode is ${otp} — geldig 15 minuten.</div>
  <div style="background:#0D1B4E;padding:24px;border-radius:10px 10px 0 0;text-align:center">
    <h2 style="color:#fff;margin:0;font-size:18px;font-weight:700;letter-spacing:-0.01em">Boekhoudbaar — Activeringscode</h2>
  </div>
  <div style="background:#fff;padding:26px 24px;border:1px solid #E5EAF2;border-top:none;border-radius:0 0 10px 10px">
    <p style="color:#1A1A1A;margin:0 0 14px">Je activeringscode:</p>
    <div style="background:#F7F9FC;border:1px solid #E5EAF2;border-radius:10px;padding:20px;text-align:center;margin:16px 0">
      <code style="font-size:36px;font-weight:800;color:#0D1B4E;letter-spacing:8px">${otp}</code>
    </div>
    <p style="color:#666;font-size:13px">Geldig voor <strong>15 minuten</strong>. Voer de code in de spreadsheet in.</p>
    <p style="color:#999;font-size:11px;margin-top:12px">Heb je geen code aangevraagd? Negeer dit bericht.</p>
    <hr style="border:none;border-top:1px solid #e2e8f0;margin:18px 0 12px">
    <p style="color:#94a3b8;font-size:11px;line-height:1.5;margin:0">
      Vragen? <a href="mailto:${replyTo}" style="color:#0D1B4E">${replyTo}</a><br>
      Hoven Strategy &amp; Solutions${kvk ? ' · KvK ' + kvk : ''}${btw ? ' · BTW ' + btw : ''}
    </p>
  </div></body></html>`;

  const textBody = 'Je activeringscode Boekhoudbaar: ' + otp + '\n\n' +
    'Geldig 15 minuten. Voer in via de spreadsheet.\n\n' +
    'Geen code aangevraagd? Negeer dit bericht.\n\n' +
    '— Vragen? ' + replyTo + '\n' +
    'Hoven Strategy & Solutions' + (kvk ? ' · KvK ' + kvk : '') + (btw ? ' · BTW ' + btw : '') + '\n';

  if (brevoKey) {
    try {
      // klant-mail-ok[klant-transactioneel]: activeringscode (OTP) via Brevo; klant vroeg erom
      const resp = UrlFetchApp.fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'post', contentType: 'application/json',
        headers: { 'api-key': brevoKey, 'accept': 'application/json' },
        payload: JSON.stringify({
          sender: { name: vanNaam, email: vanEmail },
          replyTo: { email: replyTo, name: vanNaam },
          to: [{ email }],
          subject: 'Je activeringscode: ' + otp + ' (15 min geldig) — Boekhoudbaar',
          htmlContent: html,
          textContent: textBody,
          headers: {
            'List-Unsubscribe': '<mailto:' + replyTo + '?subject=Unsubscribe>',
          },
        }),
        muteHttpExceptions: true,
      });
      const code = resp.getResponseCode();
      if (code >= 200 && code < 300) return;  // succes — geen fallback nodig
      Logger.log('Brevo OTP-mail faalde (HTTP ' + code + '): ' + resp.getContentText().slice(0, 300) + ' — fallback MailApp');
    } catch (err) {
      Logger.log('Brevo OTP exception: ' + err.message + ' — fallback MailApp');
    }
  }
  // Fallback: MailApp via Google Workspace (lager limiet maar reliable).
  // klant-mail-ok[klant-transactioneel]: activeringscode (OTP) via MailApp-fallback; klant vroeg erom
  MailApp.sendEmail({
    to: email,
    subject: 'Je activeringscode: ' + otp + ' (15 min geldig) — Boekhoudbaar',
    body: textBody,
    htmlBody: html,
    replyTo: replyTo,
    name: vanNaam,
  });
}

// ─────────────────────────────────────────────
//  VALIDEER-ENDPOINT (aangeroepen door Licentie.gs)
// ─────────────────────────────────────────────
function valideerEndpoint_(e) {
  const sleutel      = String((e.parameter.sleutel     || '')).trim().toUpperCase();
  const installatieId = String((e.parameter.installatie || '')).trim();

  if (!sleutel) return jsonResp_({ geldig: false, fout: 'Geen sleutel opgegeven.' });

  // Rate-limit: max 10 validaties per sleutel per uur (beschermt tegen brute-force).
  // Gebruik volledige sleutel ipv eerste 16 tekens — anders zouden twee licenties
  // met gelijke prefix dezelfde rate-limit bucket delen (cross-user DoS-risico).
  const cache = CacheService.getScriptCache();
  const cacheKey = 'valRate_' + sleutel;
  const pogingen = parseInt(cache.get(cacheKey) || '0');
  if (pogingen >= 10) {
    return jsonResp_({ geldig: false, fout: 'Te veel validatiepogingen. Probeer over een uur opnieuw.' });
  }
  cache.put(cacheKey, String(pogingen + 1), 3600);

  try {
    const sheet = getLicentieSheet_();
    const data  = sheet.getDataRange().getValues();

    for (let i = 1; i < data.length; i++) {
      if (String(data[i][0]).toUpperCase() !== sleutel) continue;

      const status    = String(data[i][4] || '').toLowerCase();
      const vervaldat = data[i][5] ? new Date(data[i][5]) : null;

      // CYCLE-42: startsWith('ingetrokken') ipv strict equality. Voorheen
      // werd 'Ingetrokken — rotatie' (cycle 31) niet herkend → een gerotireerde
      // sleutel bleef geldig valideren → klant (of attacker met oude sleutel)
      // kon de spreadsheet blijven gebruiken. Plus bounce-status werd niet
      // gecheckt → klant met onbereikbare email kon door zonder dat wij hen
      // konden bereiken voor support.
      if (status.startsWith('ingetrokken')) return jsonResp_({ geldig: false, permanent: true, fout: 'Licentie is ingetrokken.' });
      // AVG art. 17: een op-verzoek-verwijderde licentie blijft permanent ongeldig.
      // Voorheen matchte 'Verwijderd op verzoek' geen enkele negatieve status ->
      // bleef geldig:true valideren EN de installatie-binding (kolom 7) werd hieronder
      // opnieuw vrijgegeven. Data-export werkt buiten de licentie-gate om.
      if (status.startsWith('verwijderd')) return jsonResp_({ geldig: false, permanent: true, fout: 'Deze licentie is op je eigen verzoek verwijderd (AVG art. 17).' });
      // F-RED-162: GEEN permanent:true. Een hard-bounce (mogelijk via een gelekt/
      // gespooft Brevo-webhooktoken) mag een BETALENDE klant niet instant bricken
      // + z'n 90-daagse offline-grace-anker wissen. Zonder permanent rijdt de klant
      // de grace uit (tijd om de mail te herstellen / support te mailen) i.p.v. een
      // directe lockout — analoog aan F-RED-161 (transiente fout wist anker niet).
      if (status === 'bounce') return jsonResp_({ geldig: false, fout: 'Je product is gepauzeerd omdat e-mails naar je adres blijven bouncen. Mail support@boekhoudbaar.nl vanaf een adres dat post ontvangt — dan zetten we hem direct weer aan.' });

      // CYCLE 79: grace-period bij verlopen licentie. Een harde cut-off op
      // de exacte vervaldatum drukt klanten midden in hun werkflow eruit
      // (factuur half klaar → toegang weg → support-ticket). 14 dagen
      // verlenging geeft tijd om te verlengen met een banner-waarschuwing.
      // Past nu alleen op licenties mét vervaldatum (trials, expliciete
      // setting); €49-eenmalig heeft geen vervaldatum dus blijft geldig.
      const GRACE_DAGEN = 14;
      let graceWaarschuwing = null;
      if (vervaldat && vervaldat < new Date()) {
        const dagenVerlopen = Math.floor((new Date() - vervaldat) / 86400000);
        if (dagenVerlopen > GRACE_DAGEN) {
          return jsonResp_({ geldig: false, permanent: true, fout: 'Licentie is verlopen.' });
        }
        const dagenResterend = GRACE_DAGEN - dagenVerlopen;
        graceWaarschuwing = 'Je licentie is verlopen. Je hebt nog ' + dagenResterend +
          ' dag' + (dagenResterend === 1 ? '' : 'en') + ' om te verlengen.';
      }

      // Registreer installatie-ID bij eerste activatie (één installatie per sleutel)
      const huidigInstId = String(data[i][6] || '');
      if (installatieId && !huidigInstId) {
        sheet.getRange(i + 1, 7).setValue(installatieId);
      } else if (huidigInstId && installatieId && huidigInstId !== installatieId) {
        return jsonResp_({ geldig: false, permanent: true, fout: 'Licentie is al actief op een andere installatie.' });
      }

      // Update laatste validatie
      sheet.getRange(i + 1, 10).setValue(new Date());

      const resp = { geldig: true, naam: data[i][1], versie: data[i][3] || 'Standaard' };
      if (graceWaarschuwing) resp.waarschuwing = graceWaarschuwing;
      return jsonResp_(resp);
    }
    // N-M1-1: BEWUST géén permanent:true. "Niet gevonden" is óók precies wat een
    // lege/verkeerd-geconfigureerde licentie-sheet (bv. een standby met foute
    // LICENTIE_SHEET_ID) voor ÉLKE sleutel teruggeeft. Zou dit het grace-anker
    // wissen, dan ligt bij zo'n ops-fout de hele betalende basis eruit zodra de
    // server even onbereikbaar wordt. Een echt-verwijderde sleutel is zeldzaam
    // (revokes zetten status='ingetrokken', ze verwijderen de rij niet); die
    // klant rijdt hooguit de grace-periode uit. Veiligheid > die randcase.
    return jsonResp_({ geldig: false, fout: 'Licentiesleutel niet gevonden.' });
  } catch (err) {
    // Geen err.message naar buiten — kan sheet-id's/interne paden lekken
    // naar elke klant-kopie (consistent met revoke-/roteerEndpoint_).
    Logger.log('Valideer fout: ' + err.message);
    return jsonResp_({ geldig: false, fout: 'Interne fout — probeer het later opnieuw.' });
  }
}

// ─────────────────────────────────────────────
//  CONFIG-ENDPOINT — centrale product-versie + bericht
// ─────────────────────────────────────────────
/**
 * Klant-kopie vraagt dit 1× per 24u op voor:
 *  - versie      — huidige product-versie (vergelijkt met eigen PRODUCT_VERSIE)
 *  - bericht     — optionele globale banner-tekst (leeg = geen banner)
 *  - flags       — feature-flag object voor toekomstige gradual rollouts
 *
 * Geen authenticatie nodig: het is publieke product-metadata.
 */
function configEndpoint_(e) {
  const props = PropertiesService.getScriptProperties();
  let flags = {};
  let belastingTarieven = null;
  let featureMeldingen = {};
  let versieKritiekVoor = [];
  try { flags = JSON.parse(props.getProperty('FEATURE_FLAGS') || '{}'); } catch (_) {}
  try { belastingTarieven = JSON.parse(props.getProperty('BELASTING_TARIEVEN') || 'null'); } catch (_) {}
  try { featureMeldingen = JSON.parse(props.getProperty('FEATURE_MELDINGEN') || '{}'); } catch (_) {}
  // Lijst van versie-strings waarvoor een kritieke upgrade nodig is (bijv. BTW-fix
  // in 2.8.0 → ['2.7.0', '2.6.0', ...] zodat alleen die klanten de modal zien).
  // Lege lijst = geen kritieke updates op dit moment.
  try { versieKritiekVoor = JSON.parse(props.getProperty('VERSIE_KRITIEK_VOOR') || '[]'); } catch (_) {}
  return jsonResp_({
    versie:               props.getProperty('PRODUCT_VERSIE') || '2.1.0',
    versieErnst:          props.getProperty('VERSIE_ERNST') || 'normaal',  // 'normaal' | 'kritiek'
    versieToelichting:    props.getProperty('VERSIE_TOELICHTING') || '',
    versieInstructiesUrl: props.getProperty('VERSIE_INSTRUCTIES_URL') || 'https://boekhoudbaar.nl/update/',
    versieKritiekVoor:    versieKritiekVoor,
    bericht:              props.getProperty('GLOBAL_BERICHT') || '',
    flags:                flags,
    features:             flags,           // alias voor isFeatureIngeschakeld_
    featureMeldingen:     featureMeldingen,
    belastingTarieven:    belastingTarieven,  // null = client gebruikt lokale fallback
    // F-SCALE-141b: warme-standby-URL → client synct 'm naar LICENTIE_SERVER_URL_FALLBACK (leeg = geen push).
    licentieServerUrlFallback: props.getProperty('STANDBY_SERVER_URL') || '',
    // F-SCALE-332: centraal Gemini-model → _geminiModel_ gebruikt 'm bij model-EOL ZONDER code-push (leeg = lokale property/default wint).
    geminiModel:          props.getProperty('GEMINI_MODEL_CENTRAAL') || '',
  });
}

// ─────────────────────────────────────────────
//  UPDATE-BUNDLE — code-bundle voor assisted manual update (Tier 2.1)
// ─────────────────────────────────────────────
/**
 * Klant haalt code-bundle op voor handmatige update. Geen auto-write:
 * klant moet zelf in Apps Script editor plakken. Veilig deel van tier-2;
 * auto-apply (Apps Script Projects API) komt in tier 2.2 met rollback-infra.
 *
 * Sam zet per release: ScriptProperty `UPDATE_BUNDLE_<versie>` = JSON met:
 *   { files: [ {naam, source, type} ], generatedAt: ISO-date }
 * Server berekent SHA-256 hash voor verify, voegt expiry toe (15 min),
 * vereist licentiesleutel + email om aan elkaar gebonden te zijn.
 */
function updateBundleEndpoint_(e) {
  const sleutel = String((e.parameter.sleutel || '')).trim().toUpperCase();
  const email   = String((e.parameter.email   || '')).trim().toLowerCase();
  const versie  = String((e.parameter.versie  || '')).trim();

  if (!sleutel || !email || !versie) {
    return jsonResp_({ ok: false, fout: 'sleutel, email en versie zijn verplicht.' });
  }
  if (!/^[\d]+\.[\d]+\.[\d]+$/.test(versie)) {
    return jsonResp_({ ok: false, fout: 'Ongeldig versie-formaat (verwacht X.Y.Z).' });
  }

  // Verify klant-binding: sleutel moet bij email horen + status startsWith 'actief'.
  const sheet = getLicentieSheet_();
  const data  = sheet.getDataRange().getValues();
  let geldig = false;
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][0] || '').toUpperCase() !== sleutel) continue;
    if (String(data[i][2] || '').toLowerCase() !== email) continue;
    if (String(data[i][4] || '').toLowerCase().startsWith('actief')) { geldig = true; break; }
  }
  if (!geldig) {
    return jsonResp_({ ok: false, fout: 'Sleutel + email komen niet overeen met een actieve licentie.' });
  }

  const props = PropertiesService.getScriptProperties();
  const propValue = String(props.getProperty('UPDATE_BUNDLE_' + versie) || '').trim();
  if (!propValue) {
    return jsonResp_({ ok: false, fout: 'Versie ' + versie + ' is (nog) niet gepubliceerd. Mail update@boekhoudbaar.nl.' });
  }

  // Storage-strategie: ScriptProperty bevat ofwel een Drive-file-id (v3, default
  // sinds chunking onhaalbaar bleek — veel files zijn alleen al > 9KB) ofwel
  // een inline JSON-bundle (legacy v1, voor klein-test gebruik).
  //
  // Drive-file-id-detectie: alfanumeriek + underscores/strepen, lengte 25-50,
  // geen JSON-structuur. Anders proberen we 'm als inline JSON te parsen.
  let bundle = null;
  const ziatErUitAlsFileId = /^[A-Za-z0-9_-]{20,60}$/.test(propValue);
  if (ziatErUitAlsFileId) {
    try {
      const blob = DriveApp.getFileById(propValue).getBlob();
      const inhoud = blob.getDataAsString('UTF-8');
      bundle = JSON.parse(inhoud);
    } catch (driveFout) {
      return jsonResp_({ ok: false, fout: 'Bundle-file kon niet uit Drive gelezen worden: ' +
        driveFout.message + '. Check of UPDATE_BUNDLE_' + versie + ' het juiste file-id heeft en of het bestand gedeeld is.' });
    }
  } else {
    try { bundle = JSON.parse(propValue); }
    catch (_) { return jsonResp_({ ok: false, fout: 'Bundle-data corrupt op server (geen file-id en geen geldige JSON).' }); }
  }

  if (!bundle || !Array.isArray(bundle.files) || bundle.files.length === 0) {
    return jsonResp_({ ok: false, fout: 'Bundle bevat geen bestanden.' });
  }

  // Hash = SHA-256 van geserialiseerde files-array, hex-string. Klant
  // verifieert lokaal door zelfde berekening uit te voeren. Mismatch = tamper.
  const canonical = JSON.stringify(bundle.files);
  const hash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, canonical)
    .map(function(b) { return ('0' + (b & 0xff).toString(16)).slice(-2); })
    .join('');

  try { schrijfAuditLog_('update-bundle geleverd',
    'versie=' + versie + ' sleutel=' + sleutel.slice(0, 8) + '*** files=' + bundle.files.length); } catch (_) {}

  return jsonResp_({
    ok: true,
    versie: versie,
    files: bundle.files,
    hash: hash,
    expiry: Date.now() + 15 * 60 * 1000,
    generatedAt: bundle.generatedAt || null,
    bestandenAantal: bundle.files.length,
  });
}

// ─────────────────────────────────────────────
//  ONBOARDED-ENDPOINT — klant-kopie meldt geslaagde setup()
// ─────────────────────────────────────────────
/**
 * Klant-kopie roept dit aan zodra setup() voor het eerst succesvol is
 * doorlopen. Schrijft een timestamp in kolom 11 ("Onboarded op") van de
 * CRM-sheet, zodat jij in één oogopslag ziet welke klanten daadwerkelijk
 * werkend zijn vs. alleen geactiveerd.
 *
 * Idempotent — overschrijft een bestaande timestamp niet.
 */
/**
 * TELEMETRY-endpoint — klant rapporteert anomalies (BTW-invariant fail,
 * detecteerAfwijkingen_ matches, exception-traces).
 *
 * Schrijft naar 'Telemetry'-tabblad op licence-sheet zodat jij in
 * realtime ziet welke klanten welke fout krijgen op welke versie.
 *
 * Privacy: ontvangt GEEN boekhouddata, alleen structurele info
 *   (sleutel-hash, code, message, versie, timestamp).
 */
function telemetryEndpoint_(e) {
  const sleutel = String((e.parameter.sleutel || '')).trim().toUpperCase();
  const code    = String((e.parameter.code    || '')).slice(0, 80);
  const bericht = String((e.parameter.bericht || '')).slice(0, 500);
  const versie  = String((e.parameter.versie  || '')).slice(0, 20);

  if (!sleutel || !code) return jsonResp_({ ok: false, fout: 'sleutel + code verplicht' });
  let licSheet;
  try {
    licSheet = getLicentieSheet_();
    const bekend = licSheet.getDataRange().getValues().slice(1).some(function(rij) {
      return String(rij[0] || '').toUpperCase() === sleutel;
    });
    if (!bekend) return jsonResp_({ ok: false, fout: 'Ongeldige licentie.' });
  } catch (_) { return jsonResp_({ ok: false, fout: 'Opslag tijdelijk niet beschikbaar.' }); }

  // Privacy: hash sleutel voor opslag — wij hoeven niet te weten wélke klant,
  // alleen of meerdere klanten dezelfde fout hebben.
  const hash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, sleutel)
    .map(function(b) { return ('0' + (b & 0xff).toString(16)).slice(-2); })
    .join('').slice(0, 12);

  // Server-side rate-limit op (hash, code) — max 1× per uur per (klant, code).
  // Client throttled al naar 1×/uur, maar bij gemanipuleerd verzoek of
  // verschillende installaties van dezelfde licentie zou de Telemetry-tab
  // anders ongelimiteerd kunnen groeien.
  const cache = CacheService.getScriptCache();
  const rateKey = 'tel_' + hash + '_' + code.replace(/[^a-z0-9_-]/gi, '').slice(0, 40);
  if (cache.get(rateKey)) return jsonResp_({ ok: true, throttled: true });
  cache.put(rateKey, '1', 3600);

  try {
    const ss = SpreadsheetApp.openById(licSheet.getParent().getId());
    let tel = ss.getSheetByName('Telemetry');
    if (!tel) {
      tel = ss.insertSheet('Telemetry');
      tel.appendRow(['Datum', 'Klant-hash', 'Code', 'Bericht', 'Versie']);
      tel.getRange(1, 1, 1, 5).setFontWeight('bold').setBackground('#0D1B4E').setFontColor('#fff');
    }
    tel.appendRow([new Date(), hash, _sheetTekst_(code), _sheetTekst_(bericht), _sheetTekst_(versie)]);

    // Trim — houd max 5000 rijen om sheet-quotum niet te halen.
    const last = tel.getLastRow();
    if (last > 5001) tel.deleteRows(2, last - 5001);
  } catch (err) {
    Logger.log('telemetry write failed: ' + err.message);
    cache.remove(rateKey);
    return jsonResp_({ ok: false, fout: 'Foutmelding kon niet worden opgeslagen.' });
  }
  return jsonResp_({ ok: true });
}

function onboardedEndpoint_(e) {
  const sleutel = String((e.parameter.sleutel || '')).trim().toUpperCase();
  const ssId    = String((e.parameter.ssId    || '')).trim();
  if (!sleutel) return jsonResp_({ ok: false, fout: 'Geen sleutel.' });

  try {
    const sheet = getLicentieSheet_();
    ensureOnboardedKolom_(sheet);
    const data = sheet.getDataRange().getValues();

    for (let i = 1; i < data.length; i++) {
      if (String(data[i][0]).toUpperCase() !== sleutel) continue;

      // CYCLE-15: weiger onboarded-mark op niet-actieve licentie (revoked /
      // bounce / pending). Voorkomt dat ingetrokken sleutels alsnog als
      // "onboarded" gemarkeerd worden (= verwarrend voor admin-overview).
      const status = String(data[i][4] || '').toLowerCase();
      if (!status.startsWith('actief')) {
        return jsonResp_({ ok: false, fout: 'Licentie is niet actief.' });
      }

      const boundSsId = String(data[i][6] || '');
      if (ssId && boundSsId && ssId !== boundSsId) {
        return jsonResp_({ ok: false, fout: 'Spreadsheet-ID komt niet overeen.' });
      }

      // Idempotent — niet overschrijven als al geboekt
      if (data[i][10]) return jsonResp_({ ok: true, already: true });

      sheet.getRange(i + 1, 11).setValue(new Date());
      return jsonResp_({ ok: true });
    }
    return jsonResp_({ ok: false, fout: 'Sleutel niet gevonden.' });
  } catch (err) {
    Logger.log('Onboarded fout: ' + err.message);
    return jsonResp_({ ok: false, fout: 'Serverfout.' });
  }
}

/**
 * Voegt kolom 11 ('Onboarded op') toe aan oudere licentie-sheets.
 * Idempotent — no-op als kolom al bestaat.
 */
function ensureOnboardedKolom_(sheet) {
  const lastCol = sheet.getLastColumn();
  if (lastCol >= 11) return;
  sheet.getRange(1, 11)
    .setValue('Onboarded op')
    .setFontWeight('bold')
    .setBackground('#0D1B4E')
    .setFontColor('#FFFFFF');
}

// ─────────────────────────────────────────────
//  BEDANKT-PAGINA (na Mollie redirect)
// ─────────────────────────────────────────────
// DRIFT-LET-OP (F-OND-330): de LIVE Mollie-redirect gaat naar de website
// `/bedankt/` (zie de redirect-URL bij _bouwBetaalRespons_), NIET hierheen.
// Deze ?actie=bedankt-pagina is een OFF-PATH fallback (oude links / handmatige
// URL). Houd 'm consistent met website/bedankt/index.html bij elke wijziging —
// de website is de single source of truth voor de onboarding-flow-copy.
function bedanktPagina_(e) {
  const html = `<!DOCTYPE html><html lang="nl"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<!-- target=_top: zelfde reden als in betaalPagina_ — Apps Script-deployments
     draaien in een nested iframe; eventuele klikbare links moeten naar
     het top-window, niet in het iframe. -->
<base target="_top">
<!-- CYCLE-49: transactionele post-purchase pagina — niet indexeren,
     anders kunnen reviews/screenshots in zoekresultaten verschijnen. -->
<meta name="robots" content="noindex,nofollow">
<title>Betaling ontvangen</title>
<style>
  body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;
       background:#F7F9FC;min-height:100vh;display:flex;align-items:center;
       justify-content:center;padding:20px;color:#1A1A1A}
  .card{background:#fff;border-radius:16px;padding:40px;max-width:520px;
        width:100%;text-align:left;box-shadow:0 8px 32px rgba(13,27,78,.10)}
  h1{color:#0D1B4E;font-size:24px;margin:8px 0 6px;text-align:center}
  .sub{color:#5F6B7A;font-size:14px;text-align:center;margin-bottom:18px}
  .info{background:#F7F9FC;border:1px solid #E5EAF2;border-radius:8px;padding:14px;font-size:13px;color:#1A1A1A;margin:14px 0}
  .heads-up{background:#FFF8E1;border:1px solid #FFECB3;border-radius:10px;padding:14px 18px;margin:18px 0;font-size:13px;line-height:1.6;color:#5A3F00}
  .heads-up strong{color:#5A3F00}
  .heads-up ol{margin:6px 0 0;padding-left:20px}
  .heads-up li{margin:3px 0}
  .heads-up .google-note{margin-top:10px;padding-top:10px;border-top:1px dashed #E0D08A}
  p{color:#5F6B7A;font-size:13px;line-height:1.7;margin:8px 0}
</style></head><body>
<div class="card">
  <div style="font-size:44px;text-align:center">🎉</div>
  <h1>Bedankt voor je aankoop!</h1>
  <p class="sub">Je betaling is ontvangen. Binnen 5 minuten staat er een e-mail in je inbox met je licentiesleutel en activatielink.</p>
  <div class="info"><strong>Niets binnen na 5 minuten?</strong> Check je spam-map en zoek op <em>"Boekhoudbaar"</em>.</div>

  <div class="heads-up">
    <strong>Wat gebeurt er zo:</strong>
    <ol>
      <li>Open de mail <em>"Je Boekhoudbaar is klaar — activeer nu 🚀"</em> en klik <strong>"Open mijn boekhouding"</strong>. Google toont dan <strong>"Een kopie maken"</strong> — daarmee zet je jouw eigen kopie in <strong>jouw Drive</strong>.</li>
      <li>De eerste keer dat je die kopie gebruikt (het <strong>Boekhoudbaar</strong>-menu opent of activeert) vraagt Google toegang tot jouw Drive en om <strong>namens jou mail te sturen</strong> (voor facturen). Klik <strong>Doorgaan</strong> — dit komt vóór je eerste factuur, niet erna.</li>
      <li>Je ziet mogelijk <em>"Deze app is niet geverifieerd door Google"</em> — dat klopt, Boekhoudbaar is een éénpersoonszaak. Klik op <strong>Geavanceerd → Ga naar Boekhoudbaar (onveilig)</strong>.</li>
      <li>Vul je e-mail in, ontvang een 6-cijferige code (15 minuten geldig), voer 'm in — klaar.</li>
    </ol>
    <p class="google-note" style="margin:10px 0 0">Je data blijft 100% op jouw eigen Drive. Wij hebben er geen toegang toe.</p>
  </div>

  <p style="text-align:center;font-size:12px;color:#94a3b8">Dit venster kun je sluiten.</p>
</div></body></html>`;

  return HtmlService.createHtmlOutput(html).setTitle('Betaling ontvangen');
}

// ─────────────────────────────────────────────
//  ADMIN PANEEL
// ─────────────────────────────────────────────
/**
 * Audit-finding ronde 2: noodsleutel-bypass voor admin-rate-limit lockout.
 * Sam zet ScriptProperty 'ADMIN_NOODSLEUTEL' op een sterke random waarde
 * (>= 24 chars). Bij admin-lockout door brute-force-aanval kan hij
 * inloggen via ?actie=admin&noodsleutel=<waarde>. Attacker kent waarde
 * niet → bypass faalt → rate-limit blijft van kracht.
 *
 * Verifieert constant-time. Bewust GEEN audit-log van de waarde zelf,
 * alleen "bypass gebruikt" met IP-info-snippet als beschikbaar.
 *
 * @param {Object} e — Apps Script doGet event
 * @returns {boolean} true = bypass toegestaan
 * @private
 */
function _adminNoodsleutelOk_(e) {
  try {
    const ingegeven = String((e && e.parameter && e.parameter.noodsleutel) || '');
    // Audit ronde 2 (red-team): min lengte verhoogd 24→32 chars.
    // 24 chars ≈ 140 bits entropie bij random; bij menselijke keuze
    // (woordenlijst, zwak patroon) feitelijk veel lager. 32 chars =
    // ~192 bits entropie zelfs bij gemiddelde keuze.
    if (!ingegeven || ingegeven.length < 32) return false;
    const verwacht = String(PropertiesService.getScriptProperties()
      .getProperty('ADMIN_NOODSLEUTEL') || '');
    if (!verwacht || verwacht.length < 32) return false;  // niet geconfigureerd
    const ok = (typeof veiligVergelijk_ === 'function')
      ? veiligVergelijk_(ingegeven, verwacht)
      : ingegeven === verwacht;
    if (ok) {
      try {
        SpreadsheetApp.openById(PropertiesService.getScriptProperties()
          .getProperty('LICENTIE_SHEET_ID') || '').getSheetByName('Audit Log')
          .appendRow([new Date(), 'ADMIN_NOODSLEUTEL_GEBRUIKT', '(geslaagd)']);
      } catch (_) {}
    }
    return ok;
  } catch (_) { return false; }
}

/**
 * Audit-finding ronde 2: bij admin-rate-limit hit ontvangt Sam ÉÉN mail
 * per uur (throttled via ScriptProperty). Voorkomt dat hij niet doorheeft
 * dat hij is uitgesloten door een aanval.
 *
 * Inhoud: melding van blokkade + uitleg over noodsleutel-bypass.
 *
 * @private
 */
function _meldAdminLockoutAanOwner_() {
  const NU = Date.now();
  const props = PropertiesService.getScriptProperties();
  const laatste = parseInt(props.getProperty('ADMIN_LOCKOUT_LAATSTE_ALERT_TS') || '0', 10);
  if (NU - laatste < 60 * 60 * 1000) return;  // throttle: 1×/uur
  props.setProperty('ADMIN_LOCKOUT_LAATSTE_ALERT_TS', String(NU));

  const ontvanger = props.getProperty('OWNER_STATUS_EMAIL') ||
    (function() {
      try { return Session.getEffectiveUser().getEmail() || ''; }
      catch (_) { return ''; }
    })();
  if (!ontvanger) return;

  const noodsleutelGezet = !!props.getProperty('ADMIN_NOODSLEUTEL');

  const html =
    '<div style="font-family:-apple-system,Arial,sans-serif;max-width:560px">' +
    '<div style="background:#FEE2E2;border:2px solid #DC2626;border-radius:8px;padding:16px 20px;margin-bottom:18px">' +
    '<div style="font-size:18px;font-weight:700;color:#991B1B">🚨 Admin-paneel geblokkeerd</div>' +
    '<div style="font-size:14px;color:#7F1D1D;margin-top:8px;line-height:1.5">' +
    'De licence-server heeft 20 mislukte admin-login-pogingen geregistreerd in het afgelopen uur. ' +
    'De normale admin-login is voor 60 minuten geblokkeerd — dit kan een brute-force-aanval zijn ' +
    'of jezelf bij herhaalde typo.</div></div>' +
    (noodsleutelGezet
      ? '<p style="font-size:14px">Inloggen kan tijdens lockout via:<br>' +
        '<code style="background:#F7F9FC;padding:4px 8px;border-radius:4px;font-size:12px">' +
        '?actie=admin&amp;noodsleutel=&lt;ADMIN_NOODSLEUTEL waarde&gt;</code></p>' +
        '<p style="font-size:12px;color:#6B7280">⚠️ Noodsleutel komt in browser history en server-logs. ' +
        'Rotate de waarde na gebruik via ScriptProperty wijziging.</p>'
      : '<p style="font-size:14px;color:#D97706">⚠️ Geen <code>ADMIN_NOODSLEUTEL</code> ScriptProperty gezet. ' +
        'Stel hem in (minimaal 24 random chars) zodat je bij toekomstige lockouts toegang houdt.</p>') +
    '</div>';

  try {
    // klant-mail-ok[eigenaar]: alert aan eigenaar bij geblokkeerd admin-paneel
    MailApp.sendEmail({
      to: ontvanger,
      subject: '🚨 Boekhoudbaar admin-paneel geblokkeerd (20 pogingen/uur)',
      htmlBody: html,
      name: 'Boekhoudbaar Security',
    });
  } catch (_) {}
}

// ─────────────────────────────────────────────
//  ADMIN — PRIJS-INSTEL ENDPOINTS
// ─────────────────────────────────────────────
/**
 * Validatie + jsonResp_-helper voor admin-write-acties. Vereist
 * ADMIN_WACHTWOORD + bekend wachtwoord-veld; rate-limit 30/u globaal.
 */
function _adminAuthOk_(e) {
  // F-RED-330: deel ÉÉN brute-force-teller met de dashboard-login
  // (adminLogin → CacheService 'admin_login_pogingen'). Voorheen had elk
  // POST-endpoint (admin-zet-prijs/admin-test-modus) een eigen 30/u-bucket →
  // een aanvaller verdeelde z'n pogingen over de buckets (~80/u totaal op
  // hetzelfde ADMIN_WACHTWOORD) en die twee POST-paden vuurden de owner-
  // lockout-alert NOOIT. Nu telt élke ADMIN_WACHTWOORD-validatie tegen
  // dezelfde teller (20/u), die bij een geslaagde login reset zodat legitiem
  // beheer niet zichzelf buitensluit. (Auto-seeden zoals ADMIN_REVOKE_TOKEN
  // kan hier NIET: dit is een door Sam getypt wachtwoord, geen machine-secret.)
  const cache = CacheService.getScriptCache();
  const teller = parseInt(cache.get('admin_login_pogingen') || '0', 10);
  if (teller >= 20) {
    try { _meldAdminLockoutAanOwner_(); } catch (_) {}
    return false;
  }
  const ww = String(PropertiesService.getScriptProperties().getProperty('ADMIN_WACHTWOORD') || '').trim();
  const input = String((e.parameter && e.parameter.ww) || '').trim();
  if (!ww || !input || !veiligVergelijk_(ww, input)) {
    cache.put('admin_login_pogingen', String(teller + 1), 3600);
    return false;
  }
  try { cache.remove('admin_login_pogingen'); } catch (_) {}  // geslaagd → reset (zelfde semantiek als adminLogin)
  return true;
}

/**
 * POST actie=admin-zet-prijs ww=... prijs=0.01
 * Zet PRODUCT_PRIJS (1 cent t/m 999.00). Bereik-validatie + audit-log.
 * Komma's worden naar punten geconverteerd voor consistente opslag.
 */
function adminZetPrijsEndpoint_(e) {
  const blocked = rateLimit_(e, { actie: 'admin-zet-prijs', globaal: 30, windowMin: 60 });
  if (blocked) return blocked;
  if (!_adminAuthOk_(e)) return jsonResp_({ ok: false, fout: 'Niet ingelogd.' });

  const raw = String((e.parameter && e.parameter.prijs) || '').trim().replace(',', '.');
  const n = parseFloat(raw);
  if (!isFinite(n) || n < 0.01 || n > 999) {
    return jsonResp_({ ok: false, fout: 'Prijs moet tussen €0,01 en €999,00 zijn.' });
  }
  const props = PropertiesService.getScriptProperties();
  const oud = props.getProperty('PRODUCT_PRIJS') || '(leeg)';
  props.setProperty('PRODUCT_PRIJS', n.toFixed(2));
  try { schrijfAuditLog_('PRODUCT_PRIJS aangepast', 'oud=' + oud + ' nieuw=' + n.toFixed(2)); } catch (_) {}
  return jsonResp_({ ok: true, prijs: n.toFixed(2) });
}

/**
 * POST actie=admin-test-modus ww=... aan=ja|nee
 * Aan: zet PRODUCT_PRIJS=0.01 + REF_KORTING=0 (zodat checkout altijd op
 * Mollie-minimum belandt). Uit: herstelt PRODUCT_PRIJS=49.00 + verwijdert
 * REF_KORTING (terug naar default 5).
 * Bedoeld voor end-to-end smoke-tests met echte Mollie/Drive/email.
 */
function adminTestModusEndpoint_(e) {
  const blocked = rateLimit_(e, { actie: 'admin-test-modus', globaal: 30, windowMin: 60 });
  if (blocked) return blocked;
  if (!_adminAuthOk_(e)) return jsonResp_({ ok: false, fout: 'Niet ingelogd.' });

  const aanRaw = String((e.parameter && e.parameter.aan) || '').toLowerCase().trim();
  const aan = (aanRaw === 'ja' || aanRaw === 'true' || aanRaw === '1');

  // F-RED-331: alle test-modus-mutaties via de gedeelde chokepoint (zet óók
  // TEST_MODUS_VERLOOPT zodat de 24u-auto-revert werkt).
  _zetTestModusPreset_(aan);
  if (aan) {
    try { schrijfAuditLog_('Test-modus AAN', 'prijs=0.01 ref-korting=0 verloopt=+24u'); } catch (_) {}
    return jsonResp_({ ok: true, modus: 'test', prijs: '0.01', refKorting: '0', verloopt: '24u' });
  }
  try { schrijfAuditLog_('Test-modus UIT', 'prijs=49.00 ref-korting=default(5)'); } catch (_) {}
  return jsonResp_({ ok: true, modus: 'live', prijs: '49.00', refKorting: '5 (default)' });
}

/**
 * F-RED-331: herstelt de live-prijs zodra een vergeten test-modus (PRODUCT_PRIJS
 * =0.01 + TEST_MODUS_VERLOOPT) z'n 24u-venster voorbij is. Idempotent. Wordt
 * aangeroepen op elke doGet (zelfHerstelProductConfig_) ÉN vóór elke betaling
 * (maakBetaling), zodat een vergeten stand nooit een echte €0,01-verkoop geeft.
 * @returns {boolean} true als er hersteld is.
 */
function _herstelVerlopenTestModus_(props) {
  try {
    const prijs = parseFloat(props.getProperty('PRODUCT_PRIJS') || '49');
    const verloopt = parseInt(props.getProperty('TEST_MODUS_VERLOOPT') || '0', 10);
    // F-RED-332 (3e ronde): start de 24u-klok zodra de prijs ≤€0,01 staat zónder
    // vervalmoment — bv. gezet via de generieke prijs-knop (adminZetPrijs) of welk
    // toekomstig pad dan ook. €0,01 is nooit een legitieme permanente prijs, dus
    // élk pad ernaartoe valt nu onder de auto-revert (niet enkel de test-toggle).
    if (prijs <= 0.01 && !verloopt) {
      props.setProperty('TEST_MODUS_VERLOOPT', String(Date.now() + 24 * 3600 * 1000));
      return false;
    }
    if (!verloopt || Date.now() <= verloopt) return false;   // niet actief of nog geldig
    props.setProperty('PRODUCT_PRIJS', '49.00');
    props.deleteProperty('REF_KORTING');
    props.deleteProperty('TEST_MODUS_VERLOOPT');
    try { schrijfAuditLog_('Test-modus automatisch verlopen', 'prijs hersteld naar 49.00 na 24u'); } catch (_) {}
    return true;
  } catch (_) { return false; }
}

/**
 * F-RED-331 (2e ronde): centrale test-modus-toggle. ÉLKE test-modus-knop MOET
 * hierlangs zodat PRODUCT_PRIJS + REF_KORTING + TEST_MODUS_VERLOOPT altijd
 * consistent gezet/gewist worden. De dashboard-toggle (adminZetTestModus) sloeg
 * TEST_MODUS_VERLOOPT over → de 24u-auto-revert was inert voor de primair-
 * gebruikte UI-route → onbeperkt €0,01-verkoop-lek. Eén chokepoint voorkomt dat
 * een toekomstige derde knop opnieuw afdrijft (vgl. _adminAuthOk_-unificatie).
 * @param {boolean} aan
 */
function _zetTestModusPreset_(aan) {
  const props = PropertiesService.getScriptProperties();
  if (aan) {
    props.setProperty('PRODUCT_PRIJS', '0.01');
    props.setProperty('REF_KORTING', '0');
    props.setProperty('TEST_MODUS_VERLOOPT', String(Date.now() + 24 * 3600 * 1000));
  } else {
    props.setProperty('PRODUCT_PRIJS', '49.00');
    props.deleteProperty('REF_KORTING');
    props.deleteProperty('TEST_MODUS_VERLOOPT');
  }
}

/**
 * Bouwt een mini HTML-pagina als bevestiging na een admin-write. Klant ziet
 * "✓ Opgeslagen — terug naar paneel"-knop die naar het admin-paneel linkt
 * met het wachtwoord meegegeven (zelfde sessie).
 */
function _adminPostBevestiging_(resp, e) {
  let parsed = { ok: false, fout: 'Geen antwoord' };
  try {
    if (resp && typeof resp.getContent === 'function') {
      parsed = JSON.parse(resp.getContent());
    }
  } catch (_) {}
  const ww = String((e && e.parameter && e.parameter.ww) || '');
  const url = ScriptApp.getService().getUrl() +
    '?actie=admin&ww=' + encodeURIComponent(ww);
  const ok = parsed.ok === true;
  const titel = ok ? '✓ Opgeslagen' : '⚠ Mislukt';
  const kleur = ok ? '#0D7355' : '#B91C1C';
  const detail = ok
    ? ('PRODUCT_PRIJS = €' + (parsed.prijs || '—') +
       (parsed.modus ? ' (modus: ' + parsed.modus + ')' : '') +
       (parsed.refKorting ? ' · korting: €' + parsed.refKorting : ''))
    : ('Reden: ' + (parsed.fout || 'onbekend'));
  return HtmlService.createHtmlOutput(
    '<div style="font-family:Arial;padding:30px;max-width:520px;margin:40px auto">' +
    '<h2 style="color:' + kleur + ';margin-top:0">' + escHtml_(titel) + '</h2>' +
    '<p>' + escHtml_(detail) + '</p>' +
    '<p><a href="' + escHtml_(url) + '" target="_top" style="display:inline-block;padding:10px 18px;background:#0D1B4E;color:#fff;text-decoration:none;border-radius:6px;font-weight:600">← Terug naar admin-paneel</a></p>' +
    '</div>'
  ).setTitle('Admin — ' + titel);
}

function adminPaneel_(e) {
  // F-RED-330: valideer via _adminAuthOk_ zodat dit legacy-paneel dezelfde
  // gedeelde brute-force-teller ('admin_login_pogingen') gebruikt als de
  // dashboard-login en de POST-endpoints — niet langer een losse teller.
  // _adminAuthOk_ doet zelf de .trim() op beide kanten (geplakte-spatie-bug).
  const input = String((e.parameter.ww || '')).trim();  // alleen voor de UI-foutmelding

  if (!_adminAuthOk_(e)) {
    // Apps Script HtmlService draait in een sandbox-iframe. Een gewoon
    // <form> zonder action/target submit naar de sandbox-URL i.p.v. naar
    // /exec → wit scherm. Fix: expliciete action naar de exec-URL +
    // target="_top" zodat de hele pagina navigeert, niet alleen het iframe.
    const execUrl = ScriptApp.getService().getUrl();
    const foutmelding = input
      ? '<p style="color:#B91C1C;font-size:13px;margin:0 0 12px">Onjuist wachtwoord — probeer opnieuw.</p>'
      : '';
    return HtmlService.createHtmlOutput(
      '<form method="get" target="_top" action="' + escHtml_(execUrl) + '" style="font-family:Arial;padding:30px">' +
      '<h3>Beheerpaneel</h3>' +
      foutmelding +
      '<input name="ww" type="password" placeholder="Wachtwoord" style="padding:8px;margin-right:8px" autofocus>' +
      '<input name="actie" type="hidden" value="admin">' +
      '<button type="submit" style="padding:8px 14px;border:none;background:#0D1B4E;color:#fff;border-radius:6px;cursor:pointer">Inloggen</button>' +
      '</form>'
    ).setTitle('Admin');
  }

  const props = PropertiesService.getScriptProperties();
  const templateReady = !!props.getProperty('TEMPLATE_SS_ID');
  const mollieReady   = !!props.getProperty('MOLLIE_API_KEY');
  const brevoReady    = !!props.getProperty('BREVO_API_KEY');

  let banners = '';
  // F-RED-331: rode banner zolang test-modus actief is (PRODUCT_PRIJS<=0.01).
  // Maakt een vergeten "koop voor €0,01"-stand onmogelijk over het hoofd te zien.
  const prijsNu = parseFloat(props.getProperty('PRODUCT_PRIJS') || '49.00');
  if (Number.isFinite(prijsNu) && prijsNu <= 0.01) {
    const verlooptTs = parseInt(props.getProperty('TEST_MODUS_VERLOOPT') || '0', 10);
    const restUur = verlooptTs ? Math.max(0, Math.round((verlooptTs - Date.now()) / 3600000)) : null;
    banners += '<div class="banner err"><strong>⚠ TEST-MODUS ACTIEF — prijs €0,01.</strong> ' +
               'Iedereen koopt nu een echte licentie voor 1 cent. ' +
               (restUur != null ? 'Verloopt automatisch over ~' + restUur + ' uur. ' : '') +
               'Zet uit via <code>admin-test-modus aan=nee</code> zodra je klaar bent met testen.</div>';
  }
  if (!templateReady) {
    banners += '<div class="banner err"><strong>⚠ TEMPLATE_SS_ID ontbreekt.</strong> ' +
               'De copy-link in de klant-e-mail is dan leeg. Vul Script Properties → ' +
               '<code>TEMPLATE_SS_ID</code> met het ID van je master-spreadsheet.</div>';
  }
  if (!mollieReady) {
    banners += '<div class="banner err"><strong>⚠ MOLLIE_API_KEY ontbreekt.</strong> ' +
               'Betaalpagina werkt niet. Vul Script Properties.</div>';
  }
  if (!brevoReady) {
    banners += '<div class="banner warn">Brevo niet geconfigureerd — transactionele e-mail ' +
               'valt terug op <code>MailApp.sendEmail</code> (lagere deliverability).</div>';
  }

  const sheet = getLicentieSheet_();
  ensureOnboardedKolom_(sheet);
  const data  = sheet.getDataRange().getValues();
  const totaal      = Math.max(0, data.length - 1);
  let actief        = 0;
  let onboarded     = 0;
  let wachtTemplate = 0;
  let rijen = '';

  for (let i = 1; i < data.length; i++) {
    const statusRaw = String(data[i][4] || '');
    const statusL   = statusRaw.toLowerCase();
    const installatie = String(data[i][6] || '');
    const onboardDt = data[i][10];
    const valideerDt = data[i][9];

    if (statusL.startsWith('actief')) actief++;
    if (onboardDt) onboarded++;
    if (statusRaw.indexOf('wacht op TEMPLATE') !== -1) wachtTemplate++;

    const cat = onboardDt
      ? 'onboarded'
      : (statusL.startsWith('actief') ? 'actief' : 'overig');

    const zoekTekst = (String(data[i][1] || '') + ' ' + String(data[i][2] || '')).toLowerCase();
    rijen += `<tr data-cat="${escHtml_(cat)}" data-tekst="${escHtml_(zoekTekst)}">
      <td>${escHtml_(data[i][0])}</td><td>${escHtml_(data[i][1])}</td><td>${escHtml_(data[i][2])}</td>
      <td>${escHtml_(statusRaw)}</td>
      <td>${installatie ? '<code>' + escHtml_(installatie.substring(0, 16)) + '…</code>' : '—'}</td>
      <td>${onboardDt ? new Date(onboardDt).toLocaleDateString('nl-NL') : '—'}</td>
      <td>${valideerDt ? new Date(valideerDt).toLocaleDateString('nl-NL') : '—'}</td>
    </tr>`;
  }

  return HtmlService.createHtmlOutput(`
    <style>
      body{font-family:Arial;padding:20px;font-size:13px}
      .banner{border-radius:6px;padding:10px 14px;margin-bottom:10px;font-size:13px}
      .banner.err{background:#FDECEC;color:#B91C1C;border:1px solid #F5B3B3}
      .banner.warn{background:#FFF8E1;color:#8B5A00;border:1px solid #E6D8A8}
      code{background:#F1F3F5;padding:1px 6px;border-radius:3px;font-size:12px}
      .metrics{display:flex;gap:14px;margin:12px 0 18px}
      .metric{background:#F7F9FC;border:1px solid #E5EAF2;border-radius:8px;padding:10px 14px;min-width:120px}
      .metric .v{font-size:20px;font-weight:700;color:#0D1B4E}
      .metric .l{font-size:11px;color:#5F6B7A;text-transform:uppercase;letter-spacing:.5px}
      .filters{display:flex;gap:8px;margin:0 0 10px;flex-wrap:wrap}
      .filters input{flex:1;min-width:220px;padding:8px;border:1px solid #E5EAF2;border-radius:6px;font-size:13px}
      .filters button{padding:8px 12px;border:1px solid #E5EAF2;background:#fff;border-radius:6px;cursor:pointer;font-size:12px}
      .filters button.actief{background:#0D1B4E;color:#fff;border-color:#0D1B4E}
      table{width:100%;border-collapse:collapse}
      th,td{padding:7px 10px;border:1px solid #ddd;text-align:left}
      th{background:#0D1B4E;color:#fff}
      tr:nth-child(even){background:#f5f5f5}
      tr.hidden{display:none}
    </style>
    ${banners}

    <h3>Prijs &amp; test-modus</h3>
    <div style="background:#F7F9FC;border:1px solid #E5EAF2;border-radius:8px;padding:14px;margin:10px 0 18px;font-size:13px">
      <p style="margin:0 0 10px">
        Huidige <code>PRODUCT_PRIJS</code> = <strong>€${escHtml_(props.getProperty('PRODUCT_PRIJS') || '49.00')}</strong>
        &nbsp;·&nbsp;
        <code>REF_KORTING</code> = <strong>€${escHtml_(props.getProperty('REF_KORTING') || '5 (default)')}</strong>
      </p>
      <form method="post" target="_top" action="${escHtml_(ScriptApp.getService().getUrl())}" style="display:flex;gap:8px;align-items:center;margin:8px 0">
        <input type="hidden" name="actie" value="admin-zet-prijs">
        <input type="hidden" name="ww" value="${escHtml_(String(e.parameter.ww || ''))}">
        <label for="prijs" style="font-weight:600">Zet prijs:</label>
        <input id="prijs" name="prijs" type="text" inputmode="decimal" placeholder="0.01"
               style="padding:6px 10px;border:1px solid #E5EAF2;border-radius:6px;width:100px;font-family:inherit">
        <button type="submit" style="padding:6px 14px;border:none;background:#0D1B4E;color:#fff;border-radius:6px;cursor:pointer">Opslaan</button>
        <span style="color:#5F6B7A;font-size:12px">€0,01 t/m €999,00</span>
      </form>
      <form method="post" target="_top" action="${escHtml_(ScriptApp.getService().getUrl())}" style="display:inline-flex;gap:8px;margin-top:6px">
        <input type="hidden" name="actie" value="admin-test-modus">
        <input type="hidden" name="ww" value="${escHtml_(String(e.parameter.ww || ''))}">
        <input type="hidden" name="aan" value="ja">
        <button type="submit" style="padding:6px 12px;border:1px solid #2EC4B6;background:#E6F7F4;color:#0D1B4E;border-radius:6px;cursor:pointer;font-weight:600">
          ⚡ Test-modus AAN (€0,01, geen korting)
        </button>
      </form>
      <form method="post" target="_top" action="${escHtml_(ScriptApp.getService().getUrl())}" style="display:inline-flex;gap:8px;margin-top:6px">
        <input type="hidden" name="actie" value="admin-test-modus">
        <input type="hidden" name="ww" value="${escHtml_(String(e.parameter.ww || ''))}">
        <input type="hidden" name="aan" value="nee">
        <button type="submit" style="padding:6px 12px;border:1px solid #E5EAF2;background:#fff;color:#0D1B4E;border-radius:6px;cursor:pointer;font-weight:600">
          ↺ Herstel naar live (€49,00)
        </button>
      </form>
    </div>

    <h3>Klanten-overzicht</h3>
    <div class="metrics">
      <div class="metric"><div class="v">${totaal}</div><div class="l">Totaal</div></div>
      <div class="metric"><div class="v">${actief}</div><div class="l">Actief</div></div>
      <div class="metric"><div class="v">${onboarded}</div><div class="l">Onboarded</div></div>
      <div class="metric"><div class="v" style="color:${wachtTemplate ? '#B91C1C' : '#0D1B4E'}">${wachtTemplate}</div><div class="l">Wacht op template</div></div>
    </div>
    <div class="filters">
      <input id="zoek" placeholder="Filter op naam of e-mail…" oninput="filter()">
      <button onclick="kiesCat('alle', this)" class="actief">Alle</button>
      <button onclick="kiesCat('onboarded', this)">Onboarded</button>
      <button onclick="kiesCat('actief', this)">Actief (nog niet onboarded)</button>
      <button onclick="kiesCat('overig', this)">Overig</button>
    </div>
    <table><tr>
      <th>Sleutel</th><th>Naam</th><th>Email</th><th>Status</th>
      <th>Installatie-ID</th><th>Onboarded op</th><th>Laatste validatie</th>
    </tr>${rijen}</table>
    <p style="margin-top:16px;font-size:11px;color:#999">
      Licenties beheren: open de licentie-spreadsheet rechtstreeks in Google Drive.</p>
    <script>
      var cat = 'alle';
      function kiesCat(c, btn) {
        cat = c;
        document.querySelectorAll('.filters button').forEach(function(b){ b.classList.remove('actief'); });
        btn.classList.add('actief');
        filter();
      }
      function filter() {
        var q = document.getElementById('zoek').value.toLowerCase();
        document.querySelectorAll('tr[data-cat]').forEach(function(tr){
          var catOk = cat === 'alle' || tr.getAttribute('data-cat') === cat;
          var qOk   = !q || tr.getAttribute('data-tekst').indexOf(q) !== -1;
          tr.classList.toggle('hidden', !(catOk && qOk));
        });
      }
    </script>
  `).setTitle('Admin — Licentiebeheer');
}

// ─────────────────────────────────────────────
//  E-MAIL NAAR KLANT
// ─────────────────────────────────────────────
/**
 * Checkt of de Master Engine (template) publiek deelbaar is, zodat de
 * /copy-link voor de klant werkt. ANYONE / ANYONE_WITH_LINK = OK;
 * DOMAIN(_WITH_LINK) / PRIVATE = klant krijgt 404.
 *
 * Fail-CLOSED: als we de sharing-state niet kunnen bepalen (Drive-fout),
 * retourneren we false — beter de eigenaar alarmeren dan een klant een
 * kapotte link sturen.
 *
 * @param {string} tplId  TEMPLATE_SS_ID
 * @returns {boolean} true als publiek deelbaar
 */
function _templateIsDeelbaar_(tplId) {
  if (!tplId) return false;
  try {
    const access = DriveApp.getFileById(tplId).getSharingAccess();
    return access === DriveApp.Access.ANYONE ||
           access === DriveApp.Access.ANYONE_WITH_LINK;
  } catch (e) {
    Logger.log('_templateIsDeelbaar_ kon sharing niet bepalen (fail-closed): ' + e.message);
    return false;
  }
}

function stuurLicentiemail_(naam, email, sleutel, toestemming) {
  const bevestigd = toestemming && toestemming.directeLevering === true && toestemming.verliesHerroepingsrecht === true;
  const bevestiging = bevestigd
    ? 'Je hebt uitdrukkelijk ingestemd met directe levering vóór het einde van de bedenktijd en erkend dat je herroepingsrecht vervalt zodra je de digitale inhoud gaat downloaden of activeren. Vastgelegd op ' + String(toestemming.vastgelegdOp || '') + ' (versie ' + String(toestemming.versie || '') + ').'
    : 'Je wettelijke rechten blijven gelden. Een eerdere toestemming voor directe levering wordt met deze mail niet alsnog aangenomen.';
  const props       = PropertiesService.getScriptProperties();
  const productnm   = props.getProperty('PRODUCT_NAAM')    || 'Boekhoudbaar';
  const templateId  = props.getProperty('TEMPLATE_SS_ID')  || '';
  const brevoKey    = props.getProperty('BREVO_API_KEY')   || '';
  const vanEmail    = props.getProperty('VAN_EMAIL')       || 'info@boekhoudbaar.nl';
  const vanNaam     = props.getProperty('VAN_NAAM')        || 'Sam van Boekhoudbaar';
  const kvk         = props.getProperty('KVK_NUMMER')      || '';
  const btw         = props.getProperty('BTW_NUMMER')      || '';
  const privacyUrl  = props.getProperty('PRIVACY_URL')     || 'https://www.boekhoudbaar.nl/privacy';

  // CYCLE 72: geen mail zonder werkende link. Zonder TEMPLATE_SS_ID kan de
  // copy-link niet worden opgebouwd. We sturen de klant dan BEWUST GEEN mail —
  // de oude "installatie-link volgt binnen 24 uur"-mail was een valse belofte
  // (klant betaalde, kreeg een mail, maar nooit een werkende link). In plaats
  // daarvan: alert de eigenaar én throw, zodat de aanroeper niet denkt dat het
  // gelukt is. Vanuit de webhook is dit pad onbereikbaar (de hard-guard in
  // verwerkMollieWebhook_ throwt al eerder → Mollie-retry); deze guard beschermt
  // de handmatige resend-paden (herstuurLicentieEndpoint_ / -Handmatig).
  if (!templateId) {
    Logger.log('::error:: TEMPLATE_SS_ID ontbreekt — geen activatiemail voor ' + email + ' (' + sleutel.substring(0, 8) + '…).');
    try { markeerTemplateOntbreekt_(sleutel); } catch (_) {}
    try {
      // klant-mail-ok[eigenaar]: alert aan eigenaar: TEMPLATE_SS_ID ontbreekt, klant krijgt bewust niets
      MailApp.sendEmail({
        to: vanEmail,
        subject: '🚨 URGENT: TEMPLATE_SS_ID ontbreekt — klant ' + email + ' kan niet activeren',
        htmlBody: '<p>Klant <strong>' + escHtml_(naam) + '</strong> (' + escHtml_(email) + ') heeft betaald, ' +
                  'maar de copy-link kan niet worden opgebouwd omdat <code>TEMPLATE_SS_ID</code> ' +
                  'ontbreekt in Script Properties.</p>' +
                  '<p>Er is <strong>bewust GEEN mail naar de klant gestuurd</strong> (geen valse belofte). Herstel:</p>' +
                  '<ol><li>Vul <code>TEMPLATE_SS_ID</code> in Script Properties</li>' +
                  '<li>De Mollie-webhook retryt automatisch — óf run ' +
                  '<code>herstuurLicentiemailHandmatig_("' + escHtml_(sleutel) + '")</code></li></ol>' +
                  '<p>Licentiesleutel: <code>' + escHtml_(sleutel) + '</code><br>' +
                  'Klant-email: <a href="mailto:' + escHtml_(email) + '">' + escHtml_(email) + '</a></p>',
      });
    } catch (_) {}
    throw new Error('TEMPLATE_SS_ID ontbreekt — activatiemail niet verstuurd voor ' + email);
  }

  // CYCLE 93: geen mail zonder DEELBARE link. TEMPLATE_SS_ID kan bestaan maar
  // op "Beperkt" staan (Google's default na het klonen of na een share-wijziging).
  // De klant krijgt dan "Het gewenste bestand bestaat niet" / 404 op de copy-link.
  // Dit was Sam's blocker tijdens de eerste echte test (proton-account → 404).
  // Zelfde precedent als de TEMPLATE_SS_ID-guard hierboven: alert de eigenaar,
  // stuur GEEN kapotte link naar de klant.
  if (!_templateIsDeelbaar_(templateId)) {
    Logger.log('::error:: Master Engine (' + templateId + ') niet publiek deelbaar — geen activatiemail voor ' + email + '.');
    try {
      // klant-mail-ok[eigenaar]: alert aan eigenaar: Master Engine niet deelbaar, klant krijgt bewust niets
      MailApp.sendEmail({
        to: vanEmail,
        subject: '🚨 URGENT: Master Engine niet deelbaar — klant ' + email + ' kan niet activeren',
        htmlBody: '<p>Klant <strong>' + escHtml_(naam) + '</strong> (' + escHtml_(email) + ') heeft betaald, ' +
                  'maar de Master Engine (<code>TEMPLATE_SS_ID</code>) staat op <strong>"Beperkt"</strong>. ' +
                  'Een kopieer-link zou de klant een 404 ("Het gewenste bestand bestaat niet") geven.</p>' +
                  '<p>Er is <strong>bewust GEEN mail naar de klant gestuurd</strong>. Herstel:</p>' +
                  '<ol><li>Open de Master Engine in Drive</li>' +
                  '<li>Delen → Algemene toegang → <strong>"Iedereen met de link"</strong> → rol <strong>Kijker</strong></li>' +
                  '<li>De Mollie-webhook retryt automatisch — óf run ' +
                  '<code>herstuurLicentiemailHandmatig_("' + escHtml_(sleutel) + '")</code></li></ol>' +
                  '<p>Licentiesleutel: <code>' + escHtml_(sleutel) + '</code></p>',
      });
    } catch (_) {}
    throw new Error('Master Engine niet deelbaar — activatiemail niet verstuurd voor ' + email);
  }

  // Klant krijgt een "Maak een kopie"-link naar het master-sjabloon.
  // Klant gaat NIET direct naar Google's /copy — eerst naar boekhoudbaar.nl/start
  // die 'm voorbereidt op de 3 Google-schermen (vooral het killer-scherm
  // "Niet geverifieerd"). De /start-pagina pakt de template-id uit de URL en
  // bouwt zelf de juiste copy-link. Resultaat: klant ziet eerst voorbereiding,
  // dan pas Google's schermen — bewuste mens, minder paniek.
  const kopieerLink = templateId
    ? 'https://www.boekhoudbaar.nl/start/?tpl=' + templateId + '&mail=' + encodeURIComponent(email)
    : '';

  // UX-principe: knop bovenaan, niet onderaan. Klanten lezen geen drie
  // info-blokken voordat ze klikken — ze zoeken de knop. Hou de mail kort
  // en verberg uitleg achter linkjes naar /bedankt/ (volledige walkthrough).
  const stappenHtml = kopieerLink ? `
    <div style="text-align:center;margin:8px 0 24px">
      <p style="font-size:13px;color:#5F6B7A;margin:0 0 10px;line-height:1.5">
        Eerst <strong>30 seconden voorbereiding</strong>. Daarna kom je in <strong>3 Google-schermen</strong> — bij het laatste ("niet geverifieerd") klik je op <strong>Geavanceerd → Ga naar Boekhoudbaar (onveilig)</strong>.
      </p>
      <a href="${kopieerLink}" style="background:#0D1B4E;color:#fff;padding:16px 36px;
         border-radius:10px;text-decoration:none;font-weight:700;font-size:16px;display:inline-block;letter-spacing:.1px;box-shadow:0 4px 12px rgba(13,27,78,.18)">
        Open mijn boekhouding →
      </a>
      <p style="font-size:13px;color:#5F6B7A;margin:12px 0 0">
        We laten je eerst zien <strong>wat je gaat zien</strong>, dan klik je door.
      </p>
    </div>

    <div style="background:#F7F9FC;border:1px solid #E5EAF2;border-left:3px solid #2EC4B6;border-radius:8px;padding:14px 18px;margin:0 0 18px;font-size:13.5px;line-height:1.6;color:#1A1A1A">
      <strong style="color:#0D1B4E">Wat er straks gebeurt:</strong> Google vraagt om toestemming voor jouw eigen Drive en om mail-verzending namens jou. Je ziet mogelijk "<em>Deze app is niet geverifieerd door Google</em>" — dat is normaal voor scripts die door één persoon zijn gemaakt. Klik <strong>Geavanceerd → Ga naar Boekhoudbaar (onveilig)</strong>.
      <br><br>
      <a href="https://www.boekhoudbaar.nl/bedankt/" style="color:#0D1B4E;font-weight:600">Volledige walkthrough met screenshots →</a>
    </div>

    <p style="font-size:13px;color:#5F6B7A;margin:0 0 4px">
      <strong style="color:#0D1B4E">Geen Gmail?</strong> Geen probleem — je kunt met élk e-mailadres een Google-account maken op <a href="https://accounts.google.com/signup" style="color:#0D1B4E">accounts.google.com/signup</a> (kies "Bestaand e-mailadres gebruiken").
    </p>
    <p style="font-size:12px;color:#94a3b8;margin:12px 0 0;word-break:break-all">
      Werkt de knop niet? Kopieer: ${kopieerLink}</p>
  ` : `
    <p style="font-size:14px;color:#64748b">Je ontvangt binnenkort een link om je boekhouding te openen.
    Vragen? Mail naar <a href="mailto:${vanEmail}" style="color:#0D1B4E">${vanEmail}</a>.</p>
  `;

  const htmlBody = `<!DOCTYPE html><html lang="nl"><head><meta charset="UTF-8">
<title>${productnm} — Bestelling bevestigd</title>
<meta name="x-apple-disable-message-reformatting">
</head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;max-width:580px;margin:0 auto;padding:20px;color:#1a1a2e;background:#f8fafc">
  <!-- Preheader: zichtbaar in inbox-preview, vergroot open-rate -->
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all">
    Je licentie is klaar. In 3 stappen heb je je eigen boekhouding draaiend — werkt met élk emailadres.
  </div>
  <div style="background:#0D1B4E;padding:28px 24px;border-radius:10px 10px 0 0;text-align:center">
    <h1 style="color:#fff;margin:0;font-size:22px;font-weight:800;letter-spacing:-0.01em">${productnm}</h1>
    <p style="color:#B8C2D1;margin:6px 0 0;font-size:14px">Bestelling bevestigd — je boekhouding staat klaar</p>
  </div>
  <div style="background:#fff;padding:28px 24px;border:1px solid #e2e8f0;border-top:none;border-radius:0 0 10px 10px">
    <p style="font-size:16px">Hoi ${escHtml_(naam)},</p>
    <p>Bedankt voor je aankoop. Hieronder de stappen om aan de slag te gaan.</p>
    ${stappenHtml}
    <p style="font-size:13px;color:#475569">${escHtml_(bevestiging)}</p>
    <p><a href="https://www.boekhoudbaar.nl/voorwaarden/">Voorwaarden</a> · <a href="https://www.boekhoudbaar.nl/herroepingsrecht/">Herroeping en terugbetaling</a></p>
    <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0">
    <p style="font-size:13px;color:#94a3b8;line-height:1.6">
      Vragen of feedback? <a href="mailto:${vanEmail}" style="color:#0D1B4E">${vanEmail}</a><br>
      Lukt iets niet? <a href="mailto:support@boekhoudbaar.nl" style="color:#0D1B4E">support@boekhoudbaar.nl</a>
    </p>
    <p style="font-size:12px;color:#cbd5e1;line-height:1.5">
      ${productnm} — een product van Hoven Strategy &amp; Solutions${kvk ? ' · KvK ' + kvk : ''}${btw ? ' · BTW ' + btw : ''}<br>
      <a href="${privacyUrl}" style="color:#94a3b8">Privacybeleid</a> ·
      <a href="mailto:support@boekhoudbaar.nl?subject=Unsubscribe" style="color:#94a3b8">Uitschrijven</a>
    </p>
  </div>
</body></html>`;

  // Plain-text alternatief — verhoogt deliverability (spam-filters scoren
  // HTML-only mails hoger als risico).
  const textBody =
    'Hoi ' + naam + ',\n\n' +
    'Bedankt voor je aankoop. Hieronder de stappen om aan de slag te gaan.\n\n' +
    bevestiging + '\nVoorwaarden: https://www.boekhoudbaar.nl/voorwaarden/\nHerroeping: https://www.boekhoudbaar.nl/herroepingsrecht/\n\n' +
    (kopieerLink ? 'OPEN JE BOEKHOUDING\n' + kopieerLink + '\n\n' +
      'Google vraagt straks toestemming voor jouw eigen Drive en om mail namens jou\n' +
      'te sturen. Je ziet mogelijk "Deze app is niet geverifieerd" — klik dan op\n' +
      'Geavanceerd → Ga naar Boekhoudbaar (onveilig). Volledige walkthrough:\n' +
      'https://www.boekhoudbaar.nl/bedankt/\n\n' +
      'Geen Gmail? Geen probleem — maak gratis een Google-account met je huidige\n' +
      'e-mail op accounts.google.com/signup (kies "Bestaand e-mailadres gebruiken").\n\n' : '') +
    'Vragen? Stuur een e-mail naar ' + vanEmail + '.\n\n' +
    productnm + (kvk ? ' · KVK ' + kvk : '') + (btw ? ' · BTW ' + btw : '') +
    '\nPrivacybeleid: ' + privacyUrl + '\n';

  let brevoOk = false;
  const supportEmail = props.getProperty('SUPPORT_EMAIL') || 'support@boekhoudbaar.nl';
  if (brevoKey) {
    try {
      // klant-mail-ok[klant-transactioneel]: activatiemail na betaling via Brevo; klant heeft betaald en moet de sleutel krijgen
      const resp = UrlFetchApp.fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'post',
        contentType: 'application/json',
        headers: { 'api-key': brevoKey },
        payload: JSON.stringify({
          sender:      { name: vanNaam, email: vanEmail },
          replyTo:     { email: supportEmail, name: vanNaam },
          to:          [{ email: email, name: naam }],
          subject:     'Je ' + productnm + ' is klaar — activeer nu 🚀',
          htmlContent: htmlBody,
          textContent: textBody,
          tags:        ['licentie', 'dag0'],
          params:      { naam: naam },
          headers:     {
            'List-Unsubscribe': '<mailto:' + supportEmail + '?subject=Unsubscribe>',
          },
        }),
        muteHttpExceptions: true,
      });
      const code = resp.getResponseCode();
      if (code >= 200 && code < 300) brevoOk = true;
      else Logger.log('::error:: Brevo licentiemail faalde HTTP ' + code + ': ' + resp.getContentText().slice(0, 400) + ' — val terug op MailApp voor ' + email);
    } catch (err) {
      Logger.log('::error:: Brevo licentiemail exception: ' + err.message + ' — val terug op MailApp voor ' + email);
    }
  }
  if (!brevoOk) {
    // Fallback — minder mooie HTML maar reliable Google delivery.
    // Cruciaal: klant heeft betaald, MOET sleutel ontvangen.
    // klant-mail-ok[klant-transactioneel]: activatiemail na betaling via MailApp-fallback
    MailApp.sendEmail({
      to: email,
      subject: 'Je ' + productnm + ' is klaar — activeer nu 🚀',
      body: textBody,
      htmlBody: htmlBody,
      replyTo: supportEmail,
      name: vanNaam,
    });
  }

  if (brevoKey) maakBrevoContact_(naam, email, sleutel, brevoKey);
}

/**
 * Markeert een licentie-rij wanneer de eerste mail niet verstuurd kon worden
 * wegens ontbrekende TEMPLATE_SS_ID. Admin-paneel toont de aangepaste status.
 */
function markeerTemplateOntbreekt_(sleutel) {
  const sheet = getLicentieSheet_();
  const data  = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][0]) === sleutel) {
      sheet.getRange(i + 1, 5).setValue('Actief — wacht op TEMPLATE_SS_ID');
      return;
    }
  }
}

/**
 * Handmatig opnieuw de activatiemail versturen. Gebruiken wanneer de eerste
 * mail faalde (bv. TEMPLATE_SS_ID stond toen nog niet ingesteld).
 * Run in de editor: herstuurLicentiemailHandmatig_("BKHE-XXXX-XXXX-XXXX")
 */
/**
 * CYCLE-13 — Klant-zelf-service: licentie-mail opnieuw versturen op basis
 * van email. Klant heeft sleutel verloren / email gemist → kan zelf
 * herstellen zonder support-ticket.
 *
 * Privacy-by-default: respons reveals NOOIT of email een actieve licentie
 * heeft (anders = enumeration-leak). Altijd dezelfde "als bekend, mail
 * onderweg"-melding. Audit-log capture'd of mail is verzonden.
 *
 * Rate-limit (via doGet rateLimit_):
 *   - 3 herstuur-pogingen per email per uur
 *   - 200 globaal per uur (catastrofale-spam-cap)
 */
function herstuurLicentieEndpoint_(e) {
  const email = String((e && e.parameter && e.parameter.email) || '')
    .trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return jsonResp_({ ok: false, fout: 'Vul een geldig e-mailadres in.' });
  }

  // Constante respons — onafhankelijk van of email bestaat.
  // Voorkomt account-enumeration-leak via timing of inhoud.
  const genericeRespons = {
    ok: true,
    bericht: 'Als dit e-mailadres een actieve licentie heeft, ontvang je binnen enkele minuten opnieuw je installatie-mail. Check ook je spam-map.',
  };

  try {
    const sheet = getLicentieSheet_();
    const data = sheet.getDataRange().getValues();
    let gevonden = null;
    for (let i = 1; i < data.length; i++) {
      if (String(data[i][2] || '').toLowerCase() === email &&
          String(data[i][4] || '').toLowerCase().startsWith('actief')) {
        gevonden = {
          sleutel: String(data[i][0] || ''),
          naam:    String(data[i][1] || 'Klant'),
        };
        break;
      }
    }
    if (gevonden && gevonden.sleutel) {
      try { stuurLicentiemail_(gevonden.naam, email, gevonden.sleutel); }
      catch (mailErr) { Logger.log('herstuur-mail fout: ' + mailErr.message); }
      try {
        // Audit-log alleen owner-zichtbaar, met email-hash voor privacy
        const hash = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, email)
          .map(function(b){ return (b<0?b+256:b).toString(16).padStart(2,'0'); })
          .join('').slice(0, 12);
        Logger.log('Licentie-mail opnieuw verstuurd (hash ' + hash + ')');
      } catch (_) {}
    } else {
      // Geen actieve match — log voor support-trace zonder email te onthullen
      Logger.log('herstuur-licentie: geen actieve match voor email-hash ' +
        (Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, email)
          .map(function(b){ return (b<0?b+256:b).toString(16).padStart(2,'0'); })
          .join('').slice(0, 8)));
    }
  } catch (lookupErr) {
    // Sheet-fout mag NOOIT gevolg geven aan klant — fail-silent met respons
    Logger.log('herstuur-licentie sheet-fout: ' + lookupErr.message);
  }

  return jsonResp_(genericeRespons);
}

function herstuurLicentiemailHandmatig_(sleutel) {
  sleutel = String(sleutel || '').trim().toUpperCase();
  if (!sleutel) throw new Error('Geef een licentiesleutel op.');
  const sheet = getLicentieSheet_();
  const data  = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][0]).toUpperCase() !== sleutel) continue;
    const naam  = String(data[i][1] || 'Klant');
    const email = String(data[i][2] || '');
    if (!email) throw new Error('Rij heeft geen e-mailadres.');
    stuurLicentiemail_(naam, email, sleutel);
    // Status normaliseren als 'm op de fallback stond
    if (String(data[i][4]).indexOf('wacht op TEMPLATE') !== -1) {
      sheet.getRange(i + 1, 5).setValue('Actief');
    }
    Logger.log('Mail opnieuw verstuurd naar ' + email);
    return;
  }
  throw new Error('Sleutel niet gevonden: ' + sleutel);
}

function maakBrevoContact_(naam, email, sleutel, brevoKey) {
  const payload = {
    email:      email,
    attributes: {
      FIRSTNAME:        naam.split(' ')[0],
      LASTNAME:         naam.split(' ').slice(1).join(' ') || '',
      LICENTIESLEUTEL:  sleutel,
      ACTIVATIE_DATUM:  new Date().toISOString().split('T')[0],
    },
    listIds:         [2],
    updateEnabled:   true,
  };
  UrlFetchApp.fetch('https://api.brevo.com/v3/contacts', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'api-key': brevoKey },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
}

// ─────────────────────────────────────────────
//  HELPERS
// ─────────────────────────────────────────────
/**
 * Schrijft een regel naar de "Audit Log"-tab van de licentie-spreadsheet.
 * ONTBRAK in de licence-server (de functie leefde alleen in het klant-project),
 * waardoor ~19 aanroepen stil faalden in hun try/catch en de audit-belofte leeg
 * bleef. Fail-silent by design — een log-fout mag nooit een actie blokkeren.
 */
function schrijfAuditLog_(actie, details) {
  try {
    const id = PropertiesService.getScriptProperties().getProperty('LICENTIE_SHEET_ID');
    if (!id) return;
    const ss = SpreadsheetApp.openById(id);
    let s = ss.getSheetByName('Audit Log');
    if (!s) { s = ss.insertSheet('Audit Log'); s.appendRow(['Tijd', 'Actie', 'Details']); }
    s.appendRow([new Date(), String(actie || '').slice(0, 200), String(details || '').slice(0, 500)]);
  } catch (e) {
    Logger.log('schrijfAuditLog_ fout: ' + e.message);
  }
}

function genereerSleutel_() {
  // Gebruik Utilities.getUuid() voor crypto-secure randomness
  // (Math.random is V8-xorshift, theoretisch voorspelbaar bij genoeg samples).
  // UUID v4 → strip dashes → map naar [A-Z2-9] alfabet → 12 chars.
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const uuidHex = Utilities.getUuid().replace(/-/g, '');
  let s = '';
  for (let i = 0; i < 12; i++) {
    // Pak 2 hex-chars per output-char → 256 mogelijkheden mod 32 = 8x bias-rond
    // (verwaarloosbare bias voor licentie-uniqueness)
    const byte = parseInt(uuidHex.substring(i * 2, i * 2 + 2), 16);
    s += chars[byte % chars.length];
  }
  return 'BKHE-' + s.substring(0, 4) + '-' + s.substring(4, 8) + '-' + s.substring(8, 12);
}

function getLicentieSheet_() {
  const id = PropertiesService.getScriptProperties().getProperty('LICENTIE_SHEET_ID');
  if (!id) throw new Error('LICENTIE_SHEET_ID niet ingesteld in Script Properties.');
  const ss    = SpreadsheetApp.openById(id);
  // Sinds _bouwLicentieDatabase_ Dashboard op positie 0 inserteert, mag
  // sheets()[0] NIET meer de data-sheet zijn. Altijd benoemd opvragen;
  // val terug op de eerste tab voor pre-upgrade sheets.
  let sheet = null;
  try { sheet = ss.getSheetByName && ss.getSheetByName('Licenties'); } catch (_) {}
  if (!sheet) sheet = ss.getSheets()[0];
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(['Sleutel','Naam','Email','Versie','Status','Vervaldatum',
                     'Installatie-ID','Aangemaakt op','Mollie betaling ID','Laatste validatie',
                     'Onboarded op']);
    sheet.getRange(1, 1, 1, 11).setFontWeight('bold')
      .setBackground('#0D1B4E').setFontColor('#FFFFFF');
  }
  return sheet;
}

/**
 * HTML-escape helper. Gebruik ALTIJD bij het interpoleren van
 * sheet-data of Mollie-metadata in HTML-templates (admin-paneel,
 * owner-alerts). Anders bestaat XSS-risico.
 */
function escHtml_(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Defense-in-depth input-filter voor klantnaam die uit Mollie-metadata
 * komt. Strip HTML-actieve tekens. Output-escaping via escHtml_ blijft
 * de primaire veiligheid; deze guard zorgt dat vervuilde data niet
 * eens in de CRM komt.
 */
// A leading apostrophe stores untrusted text without evaluating a Sheets formula.
function _sheetTekst_(value) {
  const text = String(value || '');
  return /^\s*[=+@-]/.test(text) ? "'" + text : text;
}

function saneerNaam_(s) {
  return String(s || '')
    .replace(/[<>"'&]/g, '')
    .trim()
    .substring(0, 120);
}

function jsonResp_(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

// ─────────────────────────────────────────────
//  EENMALIGE SETUP (run handmatig in de editor)
// ─────────────────────────────────────────────
/**
 * Maakt of upgrade de licentie-database:
 *  - Drive-map "Boekhoudbaar — Operations" (alle assets bij elkaar)
 *  - Spreadsheet met tabs: Dashboard, Licenties, Audit Log, Telemetry, Revoke
 *  - Headers, frozen rij, gekleurd, conditional formatting op status, data-
 *    validatie op statuskolom. Geen leeg vel meer.
 *  - Verplaatst (indien mogelijk) Master Engine + licentieserver-script naar
 *    dezelfde Operations-map zodat alles fysiek bij elkaar staat.
 *
 * Idempotent: bestaande sheet wordt geüpgraded; ontbrekende tabs/format wordt
 * toegevoegd; bestaande data blijft staan.
 */
function setupLicentieSheet_() {
  const props = PropertiesService.getScriptProperties();
  const opsMap = _zorgVoorOperationsMap_();

  // Bestaande sheet? Anders nieuwe in operations-map
  let ss;
  const huidigId = String(props.getProperty('LICENTIE_SHEET_ID') || '').trim();
  if (huidigId) {
    try { ss = SpreadsheetApp.openById(huidigId); }
    catch (_) { ss = null; }
  }
  if (!ss) {
    ss = SpreadsheetApp.create('Boekhoudbaar — Licentiebeheer (database)');
    try { DriveApp.getFileById(ss.getId()).moveTo(opsMap); } catch (_) {}
    props.setProperty('LICENTIE_SHEET_ID', ss.getId());
  } else {
    // Bestaande sheet ook naar operations-map (idempotent — als hij er al in staat, no-op)
    try { DriveApp.getFileById(ss.getId()).moveTo(opsMap); } catch (_) {}
  }

  _bouwLicentieDatabase_(ss);
  _verzamelAssetsInOperationsMap_(opsMap);

  if (!props.getProperty('PRODUCT_NAAM'))  props.setProperty('PRODUCT_NAAM',  'Boekhoudbaar');
  if (!props.getProperty('PRODUCT_PRIJS')) props.setProperty('PRODUCT_PRIJS', '49.00');

  Logger.log('Licentie-database: ' + ss.getUrl());
  Logger.log('Operations-map:    ' + opsMap.getUrl());
}

/** Vindt of maakt de Boekhoudbaar — Operations Drive-map. */
function _zorgVoorOperationsMap_() {
  const NAAM = 'Boekhoudbaar — Operations';
  const it = DriveApp.getFoldersByName(NAAM);
  if (it.hasNext()) return it.next();
  return DriveApp.createFolder(NAAM);
}

/**
 * Bouwt de hele database op een spreadsheet. Vijf tabs met headers, kleuren,
 * frozen rijen, kolombreedtes, status-validatie en conditional formatting.
 * Idempotent: ontbrekende tabs worden aangemaakt; bestaande tabs krijgen
 * alleen ontbrekende headers/format.
 */
function _bouwLicentieDatabase_(ss) {
  const BLAUW = '#0D1B4E', WIT = '#FFFFFF';

  // ── 1. Dashboard-tab (KPI's via formule, geen code nodig)
  let dash = ss.getSheetByName('Dashboard');
  if (!dash) {
    dash = ss.insertSheet('Dashboard', 0);
    dash.setHiddenGridlines(true);
    dash.getRange('A1').setValue('📊 Boekhoudbaar — overzicht')
      .setFontSize(18).setFontWeight('bold').setFontColor(BLAUW);
    dash.getRange('A2').setValue('Live cijfers, automatisch berekend uit het tabblad Licenties.')
      .setFontColor('#5F6B7A').setFontStyle('italic');

    const kpis = [
      ['Totaal licenties',     '=COUNTA(Licenties!A2:A)'],
      ['Actief',               '=COUNTIF(Licenties!E2:E,"Actief*")'],
      ['Onboarded',            '=COUNTA(Licenties!K2:K)'],
      ['Ingetrokken/refund',   '=COUNTIF(Licenties!E2:E,"Ingetrokken*")+COUNTIF(Licenties!E2:E,"Verwijderd*")'],
      ['Bouncing e-mails',     '=COUNTIF(Licenties!M2:M,"hard")'],
      ['Validaties laatste 24u','=COUNTIFS(Licenties!J2:J,">"&(NOW()-1))'],
    ];
    dash.getRange(4, 1, kpis.length, 2).setValues(kpis);
    dash.getRange(4, 1, kpis.length, 1).setFontWeight('bold').setFontColor('#5F6B7A').setFontSize(11);
    dash.getRange(4, 2, kpis.length, 1).setFontSize(20).setFontWeight('bold').setFontColor(BLAUW).setHorizontalAlignment('left');
    dash.setColumnWidth(1, 220);
    dash.setColumnWidth(2, 180);

    dash.getRange(11, 1).setValue('🛟 Hulp')
      .setFontWeight('bold').setFontColor(BLAUW).setFontSize(13);
    dash.getRange(12, 1).setValue('Beheer alles vanuit het centrale dashboard. De spreadsheet hier is de database — kijk gerust, maar bewerk vanuit het dashboard zodat alle audit-trails kloppen.')
      .setFontColor('#5F6B7A').setWrap(true);
    dash.getRange(12, 1, 1, 4).merge();
  }

  // ── 2. Licenties (de echte database)
  const LIC_HEADERS = ['Sleutel','Naam','Email','Versie','Status','Vervaldatum',
    'Installatie-ID','Aangemaakt op','Mollie betaling ID','Laatste validatie',
    'Onboarded op','Verwijzer','Bouncestatus','Bouncereden'];
  let lic = ss.getSheetByName('Licenties');
  if (!lic) {
    // Eventuele "Sheet1" hernoemen of nieuwe insert. We hernoemen Sheet1 als
    // hij leeg is — anders maken we Licenties als nieuwe tab.
    const eerste = ss.getSheets()[0];
    if (eerste.getName() === 'Sheet1' && eerste.getLastRow() <= 1 && eerste.getName() !== 'Dashboard') {
      eerste.setName('Licenties'); lic = eerste;
    } else {
      lic = ss.insertSheet('Licenties');
    }
  }
  _zorgHeadersEnFormat_(lic, LIC_HEADERS, BLAUW, WIT);
  lic.setFrozenRows(1);
  // Kolombreedtes (Sleutel/Email breder dan default)
  try {
    lic.setColumnWidth(1, 160); // Sleutel
    lic.setColumnWidth(2, 140); // Naam
    lic.setColumnWidth(3, 220); // Email
    lic.setColumnWidth(5, 140); // Status
    lic.setColumnWidth(9, 130); // Mollie ID
  } catch (_) {}

  // Status-kolom (E): data-validatie
  try {
    const statusRange = lic.getRange(2, 5, Math.max(1, lic.getMaxRows() - 1));
    const rule = SpreadsheetApp.newDataValidation()
      .requireValueInList(['Actief','Actief — handmatig','Actief — trial',
        'Actief — wacht op TEMPLATE_SS_ID',
        'Ingetrokken','Ingetrokken — rotatie','Ingetrokken — refund','Ingetrokken — chargeback',
        'Verwijderd op verzoek (Art. 17)','Bounce'], false)
      .setAllowInvalid(true).build();
    statusRange.setDataValidation(rule);
  } catch (_) {}

  // Conditional formatting op Status-kolom
  try {
    const rules = lic.getConditionalFormatRules();
    const range = [lic.getRange(2, 5, Math.max(1, lic.getMaxRows() - 1))];
    const f = SpreadsheetApp.newConditionalFormatRule;
    // Wis bestaande regels op de status-kolom — anders stapelen we bij upgrade
    const overige = rules.filter(function(r){
      const ranges = r.getRanges();
      for (let i=0;i<ranges.length;i++) if (ranges[i].getColumn() === 5) return false;
      return true;
    });
    overige.push(f().whenTextStartsWith('Actief').setBackground('#E6F7F4').setFontColor('#0D7355').setRanges(range).build());
    overige.push(f().whenTextStartsWith('Ingetrokken').setBackground('#FDECEC').setFontColor('#B91C1C').setRanges(range).build());
    overige.push(f().whenTextStartsWith('Verwijderd').setBackground('#F1F3F5').setFontColor('#5F6B7A').setRanges(range).build());
    overige.push(f().whenTextEqualTo('Bounce').setBackground('#FFF8E1').setFontColor('#8B5A00').setRanges(range).build());
    lic.setConditionalFormatRules(overige);
  } catch (_) {}

  // ── 3. Audit Log (wordt al gevuld door schrijfAuditLog_)
  let aud = ss.getSheetByName('Audit Log');
  if (!aud) aud = ss.insertSheet('Audit Log');
  _zorgHeadersEnFormat_(aud, ['Datum','Actie','Details'], BLAUW, WIT);
  aud.setFrozenRows(1);
  try { aud.setColumnWidth(1, 160); aud.setColumnWidth(2, 200); aud.setColumnWidth(3, 500); } catch (_) {}

  // ── 4. Telemetry (gevuld door telemetryEndpoint_)
  let tel = ss.getSheetByName('Telemetry');
  if (!tel) tel = ss.insertSheet('Telemetry');
  _zorgHeadersEnFormat_(tel, ['Datum','Klant-hash','Code','Bericht','Versie'], BLAUW, WIT);
  tel.setFrozenRows(1);

  // ── 5. Revoke-audit (gevuld door revokeEndpoint_)
  let rev = ss.getSheetByName('Revoke-audit');
  if (!rev) rev = ss.insertSheet('Revoke-audit');
  _zorgHeadersEnFormat_(rev, ['Datum','Sleutel (eerste 8)','Status','Sheet-rij'], BLAUW, WIT);
  rev.setFrozenRows(1);

  // Volgorde: Dashboard eerst
  try { ss.setActiveSheet(ss.getSheetByName('Dashboard')); } catch (_) {}
}

/**
 * Repareer een licentiebeheer-spreadsheet die in een kapotte staat is
 * geraakt door eerdere bugs:
 *   • #REF!-formules in Dashboard (formules zijn geschreven toen Licenties
 *     nog niet bestond → Sheets bevroor de verwijzing als #REF!).
 *   • Klant-rijen die per ongeluk in Dashboard zijn geappend doordat
 *     getLicentieSheet_() vroeger sheets()[0] = Dashboard retourneerde.
 *
 * Idempotent — kan zonder schade meermaals draaien.
 *
 * @returns {{verplaatst:number, formulesHersteld:boolean, templateOk:boolean,
 *            templateNaam:string, fouten:string[]}}
 */
function _repareerLicentieDatabase_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('LICENTIE_SHEET_ID');
  if (!id) throw new Error('LICENTIE_SHEET_ID ontbreekt.');
  const ss = SpreadsheetApp.openById(id);

  const fouten = [];
  let verplaatst = 0;
  let formulesHersteld = false;

  // 1. Zorg dat beide tabs bestaan in juiste structuur (idempotent).
  _bouwLicentieDatabase_(ss);
  const dash = ss.getSheetByName('Dashboard');
  const lic  = ss.getSheetByName('Licenties');
  if (!dash || !lic) throw new Error('Dashboard of Licenties-tab niet aanwezig na rebuild.');

  // 2. Klant-rijen die in Dashboard staan (sleutel begint met 'BKHE-')
  //    terugzetten naar Licenties.
  try {
    const dashData = dash.getDataRange().getValues();
    const teVerplaatsen = [];
    const teWissenRijen = [];
    for (let i = 0; i < dashData.length; i++) {
      const sleutel = String(dashData[i][0] || '');
      if (/^BKHE-/.test(sleutel)) {
        // Behoud alle kolommen 1..14 (Sleutel..Bouncereden)
        const rij = [];
        for (let k = 0; k < 14; k++) rij.push(dashData[i][k] != null ? dashData[i][k] : '');
        teVerplaatsen.push(rij);
        teWissenRijen.push(i + 1);
      }
    }
    if (teVerplaatsen.length > 0) {
      const start = lic.getLastRow() + 1;
      lic.getRange(start, 1, teVerplaatsen.length, 14).setValues(teVerplaatsen);
      // Verwijder van onder naar boven zodat indices kloppen blijven
      for (let j = teWissenRijen.length - 1; j >= 0; j--) {
        dash.deleteRow(teWissenRijen[j]);
      }
      verplaatst = teVerplaatsen.length;
    }
  } catch (e) { fouten.push('Verplaatsing klant-rijen mislukte: ' + e.message); }

  // 3. KPI-formules opnieuw zetten — geforceerd, niet alleen bij eerste keer.
  //    Lost #REF! op die ontstond toen de formule werd geschreven vóór Licenties
  //    bestond.
  try {
    const kpis = [
      ['Totaal licenties',     '=COUNTA(Licenties!A2:A)'],
      ['Actief',               '=COUNTIF(Licenties!E2:E,"Actief*")'],
      ['Onboarded',            '=COUNTA(Licenties!K2:K)'],
      ['Ingetrokken/refund',   '=COUNTIF(Licenties!E2:E,"Ingetrokken*")+COUNTIF(Licenties!E2:E,"Verwijderd*")'],
      ['Bouncing e-mails',     '=COUNTIF(Licenties!M2:M,"hard")'],
      ['Validaties laatste 24u','=COUNTIFS(Licenties!J2:J,">"&(NOW()-1))'],
    ];
    dash.getRange(4, 1, kpis.length, 2).setValues(kpis);
    SpreadsheetApp.flush();
    formulesHersteld = true;
  } catch (e) { fouten.push('KPI-formules herstellen mislukte: ' + e.message); }

  // 4. TEMPLATE_SS_ID — verifieer dat we de file echt kunnen openen.
  //    Vangt l/I-typo's en stale ID's vóór ze klanten breken.
  let templateOk = false; let templateNaam = '';
  try {
    const tplId = props.getProperty('TEMPLATE_SS_ID');
    if (tplId) {
      templateNaam = DriveApp.getFileById(tplId).getName();
      templateOk = true;
    }
  } catch (e) {
    fouten.push('TEMPLATE_SS_ID verwijst naar onvindbaar bestand (' + e.message + ').');
  }

  return {
    verplaatst: verplaatst,
    formulesHersteld: formulesHersteld,
    templateOk: templateOk,
    templateNaam: templateNaam,
    fouten: fouten,
  };
}

/** Idempotent: zet headers + format op rij 1 zonder bestaande data te raken. */
function _zorgHeadersEnFormat_(sheet, headers, achterkleur, voorkleur) {
  if (sheet.getLastColumn() < headers.length) {
    // Te weinig kolommen: append wat ontbreekt
    sheet.insertColumnsAfter(Math.max(1, sheet.getLastColumn()), headers.length - sheet.getLastColumn());
  }
  sheet.getRange(1, 1, 1, headers.length).setValues([headers])
    .setFontWeight('bold').setBackground(achterkleur).setFontColor(voorkleur);
}

/**
 * Verplaatst de Master Engine (TEMPLATE_SS_ID) en het licentieserver-script
 * zelf naar de Operations-map zodat alles fysiek bij elkaar staat.
 * Best-effort: failures niet propagateren — als rights ontbreken, doen we
 * niets en het systeem blijft werken.
 */
function _verzamelAssetsInOperationsMap_(opsMap) {
  const props = PropertiesService.getScriptProperties();
  try {
    const templateId = props.getProperty('TEMPLATE_SS_ID');
    if (templateId) DriveApp.getFileById(templateId).moveTo(opsMap);
  } catch (_) {}
  try {
    DriveApp.getFileById(ScriptApp.getScriptId()).moveTo(opsMap);
  } catch (_) {}
}

/**
 * Handmatig een licentiesleutel genereren (bijv. voor een gratis of kortingsexemplaar).
 * Voer uit in de editor; vul naam en email aan in de spreadsheet.
 */
/**
 * Maakt een GRATIS test-licentie voor een specifiek e-mailadres en geeft de
 * sleutel terug. MET e-mail is de licentie direct OTP-activeerbaar (de activatie-
 * flow zoekt op e-mail), zodat je zonder te kopen je eigen verse kopie kunt
 * testen. Pure kern — getest in tests/unit/gratis-test-licentie.test.js.
 */
function maakTestLicentieVoor_(email, naam) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, fout: 'Ongeldig e-mailadres.' };
  }
  const sleutel = genereerSleutel_();
  getLicentieSheet_().appendRow([
    sleutel, naam || 'Test (handmatig)', email, 'Standaard', 'Actief',
    '', '', new Date(), 'TEST', new Date(), '', '',
  ]);
  Logger.log('Test-licentie aangemaakt: ' + sleutel.substring(0, 8) + '… voor ' + email);
  return { ok: true, sleutel: sleutel, email: email };
}

/**
 * EIGENAAR-FUNCTIE — run in de editor (met de Licentie-spreadsheet open).
 * Vraagt om een e-mailadres en maakt daar een gratis, OTP-activeerbare licentie
 * voor — zodat je je eigen verse kopie kunt testen zonder te betalen.
 */
function genereerHandmatigeLicentie_() {
  const ui = SpreadsheetApp.getUi();
  const resp = ui.prompt('Gratis test-licentie aanmaken',
    'E-mailadres waarmee je gaat activeren (dit adres krijgt straks de 6-cijferige code):',
    ui.ButtonSet.OK_CANCEL);
  if (resp.getSelectedButton() !== ui.Button.OK) return;
  const r = maakTestLicentieVoor_(resp.getResponseText(), 'Test (handmatig)');
  if (!r.ok) { ui.alert('Mislukt', r.fout, ui.ButtonSet.OK); return; }
  ui.alert('✅ Test-licentie aangemaakt',
    'Sleutel: ' + r.sleutel + '\nE-mail:  ' + r.email +
    '\n\nOpen je kopie → activeer met dit e-mailadres → je krijgt een 6-cijferige code.',
    ui.ButtonSet.OK);
}

/**
 * Cleanup-helper: verwijder oude follow-up trigger als die ooit geïnstalleerd is.
 * Voorheen bestond een verwerkFollowUpEmails-systeem dat verwees naar een
 * niet-bestaande getSpreadsheet_() en verkeerde kolomindices gebruikte. Het
 * actieve drip-systeem is nu verstuurDripsDagelijks_ (zie verder beneden).
 * Run handmatig in editor als je zeker wilt zijn dat de oude trigger weg is.
 */
function verwijderOudeFollowUpTrigger_() {
  let verwijderd = 0;
  // CYCLE-52: try/catch per trigger (zie src/Setup.gs)
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'verwerkFollowUpEmails') {
      try { ScriptApp.deleteTrigger(t); verwijderd++; }
      catch (err) { Logger.log('deleteTrigger faalde (skipping): ' + err.message); }
    }
  });
  Logger.log('Oude follow-up triggers verwijderd: ' + verwijderd);
}

// ─────────────────────────────────────────────
//  RATE-LIMITING + UITGEBREIDE LICENTIE-ENDPOINTS
// ─────────────────────────────────────────────

/**
 * Rate-limit per IP (best-effort via X-Forwarded-For). Apps Script Web Apps
 * leveren niet altijd IP — fallback op user-email.
 *
 * @param {Object} e          doGet event
 * @param {number} maxPerUur  max calls per uur
 * @param {number} ttlMin     window in minuten
 * @returns {ContentService.TextOutput|null}  output bij blokkering, null bij OK
 */
/**
 * Twee-laags rate-limiting voor publieke endpoints.
 *
 * ACHTERGROND — waarom geen IP-gebaseerde limiting:
 * Apps Script Web Apps exposen GEEN betrouwbaar client-IP. De vorige
 * implementatie las `e.parameter.ip` — een URL-parameter die de aanvrager
 * zelf zet. Een attacker kon die per request variëren en zo de limiet
 * volledig omzeilen; legitiem verkeer zonder parameter deelde één globale
 * 'anon'-bucket, waardoor één bad actor alle nieuwe klanten 60 min kon
 * blokkeren. Beide gevallen = kapot. Daarom volledig vervangen.
 *
 * NIEUW MODEL — twee lagen die elkaar aanvullen:
 *   Laag 1 (per-identiteit): throttle op het genormaliseerde e-mailadres
 *           uit de request. E-mail is spoofbaar, maar de OTP-endpoints
 *           valideren het adres tegen de licentie-sheet — abuse blijft dus
 *           beperkt tot reeds-bekende klant-adressen, elk apart geremd.
 *   Laag 2 (circuit-breaker): ruime globale cap over álle requests van een
 *           actie. Raakt normaal verkeer nooit (ook niet bij een drukke
 *           launch-dag); stopt uitsluitend massale geautomatiseerde abuse.
 *
 * Fail-open voor publieke endpoints: bij een CacheService-storing gaat de
 * request door — een tijdelijke infra-hapering mag geen klant buitensluiten.
 * Fail-CLOSED voor admin-acties: zonder werkende rate-limit zou een
 * aanvaller die CacheService-storingen uitlokt het admin-wachtwoord
 * ongeremd kunnen brute-forcen. Admin-toegang is geen klantflow — een
 * tijdelijke 429 voor de eigenaar is acceptabel, een ongelimiteerde
 * brute-force-window niet. (Red-team-audit 2026-06-11.)
 *
 * @param {Object} e       doGet/doPost event-object.
 * @param {Object} opties  { actie:string, perEmail:number, globaal:number,
 *                           windowMin:number }
 * @return {ContentService.TextOutput|null} 429-respons bij overschrijding,
 *         anders null (= ga door met het endpoint).
 */
function rateLimit_(e, opties) {
  opties = opties || {};
  const actie     = opties.actie || 'algemeen';
  const windowMin = opties.windowMin || 60;
  try {
    const windowSec = windowMin * 60;
    const cache     = CacheService.getScriptCache();

    // Verzamel alle van toepassing zijnde checks vóór we iets ophogen —
    // zo telt een geweigerde request niet mee in een andere bucket.
    const checks = [];

    const email = String((e && e.parameter && e.parameter.email) || '')
      .trim().toLowerCase();
    if (email && opties.perEmail) {
      const ek = 'rl_' + actie + '_e_' + _rlHash_(email);
      checks.push({ key: ek, count: parseInt(cache.get(ek) || '0', 10), max: opties.perEmail });
    }

    if (opties.globaal) {
      const gk = 'rl_' + actie + '_g';
      checks.push({ key: gk, count: parseInt(cache.get(gk) || '0', 10), max: opties.globaal });
    }

    for (let i = 0; i < checks.length; i++) {
      if (checks[i].count >= checks[i].max) return _rl429_(windowMin);
    }
    for (let i = 0; i < checks.length; i++) {
      cache.put(checks[i].key, String(checks[i].count + 1), windowSec);
    }
    return null;  // OK, ga door
  } catch (err) {
    if (String(actie).indexOf('admin') === 0) {
      Logger.log('rateLimit_ fout (fail-CLOSED voor admin-actie ' + actie + '): ' + err.message);
      return _rl429_(windowMin);  // geen ongeremde brute-force-window op admin
    }
    Logger.log('rateLimit_ fout (fail-open): ' + err.message);
    return null;  // fail-open — beter functioneel dan klanten buitensluiten
  }
}

/**
 * Korte, niet-omkeerbare hash van een rate-limit-identiteit (e-mail).
 * Houdt plaintext-adressen uit cache-keys.
 */
function _rlHash_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, String(s))
    .map(function(b) { return (b < 0 ? b + 256 : b).toString(16).padStart(2, '0'); })
    .join('').slice(0, 16);
}

/**
 * Standaard 429-achtige JSON-respons bij rate-limit-overschrijding.
 */
function _rl429_(windowMin) {
  return ContentService.createTextOutput(JSON.stringify({
    ok: false,
    fout: 'Te veel verzoeken — wacht ' + windowMin + ' minuten en probeer opnieuw.',
    retryAfterSec: windowMin * 60,
  })).setMimeType(ContentService.MimeType.JSON);
}

/**
 * /api/licentie/roteer — klant kan eigen sleutel rotaten bij verdacht gebruik.
 * Vereist: oude sleutel + email van klant. Output: nieuwe sleutel + revoke oude.
 */
function roteerEndpoint_(e) {
  try {
    const oudeSleutel = String((e.parameter && e.parameter.sleutel) || '').trim();
    const email = String((e.parameter && e.parameter.email) || '').trim().toLowerCase();
    if (!oudeSleutel || !email) {
      return ContentService.createTextOutput(JSON.stringify({ ok: false, fout: 'Geef sleutel en email mee.' }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    const sheet = getLicentieSheet_();
    const data = sheet.getDataRange().getValues();
    const headers = data[0];
    const sleutelCol = headers.indexOf('Sleutel');
    const naamCol = headers.indexOf('Naam');
    const emailCol = headers.indexOf('Email');
    const statusCol = headers.indexOf('Status');
    if (sleutelCol < 0 || emailCol < 0 || statusCol < 0) throw new Error('Sheet-format onjuist');

    // Anti-misbruik (red-team audit): onbeperkte rotatie-ketens = één betaalde
    // licentie die telkens een verse, ongebonden sleutel oplevert (elke kopie
    // teert daarna op de offline-grace). Persistente grens, sheet-gebaseerd
    // (de cache-rate-limit reset en stopt ketens dus niet):
    // max 2 rotaties per e-mail per 30 dagen, daarna via support.
    // Bewust NIET de 90d offline-grace verlaagd (continuïteits-keuze #262: klanten
    // moeten doorwerken als de licentieserver wegvalt). De diepere fix tegen de
    // offline-stacking — offline-grace pas ná de eerste geslaagde online-validatie
    // toekennen — raakt Licentie.gs (client) en vereist dev-script-validatie; apart traject.
    const aangemaaktCol = headers.indexOf('Aangemaakt op');
    const mollieCol = headers.indexOf('Mollie betaling ID');
    if (aangemaaktCol >= 0 && mollieCol >= 0) {
      const dertigDagenTerug = Date.now() - 30 * 86400000;
      let recenteRotaties = 0;
      for (let r = 1; r < data.length; r++) {
        if (String(data[r][emailCol]).toLowerCase() !== email) continue;
        if (String(data[r][mollieCol] || '').indexOf('ROTATIE-VAN-') !== 0) continue;
        const gemaakt = data[r][aangemaaktCol];
        if (gemaakt instanceof Date && gemaakt.getTime() >= dertigDagenTerug) recenteRotaties++;
      }
      if (recenteRotaties >= 2) {
        return ContentService.createTextOutput(JSON.stringify({
          ok: false,
          fout: 'Maximaal 2 sleutel-rotaties per 30 dagen. Neem contact op met support@boekhoudbaar.nl.',
        })).setMimeType(ContentService.MimeType.JSON);
      }
    }

    for (let i = 1; i < data.length; i++) {
      if (String(data[i][sleutelCol]).toUpperCase() === oudeSleutel.toUpperCase() &&
          String(data[i][emailCol]).toLowerCase() === email) {
        // CYCLE-43: status-language-bug fix. Voorheen `indexOf('revoked')` —
        // maar de sheet bevat NL-status 'Ingetrokken' resp. 'Ingetrokken —
        // rotatie' (cycle 31). 'revoked' matchte NOOIT → reeds-ingetrokken
        // sleutel kon alsnog geroteerd worden → bypass van revoke.
        if (String(data[i][statusCol] || '').toLowerCase().startsWith('ingetrokken')) {
          return ContentService.createTextOutput(JSON.stringify({ ok: false, fout: 'Sleutel is al ingetrokken.' }))
            .setMimeType(ContentService.MimeType.JSON);
        }
        const nieuweSleutel = genereerSleutel_();
        const naam = naamCol >= 0 ? String(data[i][naamCol] || 'Klant') : 'Klant';
        // Markeer oud als ingetrokken + voeg nieuwe rij toe met dezelfde kolom-volgorde
        // als setupLicentieSheet_ (Sleutel, Naam, Email, Versie, Status, Vervaldatum,
        // Installatie-ID, Aangemaakt op, Mollie betaling ID, Laatste validatie, Onboarded op).
        sheet.getRange(i + 1, statusCol + 1).setValue('Ingetrokken — rotatie');
        // CYCLE-31: zelfde cleanup als revoke — oude drip-state weg.
        // Nieuwe sleutel krijgt eigen verse drips via aanmaakDatum=new Date().
        _verwijderDripKeys_(oudeSleutel);
        sheet.appendRow([
          nieuweSleutel, naam, email, 'Standaard', 'Actief', '',
          '', new Date(), 'ROTATIE-VAN-' + oudeSleutel, '', '',
        ]);
        return ContentService.createTextOutput(JSON.stringify({
          ok: true, nieuweSleutel: nieuweSleutel,
          bericht: 'Oude sleutel ingetrokken. Nieuwe is direct actief.',
        })).setMimeType(ContentService.MimeType.JSON);
      }
    }
    return ContentService.createTextOutput(JSON.stringify({ ok: false, fout: 'Sleutel + email combinatie niet gevonden.' }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    // CYCLE-14: lek geen err.message naar publieke endpoint — kan stack-trace,
    // sheet-format details of interne paden onthullen. Generieke respons voor
    // klant; Logger.log voor diagnose door owner.
    Logger.log('roteerEndpoint_ fout: ' + (err && err.message || err));
    return ContentService.createTextOutput(JSON.stringify({ ok: false, fout: 'Interne fout — neem contact op met support.' }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

/**
 * /api/licentie/revoke — admin-only revocation (bij refund of misbruik).
 * Vereist admin-token in query: ?actie=revoke&sleutel=...&token=ADMIN_TOKEN
 */
/**
 * CYCLE-31: verwijdert alle `drip_<sleutel>_*` ScriptProperties voor één
 * licentie-sleutel. Wordt aangeroepen na revoke of roteer zodat:
 *   - de oude sleutel geen residuele drip-state heeft (defense; loop in
 *     verstuurDripsDagelijks_ skipped al op status, maar dit is opruim)
 *   - ScriptProperties-quota niet onnodig vol blijft (1 key per drip per
 *     ooit-bestaande sleutel, accumuleert anders voor altijd)
 * Best-effort: failures niet propagateren — endpoint-resultaat blijft OK.
 */
function _verwijderDripKeys_(sleutel) {
  if (!sleutel) return 0;
  try {
    const props = PropertiesService.getScriptProperties();
    const prefix = 'drip_' + String(sleutel).toUpperCase() + '_';
    const prefixLower = 'drip_' + String(sleutel).toLowerCase() + '_';
    const keys = props.getKeys();
    let verwijderd = 0;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k.indexOf(prefix) === 0 || k.indexOf(prefixLower) === 0 ||
          k.indexOf('drip_' + sleutel + '_') === 0) {
        try { props.deleteProperty(k); verwijderd++; } catch (_) {}
      }
    }
    return verwijderd;
  } catch (_) { return 0; }
}

/**
 * GDPR Art. 17 — recht op vergetelheid (klant-getriggerd).
 *
 * Cycle 80: licentiehouder vraagt een OTP aan via 'aanvraag-otp', voert die
 * in, en stuurt vervolgens hier zijn e-mail + OTP. Bij geldige OTP:
 *   - Pseudonymiseer naam/email/spreadsheet-id/laatste-validatie/ref-code
 *     op de Licenties-sheet (kolommen 1, 2, 6, 9, 11)
 *   - Status wordt 'Verwijderd op verzoek (Art. 17)' — uitgesloten van alle
 *     drips, validatie levert geldig=false op
 *   - PaymentId BLIJFT staan: AWR art. 52 verplicht 7-jaars financiële
 *     administratie. Mollie bewaart het origineel los van ons.
 *   - License-sleutel (kolom 0) blijft als hash voor het geval er ooit een
 *     refund-webhook binnen kan komen op een verwijderde rij.
 *
 * Niet hier: klant's eigen Google-Drive spreadsheet. Die kan klant zelf
 * verwijderen — wij hebben geen toegang.
 */
function verwijderEndpoint_(e) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return jsonResp_({ ok: false, fout: 'Even druk. Probeer opnieuw.' });
  try { return verwijderEndpoint_ZonderLock_(e); }
  finally { lock.releaseLock(); }
}

function verwijderEndpoint_ZonderLock_(e) {
  const email   = String((e.parameter.email   || '')).trim().toLowerCase();
  const otp     = String((e.parameter.otp     || '')).trim();
  const sleutel = String((e.parameter.sleutel || '')).trim().toUpperCase();
  if (!email || !otp) return jsonResp_({ ok: false, fout: 'E-mail en code zijn verplicht.' });

  // Opt-in defense-in-depth (red-team #1): bij ScriptProperty
  // AVG_VEREIS_LICENTIESLEUTEL='true' vereist verwijdering óók de licentie-
  // sleutel. Beschermt tegen post-compromise email-only scenarios: aanvaller
  // moet dan zowel mail (voor OTP) als toegang tot de spreadsheet OF de
  // welkomstmail hebben (voor sleutel). Default OFF zodat go-live niet
  // verandert; Sam kan dit aanzetten na dreigingsmodel-discussie.
  const propsTop = PropertiesService.getScriptProperties();
  if (String(propsTop.getProperty('AVG_VEREIS_LICENTIESLEUTEL') || '').toLowerCase() === 'true') {
    if (!sleutel) {
      return jsonResp_({ ok: false, fout: 'Licentiesleutel is verplicht. Vind hem in menu: Boekhoudbaar → Licentie & Updates → Licentie-informatie.' });
    }
  }

  const props = PropertiesService.getScriptProperties();
  const otpRaw = props.getProperty('otp_' + email);
  if (!otpRaw) return jsonResp_({ ok: false, fout: 'Geen geldige code. Vraag eerst een nieuwe code aan via "Mijn account verwijderen".' });

  let otpObj;
  try { otpObj = JSON.parse(otpRaw); } catch (_) { return jsonResp_({ ok: false, fout: 'Ongeldige code.' }); }
  if (Date.now() > otpObj.expiry) {
    props.deleteProperty('otp_' + email);
    props.deleteProperty('otp_verwijder_pogingen_' + email);
    return jsonResp_({ ok: false, fout: 'Code verlopen — vraag een nieuwe aan.' });
  }

  // Brute-force-bescherming — spiegelt activeerOtpEndpoint_ (lock na 5 foute
  // pogingen + OTP invalideren), maar met een EIGEN key otp_verwijder_pogingen_
  // i.p.v. de gedeelde otp_pogingen_. Reden: een mislukte verwijder-poging mag
  // nooit de kritieke activatie-flow kunnen locken (cross-endpoint self-DoS-
  // preventie). De router-rate-limit (perEmail:3) faalt OPEN bij cache-storing
  // en draait op vluchtige CacheService — voor een destructieve actie willen we
  // een persistente ScriptProperties-backstop. De janitor cleanupVerlopenOtpKeys_
  // ruimt deze otp_-prefixed key sowieso dagelijks op.
  const verwPogingenKey = 'otp_verwijder_pogingen_' + email;
  const verwPogingen = parseInt(props.getProperty(verwPogingenKey) || '0');
  if (verwPogingen >= 5) {
    props.deleteProperty('otp_' + email);
    props.deleteProperty(verwPogingenKey);
    return jsonResp_({ ok: false, fout: 'Te veel foute pogingen. Vraag een nieuwe code aan.' });
  }
  if (!veiligVergelijk_(otpObj.code, otp)) {
    props.setProperty(verwPogingenKey, String(verwPogingen + 1));
    const resterend = 5 - (verwPogingen + 1);
    return jsonResp_({ ok: false, fout: 'Onjuiste code.' + (resterend > 0 ? ' Nog ' + resterend + ' poging(en).' : ' Vraag een nieuwe code aan.') });
  }
  // Eenmalig gebruik
  props.deleteProperty('otp_' + email);
  props.deleteProperty('otp_ts_' + email);
  props.deleteProperty('otp_pogingen_' + email);
  props.deleteProperty('otp_verwijder_pogingen_' + email);

  const sheet = getLicentieSheet_();
  const data  = sheet.getDataRange().getValues();
  const vereistSleutel = String(propsTop.getProperty('AVG_VEREIS_LICENTIESLEUTEL') || '').toLowerCase() === 'true';
  let geraakt = 0;
  let sleutelMismatch = false;
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][2] || '').toLowerCase() !== email) continue;
    // Opt-in check (red-team #1): bij vereistSleutel moet parameter exact
    // matchen met kolom 0 (Sleutel) van de rij die we pseudonymiseren. Anders
    // overslaan + mismatch-flag voor diagnostische fout aan eind.
    if (vereistSleutel && String(data[i][0] || '').toUpperCase() !== sleutel) {
      sleutelMismatch = true;
      continue;
    }
    const rij = i + 1;
    // Pseudonymiseer kolommen (1-based):
    //   2 Naam, 3 Email, 5 Status, 7 SpreadsheetId, 10 LaatsteValidatie, 12 Verwijzer
    sheet.getRange(rij, 2).setValue('— verwijderd —');
    sheet.getRange(rij, 3).setValue('deleted+' + (i + 1) + '@anonymized.local');
    sheet.getRange(rij, 5).setValue('Verwijderd op verzoek (Art. 17)');
    sheet.getRange(rij, 7).setValue('');
    sheet.getRange(rij, 10).setValue(new Date());
    sheet.getRange(rij, 12).setValue('');
    geraakt++;
  }

  if (geraakt === 0) {
    if (sleutelMismatch) {
      return jsonResp_({ ok: false, fout: 'Licentiesleutel klopt niet — controleer hem in menu Licentie & Updates → Licentie-informatie.' });
    }
    return jsonResp_({ ok: false, fout: 'Geen licentie gevonden voor dit e-mailadres.' });
  }
  // PII-redactie: SHA-256 truncate i.p.v. `email.slice(0,3)+'***'` — laatste
  // is reconstrueerbaar in klein klantenbestand (red-team-audit nacht-PR).
  const emailHash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(email))
    .map(function(b) { return ('0' + (b & 0xff).toString(16)).slice(-2); })
    .join('').slice(0, 12);
  Logger.log('GDPR Art. 17 pseudonymisering: ' + geraakt + ' rij(en) voor email-hash=' + emailHash);
  try { schrijfAuditLog_('GDPR Art. 17 — pseudonymisering',
    'email-hash=' + emailHash + ' — ' + geraakt + ' rij(en)'); } catch (_) {}
  return jsonResp_({ ok: true, bericht: 'Je gegevens zijn gepseudonymiseerd. Je behoudt 14 dagen toegang via de grace-period; daarna vervalt je licentie. De fiscale gegevens (factuurnummers, bedragen) blijven 7 jaar bewaard conform AWR art. 52.' });
}

/**
 * Trek de licentie in die hoort bij een Mollie payment-id.
 *
 * Cycle 79: aangeroepen vanuit de webhook bij refund of chargeback. Looked
 * up op kolom 9 (PaymentId, 0-based 8). Idempotent: een rij die al
 * 'Ingetrokken — ...' heeft wordt niet opnieuw bijgewerkt. Logt audit-event
 * + Logger.log; opslagfouten worden doorgegeven zodat de webhook opnieuw kan proberen.
 *
 * @param {string} paymentId Mollie tr_-id
 * @param {string} reden     'refund' | 'chargeback'
 * @return {boolean} true = er is een rij bijgewerkt, false = niet gevonden of al ingetrokken
 */
function trekLicentieIn_(paymentId, reden) {
  try {
    const sheet = getLicentieSheet_();
    const data  = sheet.getDataRange().getValues();
    const headers = data[0] || [];
    const statusCol = headers.indexOf('Status');
    const payCol    = headers.indexOf('PaymentId');
    // Fallback voor sheets zonder headers of met afwijkende naamgeving:
    // we weten dat de webhook-appendRow PaymentId op index 8 en Status op
    // index 4 zet (zie verwerkMollieWebhook_).
    const sCol = statusCol >= 0 ? statusCol : 4;
    const pCol = payCol    >= 0 ? payCol    : 8;
    for (let i = 1; i < data.length; i++) {
      if (String(data[i][pCol] || '') !== String(paymentId)) continue;
      const huidig = String(data[i][sCol] || '').toLowerCase();
      if (huidig.startsWith('ingetrokken')) return false; // idempotent
      const nieuweStatus = 'Ingetrokken — ' + reden;
      sheet.getRange(i + 1, sCol + 1).setValue(nieuweStatus);
      Logger.log('Licentie ingetrokken (' + reden + ') voor paymentId ' + paymentId +
        ' rij ' + (i + 1));
      try { schrijfAuditLog_('Licentie ingetrokken (' + reden + ')',
        'paymentId=' + paymentId + ' rij=' + (i + 1)); } catch (_) {}
      return true;
    }
    Logger.log('trekLicentieIn_: geen rij gevonden voor paymentId ' + paymentId +
      ' (' + reden + ')');
    return false;
  } catch (err) {
    Logger.log('trekLicentieIn_ FOUT (' + reden + ' ' + paymentId + '): ' + err.message);
    throw err;
  }
}

function revokeEndpoint_(e) {
  try {
    const sleutel = String((e.parameter && e.parameter.sleutel) || '').trim();
    const token = String((e.parameter && e.parameter.token) || '').trim();
    const adminToken = PropertiesService.getScriptProperties().getProperty('ADMIN_REVOKE_TOKEN');
    if (!adminToken || !veiligVergelijk_(token, adminToken)) {
      // CYCLE-14: log mislukte revoke-pogingen (security-event)
      try { Logger.log('revokeEndpoint_ unauthorized: token-poging ' +
        String(token).substring(0, 4) + '… voor sleutel ' + sleutel.substring(0, 4) + '…'); } catch (_) {}
      return ContentService.createTextOutput(JSON.stringify({ ok: false, fout: 'Ongeldig admin-token.' }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    const sheet = getLicentieSheet_();
    const data = sheet.getDataRange().getValues();
    const headers = data[0];
    const sleutelCol = headers.indexOf('Sleutel');
    const statusCol = headers.indexOf('Status');
    if (sleutelCol < 0 || statusCol < 0) throw new Error('Sheet-format onjuist');
    for (let i = 1; i < data.length; i++) {
      if (String(data[i][sleutelCol]).toUpperCase() === sleutel.toUpperCase()) {
        sheet.getRange(i + 1, statusCol + 1).setValue('Ingetrokken');
        // CYCLE-31: ruim drip-state op zodat ScriptProperty-quota niet
        // accumuleert. Best-effort — failure mag revoke niet blokkeren.
        _verwijderDripKeys_(sleutel);
        // CYCLE-14: audit-log voor security-significant event (admin trekt
        // licentie in). Logger.log + sheet-write zodat owner kan reconstrueren.
        try {
          Logger.log('Licentie ingetrokken: ' + sleutel.substring(0, 8) + '… op ' + new Date().toISOString());
          // Probeer ook in audit-tabblad als die bestaat (defense in depth)
          const ss = SpreadsheetApp.openById(
            PropertiesService.getScriptProperties().getProperty('LICENTIE_SHEET_ID') || ''
          );
          if (ss) {
            let auditSheet = ss.getSheetByName('Revoke-audit');
            if (!auditSheet) {
              auditSheet = ss.insertSheet('Revoke-audit');
              auditSheet.appendRow(['Datum', 'Sleutel (eerste 8)', 'Status', 'Sheet-rij']);
            }
            auditSheet.appendRow([new Date(), sleutel.substring(0, 8) + '…', 'Ingetrokken', i + 1]);
          }
        } catch (_) {}
        return ContentService.createTextOutput(JSON.stringify({ ok: true, bericht: 'Sleutel ingetrokken.' }))
          .setMimeType(ContentService.MimeType.JSON);
    }
    }
    return ContentService.createTextOutput(JSON.stringify({ ok: false, fout: 'Sleutel niet gevonden.' }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    // CYCLE-14: zelfde err.message-lek-fix als roteer
    Logger.log('revokeEndpoint_ fout: ' + (err && err.message || err));
    return ContentService.createTextOutput(JSON.stringify({ ok: false, fout: 'Interne fout — neem contact op met support.' }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

/**
 * Activation-throttling: max N actieve SS-bindingen per licentie.
 * Voeg aan valideerEndpoint_ toe: bij Nde activatie → blokkeer.
 *
 * Implementatie: bij elke valideer-call, log SS-id in 'Bindings'-tab van
 * licence-sheet. Tel unieke SS-ids per sleutel. Boven max → 'Te veel
 * activaties' melding.
 *
 * Roep aan: const blok = checkActivationCap_(sleutel, ssId, 3);
 *           if (blok) return error-output;
 */
function checkActivationCap_(sleutel, ssId, maxBindings) {
  if (!sleutel || !ssId) return null;
  try {
    const ss = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('LICENTIE_SHEET_ID'));
    let bindings = ss.getSheetByName('Bindings');
    if (!bindings) {
      bindings = ss.insertSheet('Bindings');
      bindings.getRange(1, 1, 1, 4).setValues([['Sleutel', 'SS-ID', 'EersteCheck', 'LaatsteCheck']]);
    }
    const data = bindings.getDataRange().getValues();
    const ssIdsVoorSleutel = new Set();
    let bestaandeRij = -1;
    for (let i = 1; i < data.length; i++) {
      if (String(data[i][0]) === sleutel) {
        ssIdsVoorSleutel.add(String(data[i][1]));
        if (String(data[i][1]) === ssId) bestaandeRij = i + 1;
      }
    }
    // Update LaatsteCheck of voeg nieuwe binding toe
    if (bestaandeRij > 0) {
      bindings.getRange(bestaandeRij, 4).setValue(new Date());
      return null;  // OK — bestaande binding
    }
    if (ssIdsVoorSleutel.size >= maxBindings) {
      return {
        ok: false,
        fout: 'Deze licentie is al ' + ssIdsVoorSleutel.size + 'x geactiveerd (max ' + maxBindings + ').',
        actie: 'Vraag een nieuwe sleutel aan via /api/licentie/roteer of mail support@boekhoudbaar.nl',
      };
    }
    bindings.appendRow([sleutel, ssId, new Date(), new Date()]);
    return null;
  } catch (e) {
    Logger.log('checkActivationCap_ fout: ' + e.message);
    return null;  // fail-open
  }
}

// ─────────────────────────────────────────────
//  DRIP EMAIL CAMPAIGN — dag 3, 7, 14, 30
// ─────────────────────────────────────────────
//
// Doel: klant bij eerste paar weken niet kwijtraken. Standaard verliest 60%
// van de SaaS-klanten interesse na dag-0; drips bouwen engagement én tonen
// dat product écht werkt.
//
// Schedule per drip:
//   dag 3:  "Hoe gaat het? — eerste-factuur tip"
//   dag 7:  "BTW-deadline weet je al?" (als kwartaal-eind nadert)
//   dag 14: "Klaar voor je accountant?" (zachte upgrade-prompt)
//   dag 30: "Eén maand boekhouden — feedback?" (NPS + review-vraag)
//
// Trigger: dagelijks 09:00 via time-based trigger 'verstuurDripsDagelijks_'.
// State: kolom 5 ('Drip-status') in licentie-sheet — bevat csv "d3,d7,d14,d30"
// van verstuurde dagen. Idempotent — kan veilig 2x draaien.

const DRIP_SCHEDULE = [
  { dag: 3,  vlag: 'd3',  onderwerp: 'Hoe gaat het met je eerste factuur? 💼' },
  { dag: 7,  vlag: 'd7',  onderwerp: 'BTW-aangifte deadline — wist je dat?' },
  { dag: 14, vlag: 'd14', onderwerp: 'Boekhoudbaar voor je accountant — handig?' },
  { dag: 30, vlag: 'd30', onderwerp: 'Eén maand Boekhoudbaar — wat vind je?' },
];

/**
 * Dagelijkse trigger — scan licentie-sheet voor klanten die een drip
 * verdienen op basis van aanmaakdatum + nog-niet-verzonden status.
 *
 * Installeren via editor: run installeerDripTrigger_() éénmalig.
 */
function verstuurDripsDagelijks_() {
  try {
    const sheet = getLicentieSheet_();
    if (!sheet || sheet.getLastRow() < 2) return;
    const data = sheet.getDataRange().getValues();
    const props = PropertiesService.getScriptProperties();
    const nu = Date.now();
    let verstuurd = 0;

    // F-SCALE-142: ruim verlopen OTP-keys op VÓÓR de zware drip-loop, zodat een
    // eventuele drip-timeout deze opruiming niet overslaat. Voorkomt dat de
    // server-ScriptProperties richting het 500KB-quotum groeien door leads die
    // wel een activeringscode aanvroegen maar nooit activeerden (otp_/otp_ts_).
    try { cleanupVerlopenOtpKeys_(); } catch (e) { Logger.log('OTP-cleanup fout: ' + e.message); }

    // Globale aan/uit-knop voor de onboarding-drips. Eén ScriptProperty
    // DRIPS_ACTIEF='false' zet ALLE klant-drips uit (Sam wil z'n klanten niet
    // met mails bestoken). Afwezig/elke andere waarde = aan (huidig gedrag).
    // De OTP-cleanup hierboven draait sowieso door — die is geen klant-mail.
    if (String(props.getProperty('DRIPS_ACTIEF') || 'true').toLowerCase() === 'false') {
      return;
    }

    // Kolom-indices op basis van setupLicentieSheet_ (0-based):
    // [0]=Sleutel [1]=Naam [2]=Email [3]=Versie [4]=Status [5]=Vervaldatum
    // [6]=Installatie-ID [7]=Aangemaakt op [8]=Mollie betaling ID
    for (let i = 1; i < data.length; i++) {
      const sleutel       = String(data[i][0] || '').trim();
      const naam          = String(data[i][1] || '').trim();
      const email         = String(data[i][2] || '').trim();
      const status        = String(data[i][4] || '').trim();
      const aanmaakDatum  = data[i][7];

      if (!email || !sleutel) continue;
      // Per-klant afmelding (één-klik-unsubscribe uit de drip-mail). Licentie-
      // mails (activeringscode etc.) lopen via aparte functies en blijven komen.
      // E-mail lowercasen: dripUitEndpoint_ slaat de vlag óók lowercased op, dus
      // een hoofdletter-adres (John.Doe@…) moet hier dezelfde hash krijgen.
      if (props.getProperty('dripuit_' + _rlHash_(email.toLowerCase())) === '1') continue;
      const statusLow = status.toLowerCase();
      // CYCLE-30: startsWith('actief') ipv `=== 'actief' || indexOf('actief —')`.
      // Vorige check miste varianten 'Actief (handmatig)', 'Actief - trial'
      // (gewone dash ipv em-dash), 'Actief\tcustomvariant' → klanten in zulke
      // statussen kregen geen onboarding-drips → minder activatie + churn-risico.
      // Nu consistent met onboarded-/herstuur-/OTP-endpoints (cycles 13/15/29).
      if (!statusLow.startsWith('actief')) continue;
      if (!aanmaakDatum || !(aanmaakDatum instanceof Date)) continue;

      const dagenSinds = Math.floor((nu - aanmaakDatum.getTime()) / 86400000);
      const eindDag = DRIP_SCHEDULE.reduce(function(m, d) { return Math.max(m, d.dag); }, 0) + 14;
      if (dagenSinds < 3 || dagenSinds > eindDag) continue;
      const bounceCol = (data[0] || []).indexOf('Bouncestatus');
      if (bounceCol >= 0 && String(data[i][bounceCol] || '').toLowerCase() === 'hard') continue;

      DRIP_SCHEDULE.forEach(function(drip) {
        if (dagenSinds < drip.dag) return;
        // State via ScriptProperties — voorheen werd Vervaldatum-kolom
        // overschreven met "d3,d7,..." wat data corrupteerde.
        const sentKey = 'drip_' + sleutel + '_' + drip.vlag;
        if (props.getProperty(sentKey) === 'sent') return;
        try {
          verstuurDripMail_(naam, email, sleutel, drip);
          props.setProperty(sentKey, 'sent');
          verstuurd++;
        } catch (mailErr) {
          Logger.log('Drip ' + drip.vlag + ' faalde voor ' + email + ': ' + mailErr.message);
        }
      });
    }
    if (verstuurd > 0) Logger.log('Drip-batch: ' + verstuurd + ' mails verstuurd.');

    // Cleanup van drip_*-keys voor klanten die de hele schedule voorbij zijn.
    // Zonder dit groeit ScriptProperties bij ~5.000 cumulatieve klanten over
    // het 500KB-quotum (4 keys × ~75 bytes per klant) — daarna kan de server
    // geen nieuwe activaties meer wegschrijven. Drempel = laatste drip + 14d.
    const laatsteDripDag = DRIP_SCHEDULE.reduce(function(m, d) { return Math.max(m, d.dag); }, 0);
    const cleanupOuderDanDagen = laatsteDripDag + 14;
    let opgeruimd = 0;
    for (let i = 1; i < data.length; i++) {
      const aanmaakDatum = data[i][7];
      if (!(aanmaakDatum instanceof Date)) continue;
      const dagenSinds = Math.floor((nu - aanmaakDatum.getTime()) / 86400000);
      if (dagenSinds <= cleanupOuderDanDagen) continue;
      const sleutel = String(data[i][0] || '').trim();
      if (!sleutel) continue;
      opgeruimd += _verwijderDripKeys_(sleutel);
    }
    if (opgeruimd > 0) Logger.log('Drip-cleanup: ' + opgeruimd + ' verlopen keys verwijderd.');
  } catch (e) {
    Logger.log('::error:: verstuurDripsDagelijks_ fout: ' + e.message);
  }
}

/**
 * F-SCALE-142 — sweep verlopen OTP-keys uit ScriptProperties.
 *
 * Bij elke code-aanvraag schrijft aanvraagOtpEndpoint_ twee keys: otp_<email>
 * (code + 15-min-expiry) en otp_ts_<email> (rate-limit-stempel). Die worden bij
 * succesvolle activatie gewist — maar een lead die een code aanvraagt en NOOIT
 * activeert (conversie < 100%) laat ze voor altijd staan. Bij honderden/
 * duizenden leads tikt dat richting het 500KB-ScriptProperties-quotum, waarna
 * de server geen nieuwe licenties/OTP's meer kan wegschrijven → verkoop staat
 * stil terwijl betalingen binnenkomen.
 *
 * Verwijdert otp_<email> zodra de 15-min-expiry (+5 min marge) voorbij is en de
 * losse otp_ts_<email>-stempel zodra die >1u oud is. Idempotent + fail-safe.
 * Aangeroepen aan het begin van de dagelijkse drip-trigger.
 *
 * @returns {number} aantal verwijderde keys
 */
function cleanupVerlopenOtpKeys_() {
  const props = PropertiesService.getScriptProperties();
  let alle;
  try { alle = props.getProperties(); }
  catch (e) { Logger.log('::error:: otp-cleanup getProperties: ' + e.message); return 0; }
  const nu = Date.now();
  let verwijderd = 0;
  Object.keys(alle).forEach(function(key) {
    try {
      // otp_ts_ eerst checken — die begint óók met 'otp_'.
      if (key.indexOf('otp_ts_') === 0) {
        const ts = parseInt(alle[key] || '0', 10);
        if (!ts || (nu - ts) > 3600000) { props.deleteProperty(key); verwijderd++; }  // >1u
        return;
      }
      if (key.indexOf('otp_') === 0) {
        let expiry = 0;
        try { expiry = (JSON.parse(alle[key] || '{}').expiry) || 0; } catch (_) { expiry = 0; }
        // expiry 0/corrupt of voorbij (5 min marge op de 15-min-geldigheid) → weg.
        if (!expiry || nu > (expiry + 300000)) { props.deleteProperty(key); verwijderd++; }
      }
    } catch (_) { /* één kapotte key mag de sweep niet stoppen */ }
  });
  if (verwijderd > 0) Logger.log('OTP-cleanup: ' + verwijderd + ' verlopen keys verwijderd.');
  return verwijderd;
}

/**
 * Niet-raadbaar afmeld-token voor de één-klik-unsubscribe. Zonder secret zou
 * iemand massaal andermans adressen kunnen afmelden (Sam's onboarding saboteren).
 */
function _dripToken_(email) {
  const secret = PropertiesService.getScriptProperties().getProperty('DRIP_UNSUB_SECRET') || 'boekhoudbaar-drip-v1';
  return Utilities.computeDigest(Utilities.DigestAlgorithm.MD5,
    String(email).trim().toLowerCase() + '|' + secret)
    .map(function(b) { return (b < 0 ? b + 256 : b).toString(16).padStart(2, '0'); })
    .join('').slice(0, 16);
}

/**
 * Eén-klik-afmelding uit de onboarding-drips. De klant klikt de link in de
 * mail (token-gevalideerd) en wordt direct afgemeld — geen support-mail nodig.
 * Licentie-/activeringsmails lopen via aparte functies en blijven komen.
 */
function dripUitEndpoint_(e) {
  const email = String(((e && e.parameter && (e.parameter.e || e.parameter.email)) || '')).trim().toLowerCase();
  const token = String(((e && e.parameter && e.parameter.t) || '')).trim();
  const klaar = function(titel, tekst) {
    return HtmlService.createHtmlOutput(
      '<div style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Arial,sans-serif;max-width:460px;' +
      'margin:48px auto;text-align:center;color:#1a1a2e;line-height:1.6">' +
      '<h2 style="color:#0D1B4E;margin:0 0 10px">' + titel + '</h2><p>' + tekst + '</p></div>'
    ).setTitle(titel + ' — Boekhoudbaar');
  };
  if (!email || !token || token !== _dripToken_(email)) {
    return klaar('Afmeldlink ongeldig',
      'Deze link klopt niet of is verlopen. Mail support@boekhoudbaar.nl en we melden je handmatig af.');
  }
  // E3 (red-team): schrijf de afmeld-vlag ALLEEN voor een adres dat écht in de
  // licentie-sheet staat. Zo kunnen er (zelfs als de secret ooit zou lekken)
  // geen onbegrensde keys voor verzonnen adressen ontstaan → géén 500KB-DoS.
  let bestaatKlant = false;
  try {
    const sheet = getLicentieSheet_();
    const data = sheet ? sheet.getDataRange().getValues() : [];
    for (let i = 1; i < data.length; i++) {
      if (String(data[i][2] || '').trim().toLowerCase() === email) { bestaatKlant = true; break; }
    }
  } catch (_) {}
  if (bestaatKlant) {
    try { PropertiesService.getScriptProperties().setProperty('dripuit_' + _rlHash_(email), '1'); } catch (_) {}
  }
  // Altijd dezelfde bevestiging (anti-enumeration): de bezoeker leert niet of
  // het adres een klant is.
  return klaar('Afgemeld ✓',
    'Je ontvangt geen onboarding-mails meer van Boekhoudbaar. ' +
    'Belangrijke licentie-mails (zoals je activeringscode) blijven wél komen.');
}

function verstuurDripMail_(naam, email, sleutel, drip) {
  const props        = PropertiesService.getScriptProperties();
  const brevoKey     = props.getProperty('BREVO_API_KEY')   || '';
  const vanEmail     = props.getProperty('VAN_EMAIL')       || 'info@boekhoudbaar.nl';
  const vanNaam      = props.getProperty('VAN_NAAM')        || 'Sam van Boekhoudbaar';
  const supportEmail = props.getProperty('SUPPORT_EMAIL')   || 'support@boekhoudbaar.nl';
  const productnm    = props.getProperty('PRODUCT_NAAM')    || 'Boekhoudbaar';
  const kvk          = props.getProperty('KVK_NUMMER')      || '';
  const btw          = props.getProperty('BTW_NUMMER')      || '';
  const privacyUrl   = props.getProperty('PRIVACY_URL')     || 'https://www.boekhoudbaar.nl/privacy';

  // Eén-klik-afmeldlink (geen mailto meer): de klant klikt en is direct af.
  let webappUrl = '';
  try { webappUrl = (typeof ScriptApp !== 'undefined') ? (ScriptApp.getService().getUrl() || '') : ''; } catch (_) {}
  if (!webappUrl) webappUrl = props.getProperty('WEBAPP_URL') || '';
  const unsubLink = webappUrl
    ? webappUrl + '?actie=drip-uit&e=' + encodeURIComponent(email) + '&t=' + _dripToken_(email)
    : ('mailto:' + supportEmail + '?subject=Unsubscribe%20drip');

  const inhoud = dripInhoud_(drip.dag, naam, productnm);
  const html = `<!DOCTYPE html><html lang="nl"><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;max-width:580px;margin:0 auto;padding:20px;color:#1a1a2e;background:#f8fafc">
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden">${inhoud.preheader}</div>
  <div style="background:#0D1B4E;padding:20px;border-radius:10px 10px 0 0;text-align:center">
    <h1 style="color:#fff;margin:0;font-size:18px;font-weight:700">${productnm}</h1>
  </div>
  <div style="background:#fff;padding:24px;border:1px solid #e2e8f0;border-top:none;border-radius:0 0 10px 10px;line-height:1.6;font-size:14px">
    <p style="margin:0 0 12px">Hoi ${escHtml_(naam || 'daar')},</p>
    ${inhoud.body}
    <p style="margin:18px 0 0">Veel succes,<br>${escHtml_(vanNaam)}</p>
    <hr style="border:none;border-top:1px solid #e2e8f0;margin:20px 0 12px">
    <p style="font-size:12px;color:#94a3b8;line-height:1.5;margin:0">
      Vragen of feedback? Reageer op deze mail of stuur naar
      <a href="mailto:${supportEmail}" style="color:#0D1B4E">${supportEmail}</a><br>
      Hoven Strategy &amp; Solutions${kvk ? ' · KvK ' + kvk : ''}${btw ? ' · BTW ' + btw : ''}<br>
      <a href="${privacyUrl}" style="color:#94a3b8">Privacy</a> ·
      <a href="${unsubLink}" style="color:#94a3b8">Afmelden voor deze mails</a>
    </p>
  </div>
</body></html>`;
  const text = (inhoud.preheader || '') + '\n\n' +
    'Hoi ' + (naam || 'daar') + ',\n\n' +
    inhoud.bodyTekst + '\n\n' +
    'Veel succes,\n' + vanNaam + '\n\n' +
    '---\n' +
    'Reageer op deze mail of: ' + supportEmail + '\n' +
    'Hoven Strategy & Solutions' + (kvk ? ' · KvK ' + kvk : '') + (btw ? ' · BTW ' + btw : '') + '\n' +
    'Afmelden voor deze mails (één klik): ' + unsubLink + '\n';

  if (brevoKey) {
    try {
      // klant-mail-ok[klant-drip]: onboarding-drip via Brevo; afmelding wordt gecontroleerd in verstuurDripsDagelijks_ (dripuit_)
      const resp = UrlFetchApp.fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'post', contentType: 'application/json',
        headers: { 'api-key': brevoKey },
        payload: JSON.stringify({
          sender:  { name: vanNaam, email: vanEmail },
          replyTo: { email: supportEmail, name: vanNaam },
          to:      [{ email: email, name: naam }],
          subject: drip.onderwerp,
          htmlContent: html,
          textContent: text,
          tags: ['drip', drip.vlag],
          headers: {
            'List-Unsubscribe': '<' + unsubLink + '>',
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
        }),
        muteHttpExceptions: true,
      });
      if (resp.getResponseCode() < 300) return;
      Logger.log('Brevo drip ' + drip.vlag + ' faalde HTTP ' + resp.getResponseCode());
    } catch (e) { Logger.log('Brevo drip exception: ' + e.message); }
  }
  // Fallback MailApp
  // klant-mail-ok[klant-drip]: onboarding-drip via MailApp-fallback; zelfde afmeld-gate in verstuurDripsDagelijks_
  MailApp.sendEmail({
    to: email, subject: drip.onderwerp, body: text, htmlBody: html,
    replyTo: supportEmail, name: vanNaam,
  });
}

function dripInhoud_(dag, naam, productnm) {
  const naamSafe = naam || 'daar';
  if (dag === 3) {
    return {
      preheader: 'Hoe gaat het? Tip voor je eerste factuur.',
      body:
        '<p>Drie dagen geleden activeerde je ' + escHtml_(productnm) + ' — hopelijk loopt alles soepel.</p>' +
        '<p><strong>Tip voor je eerste factuur:</strong> houd het simpel. Eén regel, juiste BTW (21% standaard, 9% voor specifieke diensten zoals catering of fysiotherapie). De PDF wordt automatisch opgemaakt — geen Word nodig.</p>' +
        '<p>Vastgelopen? Open het <strong>Boekhoudbaar</strong>-menu → <strong>Controle &amp; Export</strong> → <strong>Alles werkt-check</strong> (controleert je installatie).</p>',
      bodyTekst:
        'Drie dagen geleden activeerde je ' + productnm + ' — hopelijk loopt alles soepel.\n\n' +
        'Tip voor je eerste factuur: houd het simpel. Eén regel, juiste BTW (21% standaard, 9% specifiek). De PDF wordt automatisch opgemaakt.\n\n' +
        'Vastgelopen? Open het Boekhoudbaar-menu → Controle & Export → Alles werkt-check.',
    };
  }
  if (dag === 7) {
    return {
      preheader: 'BTW-deadline volgende week of binnen 1 maand?',
      body:
        '<p>Een week ' + escHtml_(productnm) + ' achter de rug. Goede gewoonte ingebouwd?</p>' +
        '<p><strong>BTW-aangifte:</strong> NL-ZZP\'ers doen kwartaalaangifte. Deadlines:<br>' +
        '<strong>Q1</strong>: vóór 30 april · <strong>Q2</strong>: vóór 31 juli · <strong>Q3</strong>: vóór 31 oktober · <strong>Q4</strong>: vóór 31 januari.</p>' +
        '<p>Boekhoudbaar berekent automatisch — open het <strong>Boekhoudbaar</strong>-menu en kies de <strong>BTW-aangifte</strong>; je hebt de cijfers in 30 seconden.</p>',
      bodyTekst:
        'Een week ' + productnm + ' achter de rug.\n\n' +
        'BTW-aangifte deadlines: Q1=30/4, Q2=31/7, Q3=31/10, Q4=31/1.\n' +
        'Boekhoudbaar berekent automatisch — open het Boekhoudbaar-menu en kies de BTW-aangifte.',
    };
  }
  if (dag === 14) {
    return {
      preheader: 'Je boekhouder mee laten kijken in 1 klik.',
      body:
        '<p>Twee weken ' + escHtml_(productnm) + '. Heb je al gedacht aan je accountant?</p>' +
        '<p><strong>Boekhouder mee laten kijken:</strong> in Google Sheets klik je op <strong>Delen</strong> rechtsboven, typ je het mailadres, en kies je rechten (alleen-lezen of bewerken). Geen extra licentie, geen tweede account.</p>' +
        '<p>Of: het <strong>Boekhoudbaar</strong>-menu → <strong>Controle &amp; Export → Accountantspakket exporteren</strong> maakt een map in je eigen Drive met CSV-bestanden én het XAF-auditfile — dat XAF leest je accountant in de meeste pakketten (Exact, Twinfield, AFAS) in.</p>',
      bodyTekst:
        'Twee weken ' + productnm + '.\n\n' +
        'Boekhouder mee laten kijken: klik Delen in Google Sheets en typ mailadres.\n' +
        'Of: Boekhoudbaar-menu → Controle & Export → Accountantspakket exporteren = map in je Drive met CSV + XAF-auditfile.',
    };
  }
  if (dag === 30) {
    return {
      preheader: 'Hoe is je eerste maand? — 1-min feedback maakt me blij.',
      body:
        '<p>Een maand <strong>' + escHtml_(productnm) + '</strong> achter de rug. Ik ben benieuwd hoe het is gegaan.</p>' +
        '<p>Als je 30 seconden hebt: reageer op deze mail met antwoord op één van deze:</p>' +
        '<ul><li>Wat werkt goed?</li><li>Wat zou ik moeten verbeteren?</li><li>Zou je het aanraden? (1-10)</li></ul>' +
        '<p>Echte feedback maakt het product beter voor de volgende ZZP\'er. En als ik iets specifieks voor jou kan oplossen — zeg het.</p>',
      bodyTekst:
        'Een maand ' + productnm + '. Hoe is het gegaan?\n\n' +
        '30 seconden voor feedback?\n' +
        '- Wat werkt goed?\n' +
        '- Wat zou ik moeten verbeteren?\n' +
        '- Zou je het aanraden? (1-10)\n\n' +
        'Reageer op deze mail.',
    };
  }
  return { preheader: '', body: '<p>—</p>', bodyTekst: '—' };
}

/**
 * Eenmalig installeren in editor: run installeerDripTrigger_() handmatig.
 * Maakt time-based trigger 09:00 dagelijks. Idempotent — bestaande triggers
 * voor verstuurDripsDagelijks_ worden eerst verwijderd.
 */
function installeerDripTrigger_() {
  // CYCLE-52: try/catch per trigger
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'verstuurDripsDagelijks_') {
      try { ScriptApp.deleteTrigger(t); }
      catch (err) { Logger.log('deleteTrigger drip faalde: ' + err.message); }
    }
  });
  ScriptApp.newTrigger('verstuurDripsDagelijks_')
    .timeBased().everyDays(1).atHour(9).create();
  Logger.log('Drip-trigger geïnstalleerd: 09:00 dagelijks');
}

// ─────────────────────────────────────────────
//  AFFILIATE + BOUNCE — sheet-uitbreidingen
// ─────────────────────────────────────────────
/**
 * Voegt idempotent de kolommen Verwijzer, Bouncestatus en Bouncereden toe
 * aan de Licenties-sheet. Bestaande klanten houden lege waarden.
 *
 * Wordt aangeroepen vanuit de Mollie-webhook en de Brevo-webhook zodat
 * oude installaties zelfheel-baar zijn zonder handmatige migratie.
 */
function borgExtraKolommen_(sheet) {
  if (!sheet) sheet = getLicentieSheet_();
  const lastCol = sheet.getLastColumn();
  if (lastCol === 0) return; // leeg blad — setupLicentieSheet_ zet headers
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  const verwacht = ['Verwijzer', 'Bouncestatus', 'Bouncereden', 'Licentiemail status', 'Checkouttoestemming'];
  let teVoegen = verwacht.filter(function(h) { return headers.indexOf(h) === -1; });
  if (!teVoegen.length) return;
  const start = lastCol + 1;
  sheet.getRange(1, start, 1, teVoegen.length).setValues([teVoegen])
    .setFontWeight('bold').setBackground('#0D1B4E').setFontColor('#FFFFFF');
}

/**
 * Vindt het 0-based kolomindex van een header op de Licenties-sheet.
 * Returns -1 als de kolom niet bestaat (caller moet borgExtraKolommen_ eerst aanroepen).
 */
function kolomIndex_(sheet, naam) {
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  return headers.indexOf(naam);
}

// ─────────────────────────────────────────────
//  BREVO BOUNCE-WEBHOOK
// ─────────────────────────────────────────────
/**
 * Verwerkt een Brevo Transactional Webhook event.
 *
 * Brevo POST body (JSON):
 *   { event: "hard_bounce" | "soft_bounce" | "spam" | "invalid_email" | ...,
 *     email: "klant@voorbeeld.nl", reason: "...", date: "...", ... }
 *
 * Authenticatie: query-parameter `?token=<BREVO_WEBHOOK_TOKEN>` moet
 * matchen met de ScriptProperty. Brevo ondersteunt geen native HMAC-
 * signature; een ondoorzichtige token in de URL is de officiële aanpak
 * (URL wordt alleen aan Brevo gegeven via hun dashboard, niet publiek).
 *
 * Side-effects:
 *  - hard_bounce / invalid_email / blocked → markeer email als ongeldig
 *    (Bouncestatus = 'hard') en zet Status van actieve licenties op
 *    'Bounce' zodat verdere drips niet versturen.
 *  - unsubscribed / spam → afmelding/klacht op marketing, GEEN bezorgfout:
 *    zet alleen de drip-uit-vlag. De Status (= de betaalde licentie) blijft
 *    intact — een marketing-afmelding mag het product nooit breken.
 *  - soft_bounce → noteer als 'soft' (info-only, geen Status-wijziging).
 */
function verwerkBrevoBounce_(e) {
  const props = PropertiesService.getScriptProperties();
  const verwachteToken = props.getProperty('BREVO_WEBHOOK_TOKEN');
  if (!verwachteToken) {
    Logger.log('BREVO_WEBHOOK_TOKEN niet ingesteld — webhook genegeerd');
    return;
  }
  const aangeleverd = (e && e.parameter && e.parameter.token) || '';
  if (!veiligVergelijk_(aangeleverd, verwachteToken)) {
    Logger.log('Brevo webhook: ongeldig token (eerste 4: ' +
      String(aangeleverd).substring(0, 4) + '…)');
    throw new Error('Unauthorized'); // 500 → Brevo retried, ops kan investigation doen
  }

  let payload;
  try {
    payload = JSON.parse(e.postData.contents);
  } catch (parseErr) {
    Logger.log('Brevo webhook: JSON-parse fout: ' + parseErr.message);
    return;
  }

  const event = String(payload.event || '').toLowerCase();
  const email = String(payload.email || '').trim().toLowerCase();
  const reden = String(payload.reason || payload['delivery_status'] || '').substring(0, 240);
  if (!event || !email) return;

  // 'unsubscribed' (afmelding) en 'spam' (spamklacht) zijn GEEN bezorgfouten:
  // de mailbox werkt prima, de ontvanger wil alleen geen onboarding-/marketing-
  // mail meer. Ze als hard-bounce behandelen zou Status op 'Bounce' zetten,
  // waarna valideerEndpoint_ (regel ~1016) geldig:false teruggeeft → de
  // BETAALDE licentie van die klant ligt eruit louter omdat-ie zich op marketing
  // afmeldde (of, vaker, de spamknop pakte i.p.v. de afmeldlink). Dat mag nooit.
  // Behandel het exact als de één-klik-afmeldlink: zet de drip-uit-vlag (stopt
  // de drips) en laat zowel Status als Bouncestatus ongemoeid.
  if (event === 'unsubscribed' || event === 'spam') {
    // N-M2-1 / F-SCALE-143: schrijf de drip-uit-vlag ALLEEN voor een adres dat
    // écht in de licentie-sheet staat — net als dripUitEndpoint_ (kolom [2] =
    // Email). Zonder deze existence-check kan een geflood (token-geverifieerd)
    // webhook onbegrensde dripuit_<hash>-keys maken — cleanupVerlopenOtpKeys_
    // veegt alleen otp_-keys, nooit dripuit_ → 500KB-ScriptProperties-cliff →
    // server-helft sterft voor de hele basis (de klasse die F-SCALE-143 sloot).
    let bestaatKlant = false;
    try {
      const sheet = getLicentieSheet_();
      const rows = sheet ? sheet.getDataRange().getValues() : [];
      const eCol = rows.length ? rows[0].indexOf('Email') : -1;   // robuust t.o.v. kolom-positie
      if (eCol !== -1) {
        for (let i = 1; i < rows.length; i++) {
          if (String(rows[i][eCol] || '').trim().toLowerCase() === email) { bestaatKlant = true; break; }
        }
      }
    } catch (_) {}
    if (bestaatKlant) {
      try { PropertiesService.getScriptProperties().setProperty('dripuit_' + _rlHash_(email), '1'); } catch (_) {}
    }
    Logger.log('Brevo ' + event + ' → drip-uit voor ' + email +
      (bestaatKlant ? ' (licentie ongemoeid)' : ' (genegeerd: geen klant)'));
    return;
  }

  const hardBounceEvents = ['hard_bounce', 'invalid_email', 'blocked'];
  const softBounceEvents = ['soft_bounce', 'deferred'];
  let bounceStatus = '';
  if (hardBounceEvents.indexOf(event) !== -1) bounceStatus = 'hard';
  else if (softBounceEvents.indexOf(event) !== -1) bounceStatus = 'soft';
  else return; // delivered / opened / clicked → genegeerd

  // Cache idempotency-key: zelfde event+email+timestamp niet dubbel verwerken
  const cache = CacheService.getScriptCache();
  const cacheKey = 'brevo_' + event + '_' + email + '_' +
    String(payload.date || payload.ts || '').substring(0, 32);
  if (cache.get(cacheKey) === 'done') return;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(8000)) throw new Error('Lock timeout Brevo ' + email);

  try {
    const sheet = getLicentieSheet_();
    borgExtraKolommen_(sheet);
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const emailCol  = headers.indexOf('Email');
    const bsCol     = headers.indexOf('Bouncestatus');
    const brCol     = headers.indexOf('Bouncereden');
    if (emailCol === -1 || bsCol === -1 || brCol === -1) {
      Logger.log('Brevo webhook: verwachte kolommen niet gevonden');
      return;
    }
    const data = sheet.getRange(2, 1, Math.max(0, sheet.getLastRow() - 1), sheet.getLastColumn()).getValues();
    let geraakt = 0;
    for (let i = 0; i < data.length; i++) {
      if (String(data[i][emailCol]).toLowerCase() === email) {
        const rij = i + 2; // header-rij = 1
        sheet.getRange(rij, bsCol + 1).setValue(bounceStatus);
        sheet.getRange(rij, brCol + 1).setValue(reden + ' · ' + new Date().toISOString().substring(0, 10));
        // Delivery status never changes a paid licence's entitlement.
        geraakt++;
      }
    }
    cache.put(cacheKey, 'done', 21600);
    Logger.log('Brevo bounce verwerkt: ' + event + ' voor ' + email +
      ' (' + geraakt + ' rijen geraakt)');
  } finally {
    lock.releaseLock();
  }
}

/**
 * Setup-helper: roep eenmalig handmatig aan in de editor om een token
 * te genereren en in de ScriptProperties op te slaan. Geef de URL aan
 * Brevo (dashboard → Transactional → Settings → Webhook):
 *   <WEB_APP_EXEC_URL>?token=<TOKEN>
 *
 * Belangrijk: ScriptApp.getService().getUrl() geeft vanuit de editor de
 * `/dev` URL terug — die werkt NIET voor externe webhooks (Brevo krijgt
 * dan een Google-login-redirect en faalt stil). Daarom leest deze helper
 * de echte deployment-URL uit ScriptProperty `WEB_APP_EXEC_URL`.
 *
 * Eerste setup:
 *   1. Deploy → Manage deployments → kopieer de Web app URL (eindigt op /exec)
 *   2. Project Settings → Script Properties → voeg toe:
 *        WEB_APP_EXEC_URL = https://script.google.com/macros/s/<ID>/exec
 *   3. Run deze functie → kopieer de URL uit Logs → plak in Brevo dashboard
 */
function setupBrevoWebhookToken_() {
  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty('BREVO_WEBHOOK_TOKEN');
  if (!token) {
    token = Utilities.getUuid().replace(/-/g, '');
    props.setProperty('BREVO_WEBHOOK_TOKEN', token);
  }
  const execUrl = props.getProperty('WEB_APP_EXEC_URL');
  if (!execUrl || !/\/exec$/.test(execUrl)) {
    Logger.log('::error:: WEB_APP_EXEC_URL ontbreekt of eindigt niet op /exec.');
    Logger.log('Stappen: Deploy → Manage deployments → kopieer de Web app URL ' +
      '(eindigt op /exec) → Project Settings → Script Properties → ' +
      'voeg WEB_APP_EXEC_URL toe. Daarna deze functie opnieuw runnen.');
    Logger.log('Token alvast opgeslagen: ' + token);
    return null;
  }
  const url = execUrl + '?token=' + token;
  Logger.log('Brevo webhook URL (plak in Brevo dashboard):\n' + url);
  return url;
}

// ─────────────────────────────────────────────
//  DAGELIJKSE OCHTEND-STATUSMAIL
// ─────────────────────────────────────────────
//
// Eén keer per dag stuurt deze handler een korte status-mail naar de owner
// met:  nieuwe licenties (24u), totaal actief, bounces, recente validaties
// (= signaal dat klanten daadwerkelijk de server raken), Mollie-tracking.
//
// Doel: observability zonder dashboard. Klanten merken vaak voor Sam dat
// er iets mis is — deze mail draait die situatie om.
//
// Geadresseerde:
//   - ScriptProperty OWNER_STATUS_EMAIL als die gezet is
//   - Anders: Session.getEffectiveUser() (deploy-account, meestal Sam zelf)
//
// Mail-quota: MailApp = 100/dag (consumer-account) of 1500/dag (Workspace).
// Eén mail/dag = verwaarloosbare quota-impact.

/**
 * Verzamelt status en stuurt mail. Aangeroepen door dagelijkse trigger.
 *
 * @returns {Object} { verstuurd, ontvanger, nieuw24u, totaal, bounces, recenteValidaties }
 */
/**
 * Controleert of kritieke Script Properties op de license-server gezet zijn.
 * Pure read; gebruikt door dagelijkse statusmail (voor CRIT-banner) én door
 * /exec?actie=status (voor extern monitor).
 *
 * Drempels:
 *   CRIT — zonder deze stopt provisioning of de aankoop-flow volledig
 *   WARN — zonder deze valt een non-critical-pad terug op een fallback
 *
 * Go-live blocker #7: als TEMPLATE_SS_ID per ongeluk wist tussen
 * deploys, throwt elke Mollie-webhook 500 en klant betaalt zonder mail
 * tot Sam het ziet. Nu: 1 dagelijkse mail-bovenaan + observable endpoint.
 *
 * @returns {{ok: boolean, crit: Array<string>, warn: Array<string>}}
 */
function controleerKritiekeConfig_() {
  const props = PropertiesService.getScriptProperties();
  const crit = [];
  const warn = [];

  // CRIT-niveau: zonder dit stopt de business
  if (!props.getProperty('TEMPLATE_SS_ID'))     crit.push('TEMPLATE_SS_ID');
  if (!props.getProperty('MOLLIE_API_KEY'))     crit.push('MOLLIE_API_KEY');
  if (!props.getProperty('ADMIN_WACHTWOORD'))   crit.push('ADMIN_WACHTWOORD');
  // Zonder noodsleutel is de globale login-rate-limit (20/u, geen IP-
  // partitie in GAS) een permanente self-DoS: 20 foute logins van een
  // aanvaller sluiten de eigenaar buiten zijn eigen dashboard.
  if (!props.getProperty('ADMIN_NOODSLEUTEL'))  crit.push('ADMIN_NOODSLEUTEL');

  // WARN-niveau: fallback bestaat, maar beperkt
  if (!props.getProperty('BREVO_API_KEY'))      warn.push('BREVO_API_KEY (Brevo email → MailApp fallback)');
  if (!props.getProperty('OWNER_STATUS_EMAIL')) warn.push('OWNER_STATUS_EMAIL (gebruikt effective user)');
  if (!props.getProperty('VAN_EMAIL'))          warn.push('VAN_EMAIL (gebruikt default info@boekhoudbaar.nl)');

  return { ok: crit.length === 0, crit: crit, warn: warn };
}

/**
 * F-TAX-115: 3e dinsdag van september (Prinsjesdag) van `jaar`.
 */
function _prinsjesdag_(jaar) {
  const d = new Date(jaar, 8, 1);   // 1 september
  let n = 0;
  while (n < 3) {
    if (d.getDay() === 2) n++;       // dinsdag = 2
    if (n < 3) d.setDate(d.getDate() + 1);
  }
  return d;
}

/**
 * F-TAX-115: review-herinnering voor de tarieven van het VOLGENDE jaar. Actief
 * vanaf Prinsjesdag t/m 31 dec, zolang de centrale config (BELASTING_TARIEVEN)
 * nog géén tabel voor dat jaar heeft. Zo wordt Sam elk najaar geattendeerd de
 * nieuwe tarieven/voordelen in te voeren vóór 1 januari — anders valt elke
 * klant-kopie vanaf 1-1 terug op het oude jaar (met "verouderd"-waarschuwing,
 * F-OND-024). De tarieven zijn centraal pushbaar via de BELASTING_TARIEVEN-
 * ScriptProperty (JSON) ZÓNDER code-push; idealiter ná RB-aftekening.
 */
function _tariefReviewHerinnering_(nu, props) {
  try {
    const jaar = nu.getFullYear();
    const volgendJaar = jaar + 1;
    if (nu < _prinsjesdag_(jaar)) return null;     // vóór Prinsjesdag: nog niets bekend
    let tarieven = null;
    try { tarieven = JSON.parse(props.getProperty('BELASTING_TARIEVEN') || 'null'); } catch (_) {}
    if (tarieven && tarieven[volgendJaar]) return null;   // al ingevoerd → klaar
    return {
      jaar: volgendJaar,
      tekst: 'Prinsjesdag is geweest. Zet de ' + volgendJaar + '-tarieven en ' +
        '-voordelen klaar in de centrale config (ScriptProperty BELASTING_TARIEVEN, ' +
        'JSON) — clients halen ze automatisch op, zónder code-push. Toets tegen ' +
        'belastingdienst.nl + de RB-verificatie-checklist. Zonder dit valt elke ' +
        'kopie vanaf 1-1-' + volgendJaar + ' terug op de ' + jaar + '-tarieven.',
    };
  } catch (_) { return null; }
}

function verstuurDagelijkseStatusmail_() {
  const props = PropertiesService.getScriptProperties();
  const ontvanger = props.getProperty('OWNER_STATUS_EMAIL') ||
    (function() {
      try { return Session.getEffectiveUser().getEmail() || ''; }
      catch (_) { return ''; }
    })();

  if (!ontvanger) {
    Logger.log('verstuurDagelijkseStatusmail_: geen OWNER_STATUS_EMAIL en geen effective user — overslaan.');
    return { verstuurd: false, reden: 'geen-ontvanger' };
  }

  const config = controleerKritiekeConfig_();
  const stats = verzamelStatusmailStats_();
  let html  = bouwStatusmailHtml_(stats);

  // CRIT-banner bovenaan mail: missende kritieke configuratie maakt
  // het hele product onbeschikbaar. Sam moet dit direct zien — niet
  // verstopt onderaan in een log.
  if (!config.ok) {
    const banner =
      '<div style="background:#FEE2E2;border:2px solid #DC2626;border-radius:8px;padding:16px 20px;margin-bottom:20px">' +
      '<div style="font-size:18px;font-weight:700;color:#991B1B;margin-bottom:8px">' +
      '🚨 KRITIEKE CONFIG ONTBREEKT — actie vereist</div>' +
      '<div style="font-size:14px;color:#7F1D1D;line-height:1.55">' +
      'De volgende Script Properties zijn niet gezet op de license-server. ' +
      'Zonder deze stopt provisioning of de aankoop-flow:</div>' +
      '<ul style="margin:10px 0 4px 22px;font-size:14px;color:#7F1D1D">' +
      config.crit.map(function(k) { return '<li><code>' + k + '</code></li>'; }).join('') +
      '</ul></div>';
    html = banner + html;
  }
  if (config.warn.length > 0) {
    const wb =
      '<div style="background:#FFF8E1;border:1px solid #FFECB3;border-radius:8px;padding:12px 16px;margin-bottom:20px;font-size:13px;color:#5A3F00">' +
      '<strong>ℹ️ Niet-kritieke config-warnings:</strong><ul style="margin:6px 0 0 22px">' +
      config.warn.map(function(k) { return '<li>' + k + '</li>'; }).join('') +
      '</ul></div>';
    html = wb + html;
  }

  // F-TAX-115: tarief-review-banner — na Prinsjesdag tot de volgend-jaar-tarieven
  // centraal klaarstaan. Boven de config-warnings, onder de CRIT-banner.
  const review = _tariefReviewHerinnering_(new Date(), props);
  if (review) {
    const rb =
      '<div style="background:#FEF3C7;border:2px solid #F59E0B;border-radius:8px;padding:16px 20px;margin-bottom:20px">' +
      '<div style="font-size:17px;font-weight:700;color:#92400E;margin-bottom:8px">' +
      '📋 Fiscale tarieven ' + review.jaar + ' — review vereist</div>' +
      '<div style="font-size:14px;color:#78350F;line-height:1.55">' + review.tekst + '</div></div>';
    html = rb + html;
  }

  const prefix = !config.ok ? '[CRIT] ' : (review ? '[TARIEF-REVIEW] ' : '');
  const onderwerp = prefix + '📊 Boekhoudbaar status — ' +
    Utilities.formatDate(new Date(), 'Europe/Amsterdam', 'd MMM') +
    ' · ' + stats.nieuw24u + ' nieuw, ' + stats.totaalActief + ' actief';

  try {
    // klant-mail-ok[eigenaar]: dagelijkse statusmail naar OWNER_STATUS_EMAIL
    MailApp.sendEmail({
      to: ontvanger,
      subject: onderwerp,
      htmlBody: html,
      name: 'Boekhoudbaar Status',
    });
    return Object.assign({ verstuurd: true, ontvanger: ontvanger, config: config }, stats);
  } catch (e) {
    Logger.log('verstuurDagelijkseStatusmail_ MailApp fout: ' + e.message);
    return Object.assign({ verstuurd: false, reden: e.message, config: config }, stats);
  }
}

/**
 * Verzamelt rauwe getallen uit de licentie-sheet. Pure data-extractie,
 * losgekoppeld van presentatie + mail-versturen zodat het apart testbaar is.
 *
 * @returns {{
 *   nieuw24u:           number,
 *   totaalActief:       number,
 *   totaalIngetrokken:  number,
 *   bounces:            number,
 *   recenteValidaties:  number,
 *   recenteNamen:       string[]
 * }}
 */
function verzamelStatusmailStats_() {
  let sheet;
  try { sheet = getLicentieSheet_(); }
  catch (e) {
    return {
      nieuw24u: 0, totaalActief: 0, totaalIngetrokken: 0,
      bounces: 0, recenteValidaties: 0, recenteNamen: [],
      fout: 'Sheet niet bereikbaar: ' + e.message,
    };
  }

  const data = sheet.getDataRange().getValues();
  // header-rij overslaan; lege sheet → alleen kop, 1 rij
  if (data.length <= 1) {
    return {
      nieuw24u: 0, totaalActief: 0, totaalIngetrokken: 0,
      bounces: 0, recenteValidaties: 0, recenteNamen: [],
    };
  }

  // Kolommen volgens setupLicentieSheet_:
  //   1 Sleutel, 2 Naam, 3 Email, 4 Versie, 5 Status, 6 Vervaldatum,
  //   7 Installatie-ID, 8 Aangemaakt op, 9 Mollie betaling ID,
  //   10 Laatste validatie, 11 Onboarded op
  // (1-based; in array 0-based)
  const I_NAAM        = 1;
  const I_STATUS      = 4;
  const I_AANGEMAAKT  = 7;
  const I_LAATSTE_VAL = 9;

  // Bounce-kolom is dynamisch via kolomIndex_ (0-based via headers.indexOf;
  // -1 als niet aanwezig — sheet kan ouder zijn dan borgExtraKolommen_).
  let iBounce = -1;
  try {
    const k = kolomIndex_(sheet, 'Bouncestatus');
    if (k >= 0) iBounce = k;
  } catch (_) {}

  const grens24u = Date.now() - 24 * 60 * 60 * 1000;
  let nieuw24u = 0, totaalActief = 0, totaalIngetrokken = 0;
  let bounces = 0, recenteValidaties = 0;
  const recenteNamen = [];

  for (let r = 1; r < data.length; r++) {
    const row = data[r];
    const status = String(row[I_STATUS] || '').toLowerCase();

    if (status.indexOf('actief') === 0 || status === '' || status === 'gemaakt') {
      totaalActief++;
    } else if (status.indexOf('ingetrokken') === 0 || status.indexOf('refund') >= 0) {
      totaalIngetrokken++;
    }

    const aangemaakt = row[I_AANGEMAAKT];
    if (aangemaakt instanceof Date && aangemaakt.getTime() >= grens24u) {
      nieuw24u++;
      const naam = String(row[I_NAAM] || '').trim();
      if (naam && recenteNamen.length < 10) recenteNamen.push(naam);
    }

    const laatsteVal = row[I_LAATSTE_VAL];
    if (laatsteVal instanceof Date && laatsteVal.getTime() >= grens24u) {
      recenteValidaties++;
    }

    if (iBounce >= 0) {
      const b = String(row[iBounce] || '').toLowerCase();
      if (b.indexOf('bounce') >= 0 || b.indexOf('hard') >= 0) bounces++;
    }
  }

  // P1-4-DR/SRE (criticus-rapport): identificeer klanten die actief zijn
  // maar >48u geen validatie hebben gestuurd → potentieel down/OAuth-revoke/
  // license-server-issue. Owner krijgt zo signaal vóór support-tickets.
  // Filter: actief + onboarded >7 dagen (geen nieuwe klanten die nog niet
  // gestart zijn) + laatsteVal < grens48u OR ontbreekt.
  const nuMs     = Date.now();
  const grens48u = nuMs - 48 * 60 * 60 * 1000;
  const grens7d  = nuMs - 7  * 24 * 60 * 60 * 1000;
  let stilleKlanten48u = 0;
  const stilleNamen = [];
  for (let i = 1; i < data.length; i++) {
    const status = String(data[i][I_STATUS] || '').toLowerCase();
    const aktief = (status.indexOf('actief') === 0 || status === '' || status === 'gemaakt');
    if (!aktief) continue;
    const aangemaakt = data[i][I_AANGEMAAKT];
    if (!(aangemaakt instanceof Date) || aangemaakt.getTime() > grens7d) continue;
    const lv = data[i][I_LAATSTE_VAL];
    const stil = !(lv instanceof Date) || lv.getTime() < grens48u;
    if (stil) {
      stilleKlanten48u++;
      const naam = String(data[i][I_NAAM] || '').trim();
      if (naam && stilleNamen.length < 10) stilleNamen.push(naam);
    }
  }

  return {
    nieuw24u: nieuw24u,
    totaalActief: totaalActief,
    totaalIngetrokken: totaalIngetrokken,
    bounces: bounces,
    recenteValidaties: recenteValidaties,
    recenteNamen: recenteNamen,
    stilleKlanten48u: stilleKlanten48u,
    stilleNamen: stilleNamen,
  };
}

/**
 * Bouwt HTML-body voor de status-mail. Pure stringbouw — geen side-effects,
 * trivially testbaar.
 *
 * Stats kunnen een .fout-veld bevatten als data-extractie faalde; dan wordt
 * dat als waarschuwing bovenaan getoond.
 */
function bouwStatusmailHtml_(stats) {
  const datum = Utilities.formatDate(new Date(), 'Europe/Amsterdam', 'EEEE d MMMM yyyy');
  const waarschuwing = stats.fout
    ? '<div style="background:#fee;border:1px solid #c00;padding:12px;border-radius:6px;margin:0 0 16px;color:#900">' +
      '⚠️ ' + escHtml_(stats.fout) + '</div>'
    : '';

  const namenLijst = (stats.recenteNamen && stats.recenteNamen.length)
    ? '<ul style="margin:8px 0 0;padding-left:20px;color:#5F6B7A;font-size:13px">' +
      stats.recenteNamen.map(function(n) { return '<li>' + escHtml_(n) + '</li>'; }).join('') +
      '</ul>'
    : '';

  function rij(label, waarde, extra) {
    return '<tr>' +
      '<td style="padding:8px 12px;border-bottom:1px solid #eee;color:#5F6B7A">' + escHtml_(label) + '</td>' +
      '<td style="padding:8px 12px;border-bottom:1px solid #eee;text-align:right;font-weight:600;color:#0D1B4E">' + escHtml_(String(waarde)) + '</td>' +
      '<td style="padding:8px 12px;border-bottom:1px solid #eee;color:#9ca3af;font-size:12px">' + escHtml_(extra || '') + '</td>' +
    '</tr>';
  }

  const bouncesRij = stats.bounces > 0
    ? rij('E-mail bounces', stats.bounces, 'CRM checken — bouncestatus-kolom')
    : rij('E-mail bounces', 0, 'geen');

  // P1-4-DR/SRE: stille klanten (>48u geen validatie, ingeschreven >7d)
  const stilleRij = stats.stilleKlanten48u > 0
    ? rij('🔇 Stille klanten (>48u)', stats.stilleKlanten48u, 'check: OAuth-revoke / sheet-corruptie / vakantie')
    : rij('🔇 Stille klanten (>48u)', 0, 'iedereen pingt');
  const stilleLijst = (stats.stilleNamen && stats.stilleNamen.length)
    ? '<div style="margin-top:12px;font-size:13px;color:#5F6B7A"><strong>Stille klanten (top 10):</strong>' +
      '<ul style="margin:6px 0 0;padding-left:20px;font-size:12.5px">' +
      stats.stilleNamen.map(function(n) { return '<li>' + escHtml_(n) + '</li>'; }).join('') +
      '</ul></div>'
    : '';

  return '<!DOCTYPE html><html lang="nl"><body style="font-family:-apple-system,Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#f8fafc;color:#1A1A1A">' +
    '<div style="background:#0D1B4E;padding:20px 24px;border-radius:10px 10px 0 0">' +
      '<h2 style="color:#fff;margin:0;font-size:17px;font-weight:700">Boekhoudbaar — dagelijkse status</h2>' +
      '<div style="color:#9ca3af;font-size:13px;margin-top:4px">' + escHtml_(datum) + '</div>' +
    '</div>' +
    '<div style="background:#fff;padding:20px 24px;border:1px solid #E5EAF2;border-top:none;border-radius:0 0 10px 10px">' +
      waarschuwing +
      '<table style="width:100%;border-collapse:collapse;font-size:14px">' +
        rij('Nieuwe licenties (24u)', stats.nieuw24u, 'sinds gisteren') +
        rij('Totaal actieve licenties', stats.totaalActief, '') +
        rij('Ingetrokken / refund', stats.totaalIngetrokken, 'cumulatief') +
        rij('Actieve validaties (24u)', stats.recenteValidaties, 'klant-spreadsheets die contact maakten') +
        stilleRij +
        bouncesRij +
      '</table>' +
      (namenLijst
        ? '<div style="margin-top:18px;font-size:13px;color:#0D1B4E"><strong>Nieuwe klanten:</strong>' + namenLijst + '</div>'
        : '') +
      stilleLijst +
      '<div style="margin-top:24px;font-size:12px;color:#9ca3af;border-top:1px solid #eee;padding-top:12px">' +
        'Automatische dagelijkse status. Trigger uitschakelen via Apps Script editor (verstuurDagelijkseStatusmail_).' +
      '</div>' +
    '</div>' +
  '</body></html>';
}

/**
 * Installeert dagelijkse trigger voor verstuurDagelijkseStatusmail_.
 * Idempotent: oude triggers met dezelfde handler worden eerst verwijderd.
 *
 * Eenmalig runnen vanuit de Apps Script editor.
 */
function installeerDagelijkseStatusmailTrigger_() {
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'verstuurDagelijkseStatusmail_') {
      try { ScriptApp.deleteTrigger(t); }
      catch (err) { Logger.log('deleteTrigger statusmail faalde: ' + err.message); }
    }
  });
  ScriptApp.newTrigger('verstuurDagelijkseStatusmail_')
    .timeBased().everyDays(1).atHour(7).create();
  Logger.log('Dagelijkse-statusmail-trigger geïnstalleerd: 07:00 Europe/Amsterdam');
}
