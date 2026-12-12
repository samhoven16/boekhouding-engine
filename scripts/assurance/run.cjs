'use strict';
// Independent release gate: execute actual GAS source in an isolated Node VM.
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..', '..');
const source = name => fs.readFileSync(path.join(root,'src',name),'utf8');
const utils = source('Utils.gs'), bookings = source('Boekingen.gs');
const report = {schema:1, commit:process.env.GITHUB_SHA || null, sourceHashes:{}, checks:[]};
for (const [name, data] of Object.entries({'Utils.gs':utils,'Boekingen.gs':bookings})) report.sourceHashes[name]=crypto.createHash('sha256').update(data).digest('hex');
function check(id, fn) {
  try { const result=fn(); report.checks.push({id,status:result.failed?'FAIL':'PASS',...result}); }
  catch(e) { report.checks.push({id,status:'ERROR',message:String(e.message)}); }
}
function sweep(cases, actual, expected) {
  let total=0, failed=0; const examples=[];
  for(const input of cases) {
    total++; const a=actual(input), e=expected(input);
    if(a!==e) { failed++; if(examples.length<10) examples.push({input,actual:String(a),expected:String(e)}); }
  }
  assert(total>0,'empty test set');
  return {total,failed,examples};
}
function* range(lo,hi) { for(let i=lo;i<=hi;i++) yield i; }
function halfUp(n,d) { return n<0n ? -halfUp(-n,d) : (n+d/2n)/d; }
const ctx=vm.createContext({});
vm.runInContext(utils,ctx,{filename:'Utils.gs',timeout:2000});
check('MONEY-001',()=>sweep(range(-100000,100000),i=>ctx.rondBedrag_((i/1000).toFixed(3)),i=>Number(halfUp(BigInt(i),10n))/100));
function* vatCases(){for(const i of range(-10000,10000))for(const rate of [0,9,21])yield [i,rate];}
check('MONEY-002',()=>sweep(vatCases(),([i,r])=>ctx.rondTariefCent_(i/100,r/100),([i,r])=>Number(halfUp(BigInt(i)*BigInt(r),100n))/100));
// Explicit decimal-string boundary vectors: expected values are fixed independently
// of the implementation under test (including signed ties and exponent notation).
const roundingVectors = [
  ['1.005',1.01], ['-1.005',-1.01], ['2.675',2.68], ['-2.675',-2.68],
  ['0.005',0.01], ['-0.005',-0.01], ['1.0049',1.00], ['-1.0049',-1.00],
  ['1.015',1.02], ['-1.015',-1.02], ['1.005e0',1.01], ['1.005e1',10.05],
  ['5e-3',0.01], ['-5e-3',-0.01], ['4.9e-3',0.00], ['-4.9e-3',0.00]
];
check('MONEY-003',()=>sweep(roundingVectors,([input])=>ctx.rondBedrag_(input),([,expected])=>expected));
check('LEDGER-001',()=>{
 const examples=[]; let failed=0,total=0;
 for(const fault of ['none','debit','credit','rollback']){
  const rows=[], balances={A:0,B:0}; let calls=0;
  const sheet={
   appendRow:r=>rows.push(Array.from(r)),
   getLastRow:()=>rows.length,
   getRange:(r,c)=>({
    setValue:v=>{rows[r-1][c-1]=v;},
    createTextFinder:value=>({
     matchEntireCell:()=>({
      findNext:()=>{
       const index=rows.findIndex(row=>String(row[0])===String(value));
       return index<0?null:{getRow:()=>index+1};
      }
     })
    })
   })
  };
  const ss={getSheetByName:()=>sheet};
  // Model only the Apps Script property store needed by the real period-lock reader.
  // Each scenario gets isolated in-memory state; no external services or customer data.
  const scriptProperties = new Map();
  const properties = {
    getProperty:key => scriptProperties.has(key) ? scriptProperties.get(key) : null,
    setProperty:(key,value) => { scriptProperties.set(key,String(value)); return properties; },
    deleteProperty:key => { scriptProperties.delete(key); return properties; }
  };
  const alerts=[];
  const c=vm.createContext({SHEETS:{JOURNAALPOSTEN:'J'},BOEKING_TYPE:{JOURNAALPOST:'J'},PropertiesService:{getScriptProperties:()=>properties},Logger:{log(){}},noodLog_(){},schrijfAuditLog_(){},meldFataalAanOwner_:(...args)=>alerts.push(args),valideerInvariantsVoorJournaalpost_(){},valideerTransactieFormeel_(){},naarCenten_:n=>Math.round(n*100),rondBedrag_:ctx.rondBedrag_});
  vm.runInContext(bookings,c,{filename:'Boekingen.gs',timeout:2000});
  c.volgendBoekingId_=()=> 'BK1'; c.zoekGrootboekNaam_=x=>x;
  c.updateGrootboekSaldo_=(_ss,account,amount,side)=>{
    calls++;
    if((fault==='debit'&&calls===1)||(['credit','rollback'].includes(fault)&&calls===2)||(fault==='rollback'&&calls===3))throw Error('injected write failure');
    balances[account]+=side==='debet'?amount:-amount;
  };
  let threw=false, error=null;try{c.maakJournaalpost_(ss,{debet:'A',credit:'B',bedrag:100});}catch(e){threw=true;error=String(e && e.stack || e);}
  const active=rows.filter(r=>r[16]!=='CORRUPT').length;
  const ok=fault==='none'
   ? !threw&&active===1&&balances.A===100&&balances.B===-100
   : fault==='rollback'
    ? threw&&active===0&&balances.A===100&&balances.B===0&&alerts.some(a=>a[0]==='SALDO_CORRUPT')
    : threw&&active===0&&balances.A===0&&balances.B===0;
  total++;if(!ok){failed++;examples.push({fault,threw,error,active,balances,alerts});}
 }
 return {total,failed,examples};
});
const out=path.join(root,'assurance-report.json');
fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report,null,2));
process.exitCode=report.checks.length===4&&report.checks.every(c=>c.status==='PASS')?0:1;
