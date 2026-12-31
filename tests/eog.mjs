import test from "node:test";
import assert from "node:assert/strict";
import { processRecord } from "../engine.js";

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
