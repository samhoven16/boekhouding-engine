# Beveiliging en klantrechten — herstelregister

Datum: 2 december 2026. Basis: GitHub `main` op `a581bb0f9a08aef1eab59351c82b252ba4e8af3d`, tree `0d57a86bc6bfa5f04d643e1bc6dbcb94a1619baf`. De twee recentere upstreamwijzigingen aan health-monitor en versiegegevens zijn ongewijzigd meegenomen. De lokale beginsnapshot is op identieke Git-tree gecontroleerd. Oudere lokale werkmappen en bestaande wijzigingen zijn niet aangepast. De screenshots zijn een controlelijst, geen bewijs dat hun aanvallen of boetebedragen op Boekhoudbaar van toepassing zijn.

## Gewijzigd

- Vier beheerhulpfuncties eindigen nu op `_` en zijn daardoor niet publiek aanroepbaar via `google.script.run`. Interne aanroepen, het dashboard en de handleiding zijn aangepast. De echte admin-RPC's behouden hun sessiecontrole; de nieuwe tests proberen ze allemaal zonder geldige sessie.
- Checkout vereist beide expliciete booleans op de server, vóór cache- of providergebruik. Mollie-metadata bevat tijdstip en tekstversie. Het bewijs wordt bij de licentie opgeslagen en in de eerste bevestigingsmail opgenomen. Oude betalingen krijgen geen achteraf verzonnen toestemming.
- Webhook haalt iedere keer de actuele status op bij Mollie, ook als een oudere server een `mollie_paid_`-cachemarker heeft achtergelaten. Ongeldige IDs, niet-eindige bedragen, verkeerde valuta en te lage bedragen kunnen geen licentie opleveren. Opslagfouten bij intrekking blijven zichtbaar en herstelbaar.
- Nieuwe orders krijgen een duurzame leverstatus `pending`; een mislukte verzending kan met dezelfde sleutel opnieuw worden geprobeerd. `aangeboden` betekent provideracceptatie, geen inboxaflevering. Een crash tussen verzending en statusopslag kan nog een dubbele mail veroorzaken. Een licentie wordt niet opnieuw uitgegeven. Historische rijen zonder marker worden niet automatisch opnieuw gemaild; oude ongeleverde orders vragen reconciliatie.
- OTP-verificatie en verbruik bij activatie en verwijdering lopen onder dezelfde scriptlock. Parallelle aanroepen kunnen niet tegelijkertijd dezelfde code gebruiken.
- Uploads naar Drive en Gemini accepteren alleen JPG, PNG, WebP en PDF met overeenkomstige bestandskenmerken, geldige base64 en maximaal 10 MB. Dit is geen malware- of volledige bestandsparser. Bestanden blijven in klant-Drive; er is geen nieuwe publieke bucket gemaakt.
- Geneste invoer weigert prototypevelden en stopt met een fout boven de dieptelimiet. Daarvoor werd te diep geneste invoer ongesaneerd doorgelaten. Klanttekst in nieuwe licentierijen en telemetrie wordt als tekst opgeslagen, niet als spreadsheetformule. Extra HTML-escaping beschermt klantnaam en productnaam in de geraakte templates.
- Een bounce verandert bezorgstatus, niet het betaalde gebruiksrecht. Drips slaan hard gebouncete adressen over. Een verlopen onboardingreeks herstart niet na het opruimen van verzendvlaggen.
- Telemetrie vereist een bekende licentie, meldt schrijffouten en verwijdert bij een fout de throttlingmarker zodat herstel mogelijk is. Health leest en publiceert geen klantentelling meer.
- Inschrijvingen hebben een begrensde body van 4 KB, servercontrole op toestemming, herkomstcontrole en servervalidatie van Turnstile inclusief hostname en formulieractie. Geen sleutels of volledige providerfouten in logs. Ontbrekende sleutels leveren 503 op. Een bestaande contactregistratie wordt niet stilzwijgend overschreven of opnieuw aangemeld; tips hebben een aparte keuze.
- Checkoutreturn bevat geen e-mailadres meer. Checkout toont btw en links naar voorwaarden, privacy en terugbetaling. De geraakte juridische teksten beschrijven downloaden/activeren, voorafgaande instemming, erkenning en bevestiging consequent. Afgesloten ODR-verwijzingen zijn vervangen door informatie over geschilleninstanties, zonder aansluiting te claimen.
- Absolute uitspraken over Googles niet-geverifieerde-appwaarschuwing en de checkoutdatastroom zijn gecorrigeerd. De privacyverklaring beschrijft toestemming, betaalreferenties, optionele Gemini-verwerking en Turnstile. De API-keydialoog belooft geen onzichtbare of sterke versleuteling meer: de bestaande XOR-opslag is obfuscatie; iemand met scriptbewerkrechten kan de sleutel benaderen.
- Deploy-health vereist werkelijk `status === 'ok'` én `config.ok === true`. Ongeldige JSON, kritieke configuratie en een ontbrekende health-URL laten de controle falen. Het releasehulpscript schakelt TLS-controle niet meer uit.
- `SECURITY.md` bevat een werkelijk meldkanaal in plaats van fictieve versies. Nieuwe CI-controles zoeken beperkte credentialpatronen in bron/history en voeren `npm audit --audit-level=high` uit. De scanner pretendeert geen volledige secret-detectie.

## Verificatie

**290 suites en 3.389 tests geslaagd** op de uiteindelijke code; **58 nieuwe gerichte beveiligingsscenario’s**. ESLint op de gewijzigde GAS-bestanden: 0 fouten, 16 waarschuwingen. Truth-check: geen ontbrekende handlers; diff-check schoon. Nieuwe regressies staan in `tests/unit/security-hardening.test.js`; de volledige bestaande suite is opnieuw uitgevoerd. Apps Script, mail, betaalprovider en Cloudflare zijn daarbij gemockt. Dat bewijst codegedrag, geen live TLS, daadwerkelijke aflevering, providerconfiguratie of juridische vrijwaring.

`npm audit` kon lokaal geen actuele advisories ophalen: DNS voor `registry.npmjs.org` is niet beschikbaar. De nieuwe GitHub-workflow moet die controle uitvoeren. Geen dependencies gewijzigd op basis van een onbewezen advisoriesresultaat. De beperkte bronscan en historyscan vonden geen matches; er is daarom geen historie herschreven of sleutel als 'geroteerd' aangemerkt.

## Controlelijst uit de screenshots

| Punten | Resultaat / grens |
|---|---|
| Script in gebruikersnaam; escaping; template-injectie | Geraakte HTML ge-escaped; geneste invoer en spreadsheetformules gehard. Dit bewijst niet dat ieder HTML-pad XSS-vrij is. |
| URL-ID veranderen; recordtoegang; server-auth; /admin; admin bij registratie; veldmanipulatie | Admin-RPC's vereisen sessie; vier onbeschermde helpers privé gemaakt. Licenties blijven sleutel- en installatiegebonden. Geen openbare rolregistratie aanwezig. |
| API-key in browser; env in Git; Git-secrets | Serverkeys blijven server-side; patrooncontrole in code/history toegevoegd. Historische rotatie is alleen nodig na een bevestigde vondst. |
| AI-regels negeren / prompt injection | Bestaande extractieprompt en beperkte outputvalidatie behouden; AI-output blijft een voorstel. Uploadcontrole toegevoegd. Geen garantie tegen alle modelmanipulatie. |
| Prijs wijzigen; nepbetaling; negatieve aantallen; honderdmaal verzilveren | Server bepaalt prijs en korting; Mollie bevestigt betaalstatus/mode/bedrag; één licentie per betaal-ID. Refunds en verzending worden apart herhaald. Geen coupon- of winkelmand-API aangetroffen. |
| Inlogcode raden; 2FA-replay; timing attacks; willekeurige tokens | Bestaande poginglimieten, verloop, UUID's en vergelijkingshelper; activatie/verwijdering nu geserialiseerd. Google beheert gebruikerswachtwoorden; geen eigen klantenwachtwoorddatabase. UUID-API is niet door deze wijziging cryptografisch gecertificeerd. |
| Supabase-tabellen; RLS; views die RLS omzeilen | Geen Supabase/Postgres-backend aangetroffen in deze versie; geen schijnmigratie toegevoegd. |
| Upload die geen afbeelding is; publieke buckets | Bestandstype, omvang en kenmerken gecontroleerd; PDF is bewust toegestaan. Drive- en mastertemplate-deelrechten moeten live worden nagezien. |
| HTTP/2 Rapid Reset; request smuggling; cache poisoning; IP-spoofing | Infrastructuur bij Google/Cloudflare; niet lokaal gepentest. De inschrijfroute vertrouwt niet op X-Forwarded-For. Live edge-regels, origins en providerbescherming blijven te controleren. |
| 52-tekennaam; Unicode-identiteiten; ReDoS | Checkout heeft bestaande bovengrenzen; uploads en inschrijfbodies nu ook begrensd. Er is geen nieuw gebruikersnaamauthsysteem. Geen volledige regex- of Unicode-audit geclaimd. |
| SAML; nOAuth; GraphQL aliases; JWT algorithm confusion | Geen dergelijke lokale implementaties aangetroffen. Google-identityconfiguratie is niet met een productietest vrijgegeven. |
| Padding oracle; XXE; WebSocket hijacking | Geen lokale CBC-decryptie, server-XML-parser met externe entities of WebSocketdienst aangetroffen. Een volledige cryptografische audit is niet uitgevoerd. |
| Privacy-, voorwaarden-, refund- en cookiebeleid | Bestaande pagina's blijven bestaan; concrete tegenstrijdigheden en datastromen gecorrigeerd. Juridische eindbeoordeling en actuele wettelijke volledigheid blijven open. |
| Cookieconsent; formulierconsent; dataminimalisatie; SDK's | Bestaande opt-inbanner behouden; aparte tipskeuze, serverbewijs en Turnstile-transparantie toegevoegd. Externe dienstconfiguratie en DPA's blijven te controleren. |
| Dark patterns; verborgen kosten; nepbeoordelingen; ongefundeerde claims | Prijs/btw en beleidslinks in checkout; concrete absolute veiligheidsclaims verwijderd. Geen nieuwe testimonials of statistieken verzonnen. Alle marketingvergelijkingen en fiscale beloften zijn niet onafhankelijk gevalideerd. |
| Alt-tekst; contrast; toetsenbord | Alle huidige statische HTML-img-elementen hebben een alt-attribuut. Geen volledige contrast-, screenreader- of toetsenbordtest uitgevoerd; lege alt is niet automatisch inhoudelijk correct. |
| Bedrijfsgegevens; kinderdata; licenties fonts/afbeeldingen | Bestaande KvK/btwgegevens niet opnieuw als echt gevalideerd gepresenteerd. Volledig adres, assetrechten en leveranciersafspraken moeten door eigenaar worden bevestigd. Product richt zich op zakelijke administratie; geen generieke kinderregistratie toegevoegd. |
| Unsubscribe; opzegging; proefherinnering | Bestaande dripafmelding behouden, bounce trekt geen recht in, aparte tipskeuze. Product heeft een eenmalige prijs; geen fictieve abonnements- of trialflow toegevoegd. Brevo-campagnes moeten consent en afmelding respecteren. |
| Dataverwijdering; uploads verwijderen; bewaartermijnen | Bestaande OTP-verwijdering geserialiseerd. Geen vernietiging van klantadministraties uitgevoerd. Volledige afhandeling over Brevo/Mollie/logs/back-ups en bewaartermijnen is nog niet operationeel bewezen. |
| Self-harm-respons | Geen mentale-zorgchatbot of bijbehorende interface aangetroffen; geen ongerelateerde crisisflow aan boekhoudsoftware toegevoegd. |
| Security headers; HTTPS; encryptie; dependency scan | Bestaande statische headers behouden en aangevuld voor Turnstile. TLS-bypass verwijderd, CI-audit toegevoegd. Google/Cloudflare HTTPS en encryptie-at-rest niet live gecertificeerd. XOR blijft geen sterke applicatie-encryptie. |

## Nog nodig vóór publicatie

1. Configureer **TURNSTILE_SITE_KEY** en **TURNSTILE_SECRET_KEY** in Cloudflare Pages en bind de widget aan de bedoelde hostnames. De sitekey is publiek; de secret mag alleen server-side staan. De eerdere gedachte aan een Workers-rate-limitbinding is bewust niet geïmplementeerd: Pages ondersteunt niet alle Workers-bindings. Stel een ondersteunde edge-regel in voor `/api/subscribe` en verifieer de effectieve limiet. Zonder Turnstile-configuratie blijft inschrijven uit met een zichtbare melding.
2. Maak in Brevo de gebruikte attributen aan: `MARKETING_TOESTEMMING` als boolean en `TOESTEMMING_VERSIE` als tekst, naast de bestaande `VOORNAAM`, `BRON` en `INGESCHREVEN_OP`. Zorg dat sheetlevering op de aanvraag werkt zonder marketingopt-in, en dat tips alleen bij expliciete toestemming worden verstuurd. Verifieer afmeldingen en voorkom dat bestaande contacten via een externe automation opnieuw worden ingeschreven. Deze backendconfiguratie is niet via repo-code te bewijzen.
3. Laat de CI-advisoryscan slagen en voer een gecontroleerde live klantketen uit: toestemming → testbetaling → één licentie → mail → activatie → refund → intrekking. Verifieer daarbij de nieuwe sheetkolommen en het gedrag wanneer mail of opslag faalt. Geen echte betaling, klantmail, deletion of deployment is in deze taak uitgevoerd.
4. Rond de open controles in bovenstaande tabel af: edgebescherming, Drive-deelrechten, wettelijke informatie inclusief de online herroepingsfunctie waar vereist, volledig bedrijfsadres, leverancierscontracten/assetrechten, bewaartermijnen/verwijdering en browsertoegankelijkheid. Dit document verklaart Boekhoudbaar niet volledig AVG-conform of beveiligingsgecertificeerd.

## Primaire referenties

- Google over privéfuncties in Apps Script: https://developers.google.com/apps-script/guides/html/communication
- Google over OAuth-verificatie: https://developers.google.com/apps-script/guides/client-verification
- Cloudflare Pages-bindings: https://developers.cloudflare.com/pages/functions/bindings/
- Turnstile servervalidatie: https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
- ACM over schriftelijke bevestiging: https://www.acm.nl/nl/verkoop-aan-consumenten/de-koop-sluiten/schriftelijk-bevestigen
- Europese Commissie over digitale inhoud en herroeping: https://eur-lex.europa.eu/legal-content/NL/TXT/?uri=CELEX%3A52021XC1229%2804%29
- Gesloten ODR-platform: https://consumer-redress.ec.europa.eu/site-relocation_en
