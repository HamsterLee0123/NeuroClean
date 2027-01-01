import test from "node:test";
import assert from "node:assert/strict";
import { filterProblem, nextInput } from "../preprocess.js";
import { processRecord } from "../engine.js";
import { inspect } from "../quality.js";

const fs = 200;
const tone = hz => Float64Array.from({length: 12*fs}, (_,i)=>Math.sin(2*Math.PI*hz*i/fs));
const signal = tone(10).map((v,i)=>40+v+Math.cos(Math.PI*i/2)+Math.sin(Math.PI*i/200));
const rec = inspect({
  fs, format:"CSV", names:["Fp1","Fp2","STIM","RESP","VEOG"],
  types:["EEG","EEG","STIM","RESP","EOG"], units:["μV","μV","","L","μV"],
  channels:[signal, tone(4), tone(1).fill(32),tone(.25),tone(2)],
});
rec.types[1]="BAD";
const run = (record,options) => processRecord({record,config:{mode:"filter",...options}},()=>{});
const amplitude = (x,hz) => {
  const center = x.subarray(3*fs,9*fs);
  const sum = f => center.reduce((s,v,i)=>s+v*f(2*Math.PI*hz*i/fs),0);
  return 2*Math.hypot(sum(Math.sin),sum(Math.cos))/center.length;
};

test("filter parameters reject invalid, aliased and undersampled choices", async()=>{
  for (const cfg of [{},{highpassHz:0},{lowpassHz:NaN},{highpassHz:.1},
    {lowpassHz:100},{notchHz:55},{highpassHz:5,lowpassHz:4}]) {
    assert.ok(filterProblem(cfg,rec));
    await assert.rejects(run(rec,cfg));
  }
  assert.ok(filterProblem({notchHz:50},{...rec,fs:100}));
  assert.ok(filterProblem({lowpassHz:40},{...rec,units:["mV"]}));
});

test("single corners give half amplitude with no phase lag; 50/60 Hz notch works alone", async()=>{
  for(const key of ["highpassHz","lowpassHz"]) {
    const x=tone(10);
    const {clean:[y]}=await run({...rec,channels:[x]},{[key]:10});
    assert.ok(y.subarray(3*fs,9*fs).every((v,i)=>Math.abs(v-x[i]*.5)<1e-6));
  }
  for(const notchHz of [50,60]){
    const {clean:[y]}=await run({...rec,channels:[tone(notchHz)]},{notchHz});
    assert.ok(amplitude(y,notchHz)<.001);
  }
});

test("successive filters use previous output and retain original samples, flags and non-EEG",async()=>{
  const original=rec.channels.map(x=>x.slice());
  rec.qc[0].localQC=[{start:1,end:2,level:5}];
  const {clean}=await run(rec,{highpassHz:2,lowpassHz:35});
  assert.ok(amplitude(clean[0],.5)<.01);
  assert.ok(amplitude(clean[0],10)>.98);
  const input=nextInput(rec,clean);
  assert.equal(input.qc[0].localQC.find(s=>s.start===1).level,5);
  const second=await run(input,{notchHz:50});
  assert.ok(amplitude(second.clean[0],50)<.001);
  assert.ok(amplitude(second.clean[0],.5)<.01);
  assert.deepEqual(second.clean.slice(1),original.slice(1));
  assert.deepEqual(rec.channels,original);
});
