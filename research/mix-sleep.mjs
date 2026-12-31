// Same native 100 Hz epochs and frozen models as the browser.
import { readFileSync } from "node:fs";
import { deepDenoise, filter } from "../preservation.js";
import { mix } from "../model/mix.js";
import { rhythms } from "../rhythm.js";

const data = readFileSync(0);
const input = new Float32Array(data.buffer, data.byteOffset, data.length/4);
const counts = {};
function events(type, marks) {
  return marks.filter(e => e.type === type).map(e => [e.a,e.b]);
}
function matches(before, after) {
  let n = 0;
  for (const [a,b] of before) {
    const i = after.findIndex(([c,d]) =>
      (Math.min(b,d)-Math.max(a,c))/(Math.max(b,d)-Math.min(a,c)) >= .5);
    if (i >= 0) { n++; after.splice(i,1); }
  }
  return n;
}
for (let i=0; i<input.length; i+=3000) {
  const x = input.subarray(i,i+3000);
  const waves = { raw:x, BP:Float32Array.from(filter(x,.5,40)) };
  for (const mode of ["T","F"])
    waves["Mix-"+mode] = deepDenoise(x,100,{mode,strength:100},mix.models);
  let reference;
  for (const [name,y] of Object.entries(waves)) {
    const marks = [0,800,1600,2200].flatMap(start =>
      rhythms(Float64Array.from(y.subarray(start,start+800)))
        .map(e => ({...e,a:start+e.a,b:start+e.b}))
        .filter(e => start === 2200 ? e.a+e.b >= 4600 : e.a+e.b < 4600));
    reference ??= marks;
    const tally = counts[name] ??= {};
    for (const type of ["slow","spindle"]) {
      const stats = tally[type] ??= { detected:0, matched:0 };
      const list = events(type,marks);
      stats.detected += list.length;
      stats.matched += matches(events(type,reference),list);
    }
    process.stdout.write(Buffer.from(y.buffer,y.byteOffset,y.byteLength));
  }
}
console.error(JSON.stringify(counts));
