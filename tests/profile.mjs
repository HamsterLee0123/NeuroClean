import test from "node:test";
import assert from "node:assert/strict";
import {inferType,inspect} from "../quality.js";
import {plan,profileGuard,profileBlock,profileAudit} from "../profile.js";
import {processRecord} from "../engine.js";
import {demo} from "../signal.js";
import {scanChannel,sharedEvents} from "../detector.js";

const profile={study:"erp",target:"erp",method:"mix",leads:[0],validEOG:[1],conditions:[],band:[1,4],window:[.25,.5],confirmed:true};
const record={fs:200,channels:[new Float64Array(2000)],types:["EEG"],events:[{onset:1,label:"A"},{onset:2,label:"B"},{onset:3,label:"A"}]};
test("RES is breathing; unsupported studies, missing evidence and incompatible notch retain samples",()=>{
  assert.equal(inferType("RES"),"RESP");
  assert.notEqual(inferType("Response"),"RESP");
  assert.equal(plan(record,profile).mode,"auto");
  for (const overrides of [{study:"eye"},{target:"sleep"},{conditions:["absent"]},{validEOG:[]},
    {method:"notch",notchHz:50,mains:[50]}])
    assert.equal(plan(record,{...profile,...overrides}).mode,"observe");
  assert.equal(plan({...record,fs:100},profile).mode,"observe");
  assert.equal(plan({...record,channels:[new Float32Array(200)]},profile).mode,"observe");
});

test("ERP requires joint reference and regional synchrony and protects the baseline even across boundaries",()=>{
  const p={...profile,times:[1,4],fs:200};
  const e={start:2,end:2.2,type:"blink",ocular:{paired:true,regional:true,refR:.7,refIndex:1},eyeEvent:{source:1}};
  assert.equal(profileBlock(e,p),undefined);
  assert.equal(profileBlock({...e,ocular:{...e.ocular,paired:false}},p),"profileEOG");
  assert.equal(profileBlock({...e,start:.72,end:.82},p),"profileWindow");
  assert.equal(profileBlock({...e,start:4.49,end:4.7},p),"profileWindow");
});

test("ERP condition means, analytical SME and positive peak timing use complete paired epochs",()=>{
  const x=record.channels[0].slice();
  x.fill(2,250,300);x.fill(4,650,700);
  const r={...record,channels:[x]};
  const events=plan(r,{...profile,conditions:["A"]}).events;
  const audit=profileAudit(r,[x],profile,[...events,{label:"A",onset:0}]);
  assert.equal(audit.conditions.length,1);
  const [a]=audit.conditions;
  assert.equal(a.complete,2);assert.equal(a.total,3);
  assert.equal(a.before.meanUv,3);
  assert.equal(a.before.smeUv,1);
  assert.equal(a.before.latencyMs,250);
  assert.equal(a.waveformChangeRmsUv,0);
});

test("alpha peak migration and excessive selected-band changes independently block candidates",()=>{
  const a=new Float64Array(128), b=a.slice();
  a[40]=10;b[44]=10;
  const p={study:"rest",band:[8,13]};
  assert.equal(profileGuard(p,a,b).fail,true);
  assert.equal(profileGuard({...p,study:"tf"},a,b).fail,false);
  assert.equal(profileGuard(p,a,a).fail,false);
  assert.equal(profileGuard(p,a,a.map(x=>x*2)).fail,true);
});

test("100 Hz sleep remains native and unchanged with no trial or unsupported staging claim",async()=>{
  const x=Float32Array.from({length:1000},(_,i)=>60*Math.sin(i*2*Math.PI/100));
  const r={...record,channels:[x,x.slice()],types:["EEG","RESP"],fs:100};
  const config={mode:"observe",profile:{...profile,study:"sleep",target:"sleep",band:[.5,4]}};
  const {clean,metrics,log}=await processRecord({record:r,config},()=>{});
  assert.equal(log,undefined);assert.deepEqual(clean,r.channels);
  assert.ok(metrics.profileAudit.spatial[0].before.deltaUv2>1000);
  assert.ok(metrics.profileAudit.nonEEGIntact);
  assert.ok(metrics.profileAudit.unassessed.includes("stage agreement"));
  await assert.rejects(processRecord({record:r,config:{...config,mode:"auto"}},()=>{}));
});

test("protected event windows block actual Mix writes without changing the original input",async()=>{
  const d=demo("blink");
  const r=inspect({...d,units:d.names.map(()=>"μV")});
  const original=r.channels.map(x=>x.slice());
  const byLead=r.channels.map((x,i)=>r.types[i]==="EEG"?scanChannel(x,r.fs).events:[]);
  const scan={byLead,events:sharedEvents(byLead,r),warnings:[]};
  const base=await processRecord({record:r,scan,config:{mode:"auto"}},()=>{});
  assert.ok(base.log.changed>0);
  r.events=base.log.ranges.map(x=>({onset:x.first/r.fs,label:"protect"}));
  const config={mode:"auto",profile:{...profile,study:"tf",target:"tf",band:[8,13],window:[-.5,1]}};
  const {log,clean}=await processRecord({record:r,scan,config},()=>{});
  assert.ok(log.funnel.decisions.profileWindow>0);
  for (const {onset} of r.events) for(const [i,x] of clean.entries()) {
    const a=Math.max(0,Math.round((onset-.5)*r.fs)),b=Math.round((onset+1)*r.fs);
    assert.deepEqual(x.slice(a,b),original[i].slice(a,b));
  }
  assert.deepEqual(r.channels,original);
});

test("a requested sleep notch is limited to EEG with matching QC evidence",async()=>{
  const x=Float32Array.from({length:2000},(_,i)=>Math.sin(i*Math.PI/2));
  const r={...record,channels:[x,x.slice(),x.slice()],types:["EEG","EEG","RESP"],units:["μV","μV","L"],
    qc:[{lines:[50]},{lines:[]},{}]};
  const config={mode:"filter",notchHz:50,profile:{...profile,study:"sleep",target:"sleep",method:"notch",notchHz:50,mains:[50]}};
  const {clean}=await processRecord({record:r,config},()=>{});
  assert.notEqual(clean[0][999],x[999]);
  assert.deepEqual(clean.slice(1),r.channels.slice(1));
  await assert.rejects(processRecord({record:r,config:{...config,profile:{...config.profile,confirmed:false}}},()=>{}));
});

test("recommended profiles require evaluated scope, matching evidence and event windows", () => {
  const p={...profile,recommended:true};
  assert.equal(plan(record,p).mode,"auto");
  for (const study of ["sleep","rest","tf","eye","custom"]) {
    const result=plan(record,{...p,study,target:study});
    assert.equal(result.mode,"observe");
    assert.ok(result.reasons.includes("unvalidated"));
  }
  assert.equal(plan(record,{...p,validEOG:[]}).mode,"observe");
});

test("a composed draft protects individual trial windows and audited band power", () => {
  const x=Float32Array.from(record.channels[0],(_,i)=>Math.sin(2*Math.PI*i/100));
  const r={...record,channels:[x]};
  const changed=x.slice();
  changed[260]+=1;
  changed[460]-=1;
  const audit=(out,events)=>profileAudit(r,[out],profile,events,null,true);
  assert.throws(()=>audit(changed,r.events),/保护/);
  assert.throws(()=>audit(x.map(v=>v*.4),[]),/保护/);
  assert.equal(audit(x.slice(),r.events).nonEEGIntact,true);
});
