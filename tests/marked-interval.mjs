import test from "node:test";
import assert from "node:assert/strict";
import {makeArtifactProcessor, targetProblem} from "../artifacts.js";

const fs = 200;
const raw = Float64Array.from({length: 6*fs}, (_,i) => 60 + Math.sin(i/70));
const record = {fs, types:["EEG","EEG","EOG"], channels:[raw,raw,raw]};
const scope = {channel:1, start:1, end:2};
const config = {targets:["drift"], strength:100, scope};

test("manual scope bounds writes to one lead, with tapered edges and full context", () => {
  const original = raw.slice();
  const correct = makeArtifactProcessor(record,config);
  const full = makeArtifactProcessor(record,{...config,scope:null})(raw,1);
  const out = correct(raw,1);
  assert.deepEqual(correct(raw,0),original);
  assert.deepEqual(correct(raw,2),original);
  assert.deepEqual(raw,original);
  assert.deepEqual(out.slice(0,201),original.slice(0,201));
  assert.deepEqual(out.slice(399),original.slice(399));
  assert.ok(Math.abs(out[201]-raw[201]) < Math.abs(full[201]-raw[201]));
  assert.ok(Math.abs(out[300]-raw[300]) > 1);
  assert.ok(Math.abs(out[300]-full[300]) < 1e-5);
  assert.deepEqual(makeArtifactProcessor(record,{...config,strength:0})(raw,1), original);
});

test("invalid manual ranges and non-EEG channels cannot fall back to whole-record correction", () => {
  for (const change of [{channel:2},{channel:-1},{start:-1},{start:2},{end:1.005},{end:7}]) {
    const bad = {...config, scope:{...scope,...change}};
    assert.ok(targetProblem(bad,record));
    assert.throws(()=>makeArtifactProcessor(record,bad));
  }
});
