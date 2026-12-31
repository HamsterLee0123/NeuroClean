import test from "node:test";
import assert from "node:assert/strict";
import { blinkEvents } from "../blink-event.js";
import { reviewSpatial } from "../spatial.js";

const fs = 500;
function events(peaks, seeds) {
  const x = Float64Array.from({ length: 6*fs }, (_,i) =>
    peaks.reduce((v,[time, amplitude]) => v + amplitude*Math.exp(-(((i/fs-time)/.085)**2)), 0));
  const record = {
    fs, names:["Fp1","Fp2","VEOG"], types:["EEG","EEG","EOG"], qc:[],
    channels:[x.map(v => 800+v), x.map(v => .9*v), x.map(v => -450-2*v)],
  };
  const marks = () => seeds.map(t => ({ type:"blink", start:t-.06, end:t+.066 }));
  const byLead = [marks(),marks(),[]];
  reviewSpatial(record,byLead,[]);
  return blinkEvents(record,byLead[0],0);
}

test("a 126 ms seed spans both phases despite inverted EOG and DC offsets", () => {
  for (const sign of [-1,1]) {
    const [e] = events([[2,sign*100],[2.16,-sign*85]],[2]);
    assert.equal(e.eyeEvent.source,2);
    assert.deepEqual(e.eyeEvent.leads,[2,1]);
    assert.ok(e.start < 1.9 && e.end > 2.26);
    assert.ok(e.end < 2.45);
  }
});

test("a double peak without a baseline return is one event, including overlapping detections", () => {
  const peaks = [[2,110],[2.18,90]];
  for (const seeds of [[2], [2,2.1], [2,2.18]]) {
    const rows = events(peaks,seeds);
    assert.equal(rows.length,1);
    assert.ok(rows[0].eyeEvent && !rows[0].eyeEvent.ambiguous);
    assert.ok(rows[0].start < 1.9 && rows[0].end > 2.28);
  }
});

test("two blinks with a sustained return to baseline retain separate edges", () => {
  const rows = events([[2,100],[2.4,100]],[2,2.4]);
  assert.equal(rows.length,2);
  assert.ok(rows.every(e => e.eyeEvent && !e.eyeEvent.ambiguous));
  assert.ok(rows[0].end < 2.2 && rows[1].start > 2.2);
});

test("record boundaries do not substitute for missing baseline on either side", () => {
  for (const time of [.07,5.93]) {
    const [e] = events([[time,100]],[time]);
    assert.ok(e.ocular.supported);
    assert.equal(e.eyeEvent,undefined);
    assert.equal(e.start,time-.06);
    assert.equal(e.end,time+.066);
  }
});
