import test from "node:test";
import assert from "node:assert/strict";
import { processRecord } from "../engine.js";
import { checkEOG, fitEOG } from "../eog-regression.js";
import { compareBlinks, lockedMetrics, runBlinkStudy } from "../blink-study.js";
import { demo } from "../signal.js";
import { inspect } from "../quality.js";
import { scanChannel, sharedEvents } from "../detector.js";

const series = f => Float64Array.from({ length: 1024 }, (_,i) => f(2*Math.PI*i/256));
const run = record => processRecord({record, config:{mode:"eog",strength:100}}, () => {});

test("multi-reference OLS removes a joint projection, preserving DC, neural tones and non-EEG", async () => {
  const v = series(t => 10 + Math.sin(t)), h = series(t => 4 + Math.sin(t) + Math.cos(2*t));
  const target = series(t => 35 + 8*Math.cos(10*t));
  const eeg = scale => target.map((x,i) => x + scale*(3*(v[i]-10) - 2*(h[i]-4)));
  const record = {
    fs:256, names:["Fp1","C3","VEOG","HEOG","copy","flat","trigger","aux","bad"],
    types:["EEG","EEG","EOG","EOG","EOG","EOG","STIM","AUX","BAD"],
    channels:[eeg(1),eeg(-2),v,h,v.map(x=>-2*x),series(()=>1),series(()=>32),series(()=>37),eeg(3)],
  };
  const before = record.channels.map(x=>x.slice());
  const { clean, metrics } = await run(record);
  assert.deepEqual(record.channels,before);
  assert.deepEqual(clean.slice(2),before.slice(2));
  assert.deepEqual(metrics.eogRegression.references,["VEOG","HEOG"]);
  assert.equal(metrics.eogRegression.rank,2);
  for (const y of clean.slice(0,2)) assert.ok(y.every((x,i)=>Math.abs(x-target[i])<1e-10));
});

test("regression refuses missing or flat EOG and does not use an EEG proxy", async () => {
  for (const kind of ["EOG","AUX"]) {
    const record = {fs:256, types:["EEG",kind], names:["Fp1","sensor"],
      channels:[series(Math.sin),kind==="EOG" ? series(()=>37) : series(Math.sin)]};
    await assert.rejects(run(record), /没有可用的同步 EOG/);
  }
});

function blinkRecord(extra = false) {
  const d = demo("blink");
  if (extra) {
    d.channels.push(d.channels.at(-1).map((v,i)=>v*.1+10*Math.sin(i*.07)));
    d.names.push("HEOG");
  }
  return inspect({...d,units:d.names.map(()=>"μV")});
}

test("reference screening rejects plateaus, drift beyond range and near duplicates", () => {
  const good = series(Math.sin);
  const channels = [good,good.map(x=>-2*x+1e-6*x*x),good.slice().fill(30,100,115),
    good.map(x=>x+2000),good.map(x=>x*2000),series(()=>2)];
  const record = {channels,fs:256,types:channels.map(()=>"EOG"),names:channels.map((_,i)=>String(i))};
  const {valid,excluded} = checkEOG(record);
  assert.deepEqual(valid,[0]);
  assert.deepEqual(excluded.map(e=>e.reason),["冗余参考","疑似削顶","异常振幅","局部振幅过大","疑似平直"]);
  assert.ok(!checkEOG(record,true).valid.includes(3));
});

test("event OLS keeps validation EEG out of fitting and all other samples intact", async () => {
  const record = blinkRecord();
  const fit = fitEOG(record,true);
  const {train,test,samples} = fit.report;
  assert.equal(train.length,3);
  assert.equal(test.length,3);
  assert.equal(samples,768);
  const windows = [...train,...test];
  windows.forEach(([a,b],i) => {
    assert.equal(b-a,record.fs);
    if (i) assert.ok(a>=windows[i-1][1]);
  });
  const before = record.channels.map(x=>x.slice());
  const {clean} = await processRecord({record,config:{mode:"eog",byEvent:true,strength:100}},()=>{});
  assert.deepEqual(record.channels,before);
  assert.deepEqual(clean.at(-1),before.at(-1));
  const x=before[4], y=clean[4], perturbed=x.slice();
  for (const [a,b] of test) {
    assert.ok(y.subarray(a,b).some((v,i)=>v!==x[a+i]));
    perturbed.fill(0,a,b);
  }
  const changed = fit.correct(perturbed,4);
  assert.deepEqual(changed.slice(0,test[0][0]),y.slice(0,test[0][0]));
  for (let i=0;i<x.length;i++)
    if (!windows.some(([a,b])=>a<i && i<b-1)) assert.equal(y[i],x[i]);
});

test("faults block the affected windows and insufficient blinks never trigger full-record fitting", async () => {
  const d = demo("blink");
  d.channels.at(-1).fill(350,209,224);
  const record = inspect({...d,units:d.names.map(()=>"μV")});
  assert.equal(fitEOG(record).indices.length,0);
  const fit = fitEOG(record,true);
  assert.equal(fit.report.train.length+fit.report.test.length,5);
  const x = record.channels[0];
  assert.deepEqual(fit.correct(x,0).slice(0,346),x.slice(0,346));
  record.qc[0].localQC=[{start:3,end:5,level:3}];
  assert.deepEqual(fitEOG(record,true).correct(x,0),x);
  record.standard="other";
  await assert.rejects(processRecord({record,config:{mode:"eog",byEvent:true,strength:100}},()=>{}),/不足 3 次/);
});

test("locked amplitude uses the mean waveform, correlation and missing amplitudes remain nullable", () => {
  const x = new Float32Array(200);
  x[50]=40; x[150]=-20;
  const stats=lockedMetrics(x,100,[[0,100],[100,200]],null);
  assert.equal(stats.lockedUv,10);
  assert.equal(stats.peakToPeak,30);
  assert.equal(stats.absR,null);
  assert.equal(lockedMetrics(x,100,[],null),null);
});

test("holdout report compares actual final auto edits and distinguishes a used reference", async () => {
  const record = blinkRecord(true);
  const byLead=record.channels.map((x,i)=>record.types[i]==="EEG" ? scanChannel(x,record.fs).events : []);
  const scan={byLead,warnings:[],events:sharedEvents(byLead,record)};
  const study=await runBlinkStudy({record,scan,ch:0},()=>{});
  assert.equal(study.reference,"HEOG");
  assert.ok(study.independent);
  assert.equal(study.test.length,3);
  assert.equal(study.methods.ICA,null);
  assert.equal(study.methods.raw.coverage,0);
  assert.equal(study.methods.EOG.changedEvents,3);
  assert.deepEqual(Object.values(study.methods.raw.db),[0,0,0,0,0]);
  const output=await processRecord({record,scan,config:{mode:"auto"}},()=>{});
  const auto=study.methods["NC-auto-Mix"];
  assert.ok(auto.changed>0 && auto.changed<record.channels[0].length);
  const mask=new Uint8Array(record.channels[0].length);
  for (const [a,b] of auto.ranges) mask.fill(1,a,b);
  assert.ok(mask.every((m,i)=>m===Number(output.clean[0][i]!==record.channels[0][i])));
  const used = new Set([9]);
  const other=compareBlinks(record,0,{used});
  assert.equal(other.reference,"EOG");
  assert.equal(other.independent,false);
  record.types[8]=record.types[9]="AUX";
  const missing=compareBlinks(record,0);
  assert.equal(missing.methods.EOG,null);
  assert.equal(missing.methods.raw.lockedUv,undefined);
  assert.equal(missing.methods["NC-auto-Mix"],null);
});
