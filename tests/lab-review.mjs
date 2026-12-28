import test from "node:test";
import assert from "node:assert/strict";
import { markers } from "../preservation.js";
import { ocularReview } from "../joint.js";

test("adjacent amplitude flags merge without swallowing a simultaneous ocular hit", () => {
  const x = Float32Array.from({length: 150}, (_,i) => i < 100 ? (i%2)*160 : 0);
  const list = markers(x, 100, [{start: 0.25, end: 0.5, confidence: .7, type: "blink"}]);
  assert.deepEqual(list.map(e => [e.type,e.start,e.end,e.score]), [
    ["异常振幅",0,1,null], ["疑似眼电",.25,.5,.7], ["疑似平直",1,1.5,null]
  ]);
  assert.equal(list[0].windows,2);
});

test("lab ocular label requires corroboration across the entire local event", () => {
  const wave = amp => Float32Array.from({length:200}, (_,i) => amp*Math.sin(i*.1));
  const record = {fs:100, names:["Fp1","Fp2","Cz","Pz"], types:Array(4).fill("EEG"),
    channels:[10,10,30,30].map(wave)};
  const row = {start:.5,end:1,type:"blink",supported:true,spatial:.9};
  const check = (...rows) => ocularReview(record,rows,.5,1).supported;
  assert.equal(check(row),false);
  assert.equal(check({...row,reference:{r:-.8}}),true);
  record.channels.reverse();
  assert.equal(check(row),true);
  assert.equal(check({...row,end:.75},{...row,start:.75,supported:false}),false);
  record.standard = "other";
  assert.equal(check(row),false);
});
