'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createGasRuntime } = require('../__helpers__/gas-runtime');
const CODE = path.resolve(__dirname, '../../licence-server/Code.gs');
const { checkHealth } = require('../../scripts/check-health-response');

function server() {
  const props = { MOLLIE_API_KEY: 'live_fixture', TEMPLATE_SS_ID: 'template', PRODUCT_PRIJS: '49.00' };
  const cache = {};
  const rows = [['Sleutel','Naam','Email','Versie','Status','Verloopt','Installatie','Aangemaakt','PaymentId']];
  let payment = { status: 'paid', mode: 'live', amount: { value: '49.00', currency: 'EUR' }, metadata: { naam: 'Klant', email: 'test@example.nl' } };
  let storageFails = false;
  const lock = { tryLock: jest.fn(() => true), releaseLock: jest.fn() };
  const fetch = jest.fn(() => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(payment) }));
  const ctx = createGasRuntime([CODE], {
    UrlFetchApp: { fetch },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: text => ({ text, setMimeType() { return this; } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k,v) => { props[k]=v; }, deleteProperty: k => { delete props[k]; } }) },
    CacheService: { getScriptCache: () => ({ get: k => cache[k] || null, put: (k,v) => { cache[k]=v; }, remove: k => { delete cache[k]; } }) },
    LockService: { getScriptLock: () => lock },
  });
  ctx.getLicentieSheet_ = () => ({
    getDataRange: () => ({ getValues: () => rows }),
    appendRow: row => rows.push(row),
    getRange: (r,c) => ({ setValue: value => { if(storageFails) throw new Error('storage offline'); rows[r-1][c-1]=value; } }),
  });
  ctx.borgExtraKolommen_ = () => {};
  ctx.stuurLicentiemail_ = jest.fn();
  ctx.schrijfAuditLog_ = jest.fn();
  return { ctx, props, cache, rows, fetch, lock, setPayment: p => { payment=p; }, payment: () => payment, failStorage: value => { storageFails=value; } };
}

describe('security: checkout and authenticated provider state', () => {
  test.each([undefined, {}, {directeLevering:true}, {directeLevering:'true',verliesHerroepingsrecht:true}])('cannot bypass checkout consent: %j', consent => {
    const {ctx, fetch} = server();
    expect(ctx.maakBetaling('Klant','test@example.nl','',consent).fout).toMatch(/toestemming/);
    expect(fetch).not.toHaveBeenCalled();
  });
  test('paid → refund despite warm paid cache; no duplicate licence', () => {
    const s = server(), e = {parameter:{id:'tr_fixture'}};
    s.ctx.verwerkMollieWebhook_(e);
    expect(s.rows).toHaveLength(2);
    s.cache.mollie_paid_tr_fixture = 'done'; // stale marker from earlier server versions
    s.setPayment({...s.payment(),amountRefunded:{value:'49.00'}});
    s.ctx.verwerkMollieWebhook_(e);
    expect(s.rows[1][4]).toBe('Ingetrokken — refund');
    expect(s.fetch).toHaveBeenCalledTimes(2);
    expect(s.rows).toHaveLength(2);
  });
  test('failed revocation throws and subsequent retry succeeds', () => {
    const s=server(), e={parameter:{id:'tr_fixture'}};
    s.ctx.verwerkMollieWebhook_(e);
    s.setPayment({...s.payment(),amountChargedBack:{value:'49.00'}});
    s.failStorage(true);
    expect(() => s.ctx.verwerkMollieWebhook_(e)).toThrow('storage offline');
    s.failStorage(false);s.ctx.verwerkMollieWebhook_(e);
    expect(s.rows[1][4]).toBe('Ingetrokken — chargeback');
    expect(s.lock.releaseLock).toHaveBeenCalledTimes(3);
  });
  test.each(['NaN','Infinity','-1',''])('invalid payment amount %s cannot create licence', value => {
    const s=server();s.setPayment({...s.payment(),amount:{value,currency:'EUR'}});
    s.ctx.verwerkMollieWebhook_({parameter:{id:'tr_fixture'}});
    expect(s.rows).toHaveLength(1);
  });
  test('payment ID cannot inject URL path or query', () => {
    const s=server();s.ctx.verwerkMollieWebhook_({parameter:{id:'tr_x/../../refunds?x=1'}});
    expect(s.fetch).not.toHaveBeenCalled();
  });
  test('failed first delivery retries after restart without issuing another licence', () => {
    const s=server(), e={parameter:{id:'tr_fixture'}};
    s.ctx.stuurLicentiemail_.mockImplementationOnce(()=>{throw new Error('mail offline');});
    expect(()=>s.ctx.verwerkMollieWebhook_(e)).toThrow('mail offline');
    expect(s.rows).toHaveLength(2);expect(s.rows[1][14]).toBe('pending');
    s.ctx.verwerkMollieWebhook_(e);
    expect(s.rows).toHaveLength(2);expect(s.rows[1][14]).toBe('aangeboden');
    s.ctx.verwerkMollieWebhook_(e);
    expect(s.ctx.stuurLicentiemail_).toHaveBeenCalledTimes(2);
  });
  test('storage failure after mail keeps pending and retries the same licence', () => {
    const s=server(), e={parameter:{id:'tr_fixture'}};
    s.ctx.stuurLicentiemail_.mockImplementationOnce(()=>s.failStorage(true));
    expect(()=>s.ctx.verwerkMollieWebhook_(e)).toThrow('storage offline');
    expect(s.rows).toHaveLength(2);
    expect(s.rows[1][14]).toBe('pending');
    const key=s.rows[1][0];
    s.failStorage(false);
    s.ctx.verwerkMollieWebhook_(e);
    expect(s.rows).toHaveLength(2);
    expect(s.rows[1][0]).toBe(key);
    expect(s.rows[1][14]).toBe('aangeboden');
    expect(s.ctx.stuurLicentiemail_).toHaveBeenCalledTimes(2);
    s.ctx.verwerkMollieWebhook_(e);
    expect(s.ctx.stuurLicentiemail_).toHaveBeenCalledTimes(2);
    expect(s.lock.releaseLock).toHaveBeenCalledTimes(3);
  });
  test('expired drip sequence never restarts after sent keys are cleaned', () => {
    const s=server();
    s.rows.push(['KEY','Klant','test@example.nl','','Actief','','',new Date(Date.now()-100*86400000)]);
    s.ctx.getLicentieSheet_=()=>({getLastRow:()=>s.rows.length,getDataRange:()=>({getValues:()=>s.rows})});
    s.ctx.verstuurDripMail_=jest.fn();s.ctx.cleanupVerlopenOtpKeys_=()=>{};s.ctx._verwijderDripKeys_=()=>0;
    for(let i=0;i<3;i++)s.ctx.verstuurDripsDagelijks_();
    expect(s.ctx.verstuurDripMail_).not.toHaveBeenCalled();
    s.rows[1][7]=new Date(Date.now()-3*86400000);s.ctx.verstuurDripsDagelijks_();
    expect(s.ctx.verstuurDripMail_).toHaveBeenCalledTimes(1);
  });
  test('health does not read or expose the customer table', () => {
    const s=server();s.props.LICENTIE_SHEET_ID='fixture';s.ctx.SpreadsheetApp.openById=jest.fn();
    s.ctx.healthEndpoint_();expect(s.ctx.SpreadsheetApp.openById).not.toHaveBeenCalled();
  });
  test('unrecognized telemetry key cannot write', () => {
    const s=server();s.ctx.jsonResp_=data=>data;s.ctx.SpreadsheetApp.openById=jest.fn();
    expect(s.ctx.telemetryEndpoint_({parameter:{sleutel:'FAKE',code:'x'}}).ok).toBe(false);
    expect(s.ctx.SpreadsheetApp.openById).not.toHaveBeenCalled();
  });
  test('failed telemetry is retryable and formula payload is stored as text', () => {
    const s=server();s.rows.push(['KEY']);s.ctx.jsonResp_=data=>data;
    const input={parameter:{sleutel:'KEY',code:'oops',bericht:'=IMPORTXML(1)',versie:'=1+1'}};
    expect(s.ctx.telemetryEndpoint_(input).ok).toBe(false);
    const append=jest.fn();const sheet={getDataRange:()=>({getValues:()=>s.rows}),getParent:()=>({getId:()=> 'db'})};
    s.ctx.getLicentieSheet_=()=>sheet;
    s.ctx.SpreadsheetApp.openById=()=>({getSheetByName:()=>({appendRow:append,getLastRow:()=>2})});
    expect(s.ctx.telemetryEndpoint_(input).ok).toBe(true);
    expect(append.mock.calls[0][0][3]).toBe("'=IMPORTXML(1)");
    expect(append.mock.calls[0][0][4]).toBe("'=1+1");
  });
  test.each(['adminData','adminZetConfig','adminZetTestModus','adminKlantActie','adminMaakTestLicentie','adminSetupActie','adminObservability'])('admin RPC %s rejects invalid session', name => {
    const s=server();
    const adminSource=fs.readFileSync(path.resolve(__dirname,'../../licence-server/AdminDashboard.gs'),'utf8');
    vm.runInContext(adminSource,s.ctx);
    expect(s.ctx[name]('invalid-token','x','x').ok).toBe(false);
  });
  test('public RPC surface excludes setup, manual licences and mail credentials', () => {
    const src=fs.readFileSync(CODE,'utf8');
    const publicFns=[...src.matchAll(/^function (\w+)\(/gm)].map(m=>m[1]).filter(n=>!n.endsWith('_'));
    // betaal/toonFout are inside the generated HTML, not server-side handlers.
    expect(publicFns.sort()).toEqual(['betaal','doGet','doPost','maakBetaling','toonFout'].sort());
  });
  test.each(['activeerOtpEndpoint_','verwijderEndpoint_'])('%s serializes verification and releases lock on error', name => {
    const s=server();s.ctx[name+'ZonderLock_']=jest.fn(() => { throw new Error('fixture'); });
    expect(() => s.ctx[name]({parameter:{}})).toThrow('fixture');
    expect(s.lock.tryLock).toHaveBeenCalled();
    expect(s.lock.releaseLock).toHaveBeenCalledTimes(1);
  });
});

describe('security: uploads and recursive input', () => {
  function booking() {
    const ctx=createGasRuntime(['BoekingEngine.gs']);
    ctx.Utilities.base64Decode=s=>Array.from(Buffer.from(s,'base64'));
    return ctx;
  }
  test.each([
    ['image/jpeg',[255,216,255,224]], ['image/png',[137,80,78,71,13,10,26,10]],
    ['application/pdf',[37,80,68,70,45,49]], ['image/webp',[82,73,70,70,0,0,0,0,87,69,66,80]],
  ])('allows supported %s signature', (mime,bytes) => {
    expect(booking().valideerBonUpload_(Buffer.from(bytes).toString('base64'),mime).mime).toBe(mime);
  });
  test.each(['image/svg+xml','text/html','application/javascript','__proto__'])('rejects active content %s', mime => {
    expect(()=>booking().valideerBonUpload_('PHNjcmlwdD4=',mime)).toThrow();
  });
  test('forged image, malformed encoding and oversized body are rejected',()=>{
    const c=booking();
    for(const input of [Buffer.from('<script>alert(1)</script>').toString('base64'),'invalid!','A'.repeat(13981020)]) {
      expect(()=>c.valideerBonUpload_(input,'image/png')).toThrow();
    }
  });
  test('invalid upload does not create Drive file or make paid AI call',()=>{
    const c=booking();c.getOfMaakLosseMap_=jest.fn();c.ontsleutelString_=()=> 'fixture-key';
    c.UrlFetchApp.fetch=jest.fn();
    expect(c._slaBonoOp_('PHNjcmlwdD4=','image/png','fake')).toBeNull();
    expect(c.scanDocumentMetAI('PHNjcmlwdD4=','image/png').fout).toBeTruthy();
    expect(c.getOfMaakLosseMap_).not.toHaveBeenCalled();expect(c.UrlFetchApp.fetch).not.toHaveBeenCalled();
  });
  test.each(['__proto__','constructor','prototype'])('rejects prototype key %s',key=>{
    const c=booking();expect(()=>c.saniteerObject_(JSON.parse('{"'+key+'":{"polluted":true}}'))).toThrow();
    expect({}.polluted).toBeUndefined();
  });
  test('over-depth payload cannot escape sanitization',()=>{
    let input='=IMPORTXML("https://example.invalid","//x")';for(let i=0;i<8;i++)input={child:input};
    expect(()=>booking().saniteerObject_(input)).toThrow(/diep/);
  });
});

describe('security: health gate',()=>{
  test.each([{}, {status:'crit',config:{ok:false}}, {status:'ok'}, {ok:true}, {status:'ok',config:{ok:'true'}}])('rejects %j',value=>expect(checkHealth(value)).toBe(false));
  test('requires explicit healthy status and config',()=>expect(checkHealth({status:'ok',config:{ok:true}})).toBe(true));
});

describe('security: bounded subscription API',()=>{
  function subscribe(body, options={}) {
    const timeout=jest.fn(()=>AbortSignal.abort());
    const fetch=jest.fn(async url=>{if(options.timeoutAt && url.includes(options.timeoutAt)) throw new Error('timeout'); return url.includes('siteverify') ? {ok:true,json:async()=>({success:!options.botFailure,hostname:options.hostname||'www.boekhoudbaar.nl',action:options.action||'gratis-sheet'})} : {ok:true,status:201};});
    const sandbox={AbortSignal:{timeout},Response,TextDecoder,Uint8Array,URL,URLSearchParams,console:{error:jest.fn()},fetch};
    const source=fs.readFileSync(path.resolve(__dirname,'../../website/functions/api/subscribe.js'),'utf8').replace(/export /g,'');
    vm.createContext(sandbox);vm.runInContext(source,sandbox);
    const env={BREVO_API_KEY:'fixture',TURNSTILE_SECRET_KEY:'fixture-secret'};
    if(options.noKey)delete env.BREVO_API_KEY;
    const request=new Request('https://www.boekhoudbaar.nl/api/subscribe',{method:'POST',headers:{origin:options.origin||'https://www.boekhoudbaar.nl','CF-Connecting-IP':'192.0.2.1','content-type':'application/json'},body:JSON.stringify(body)});
    return {result:sandbox.onRequestPost({request,env}),fetch,timeout};
  }
  test.each([null,[],{}, {email:'test@example.nl'}, {email:'test@example.nl',toestemming:'true'}])('invalid body/consent %j fails',async body=>{
    const s=subscribe(body);expect((await s.result).status).toBe(400);expect(s.fetch).not.toHaveBeenCalled();
  });
  test('missing configuration cannot falsely report success',async()=>expect((await subscribe({}, {noKey:true}).result).status).toBe(503));
  test('cross-origin subscription is rejected',async()=>expect((await subscribe({}, {origin:'https://evil.invalid'}).result).status).toBe(403));
  test.each([{botFailure:true},{hostname:'evil.invalid'},{action:'other-form'}])('failed or unrelated challenge cannot reach mail provider: %j',async options=>{const s=subscribe({email:'test@example.nl',toestemming:true,'cf-turnstile-response':'fixture-token'},options);expect((await s.result).status).toBe(403);expect(s.fetch.mock.calls.some(call=>call[0].includes('brevo'))).toBe(false);});
  test.each([['siteverify',503],['brevo',502]])('provider timeout %s fails closed',async(timeoutAt,status)=>{
    const s=subscribe({email:'test@example.nl',toestemming:true,'cf-turnstile-response':'fixture-token'},{timeoutAt});
    expect((await s.result).status).toBe(status);
    expect(s.timeout.mock.calls.every(call=>call[0]===10000)).toBe(true);
    expect(s.fetch.mock.calls.every(call=>call[1].signal.aborted)).toBe(true);
    if(timeoutAt==='siteverify')expect(s.fetch).toHaveBeenCalledTimes(1);
  });
  test('large streamed payload is bounded',async()=>expect((await subscribe({x:'x'.repeat(5000)}).result).status).toBe(413));
  test('separate marketing consent, no resubscription of existing contact',async()=>{
    const s=subscribe({email:'test@example.nl',toestemming:true,'cf-turnstile-response':'fixture-token'});expect((await s.result).status).toBe(200);
    const payload=JSON.parse(s.fetch.mock.calls.find(call=>call[0].includes('brevo'))[1].body);
    expect(payload.updateEnabled).toBe(false);expect(payload.attributes.MARKETING_TOESTEMMING).toBe(false);expect(payload.listIds).toBeUndefined();
  });
});


describe('security: signup verification feedback',()=>{
  async function bootstrap(failure=false, hangScript=false){
    const status={textContent:''}, button={disabled:true};
    let widget, script;
    const form={querySelector:()=>button,addEventListener:jest.fn()};
    const document={getElementById:id=>id==='signup-form'?form:id==='form-status'?status:{textContent:'loading'},createElement:()=>({}),head:{appendChild:s=>{script=s;}}};
    const timeout=jest.fn(()=>({deadline:true}));
    const fetch=jest.fn(async()=>{if(failure)throw new Error('timeout');return {ok:true,json:async()=>({siteKey:'fixture'})};});
    const window={turnstile:{render:(selector,options)=>{widget=options;}}};
    const source=fs.readFileSync(path.resolve(__dirname,'../../website/gratis/index.html'),'utf8').match(/<script>\s*\(function\(\)\{[\s\S]*?<\/script>/)[0].replace(/^<script>|<\/script>$/g,'');
    let expire;
    const setTimeout=jest.fn(callback=>{expire=callback;return 1;});
    const clearTimeout=jest.fn();
    vm.runInNewContext(source,{document,window,fetch,AbortSignal:{timeout},setTimeout,clearTimeout});
    for(let i=0;i<8;i++)await Promise.resolve();
    if(script && !hangScript)script.onload();
    return {status,button,widget,fetch,timeout,expire,script,setTimeout,clearTimeout};
  }
  test('stalled script reports recovery and ignores late load',async()=>{
    const s=await bootstrap(false,true);expect(s.setTimeout).toHaveBeenCalledWith(expect.any(Function),10000);s.expire();expect(s.status.textContent).toContain('duurt te lang');expect(s.button.disabled).toBe(true);s.script.onload();expect(s.clearTimeout).toHaveBeenCalledWith(1);expect(s.button.disabled).toBe(true);
  });
  test('script load failure cancels timer and explains unavailability',async()=>{
    const s=await bootstrap(false,true);s.script.onerror();expect(s.clearTimeout).toHaveBeenCalledWith(1);expect(s.status.textContent).toContain('niet beschikbaar');expect(s.button.disabled).toBe(true);
  });
  test('config timeout reports failure and keeps submission disabled',async()=>{
    const s=await bootstrap(true);expect(s.timeout).toHaveBeenCalledWith(10000);expect(s.fetch.mock.calls[0][1].signal).toEqual({deadline:true});expect(s.status.textContent).toContain('tijdelijk niet beschikbaar');expect(s.button.disabled).toBe(true);
  });
  test.each(['error-callback','expired-callback'])('%s explains recovery and requires fresh verification',async event=>{
    const s=await bootstrap();s.widget.callback();expect(s.button.disabled).toBe(false);s.widget[event]();expect(s.button.disabled).toBe(true);expect(s.status.textContent).not.toBe('');s.widget.callback();expect(s.status.textContent).toBe('');expect(s.button.disabled).toBe(false);
  });
});
