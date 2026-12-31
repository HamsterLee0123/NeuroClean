// Same native 100 Hz epochs and frozen models as the browser.
import { readFileSync } from "node:fs";
import { deepDenoise, filter } from "../preservation.js";
import { mix } from "../model/mix.js";
import { rhythms } from "../rhythm.js";

const data = readFileSync(0);
const input = new Float32Array(data.buffer, data.byteOffset, data.length/4);
const counts = {};
const local = process.argv.includes("--local");
// Fixed 1 s exposure, even without injection. No detector or TCN at 100 Hz.
const first = 1450, end = 1550;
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
const epochs = [];
const strengths = {};
for (let i=0; i<input.length; i+=local ? 3100 : 3000) {
  const x = input.subarray(i,i+3000);
  const waves = {raw:x};
  if (local) {
    const contaminated = x.slice();
    for (let j=first;j<end;j++) contaminated[j] += input[i+3000+j-first];
    waves.injected = contaminated;
    for (const [label,source] of [["identity",x],["ocular",contaminated]]) {
      for (const mode of ["T","F"]) {
        const y = waves[label+mode] = source.slice();
        const segment = source.subarray(1100,1900);
        const candidate = deepDenoise(segment,100,{mode,strength:100},mix.models);
        for (let j=first;j<end;j++) {
          const weight = (1-Math.cos(Math.PI*Math.min(1,(j-first)/5,(end-1-j)/5)))/2;
          y[j] += weight*(candidate[j-1100]-source[j]);
        }
      }
    }
  } else {
    waves.BP = Float32Array.from(filter(x,.5,40));
    for (const mode of ["T","F"])
      waves["Mix-"+mode] = deepDenoise(x,100,{mode,strength:100},mix.models);
  }
  epochs.push(waves);
}

// Retrospective matching only. One strength per subject and model across
// all epochs. Never use the known injection to choose a deployment dose.
if (local) for (const mode of ["T","F"]) {
  const slopes = epochs.map(w => {
    let dot = 0, energy = 0;
    for (let j=first;j<end;j++) {
      const noise = w.injected[j]-w.raw[j];
      dot += (w["ocular"+mode][j]-w.injected[j])*noise;
      energy += noise*noise;
    }
    return dot/energy;
  });
  const residual = t => slopes.reduce((s,p) => s+Math.abs(1+t*p),0)/slopes.length;
  if (!(residual(1) <= .5)) throw Error("Cannot bracket 50% residual without extrapolation");
  let lo = 0, hi = 1;
  for (let i=0;i<40;i++) {
    const mid = (lo+hi)/2;
    if (residual(mid) > .5) lo = mid;
    else hi = mid;
  }
  for (const w of epochs)
    w["matched"+mode] = w.injected.map((v,j) => v+hi*(w["ocular"+mode][j]-v));
  strengths["matched"+mode] = hi;
}
for (const waves of epochs) {
  let reference;
  for (const [name,y] of Object.entries(waves)) {
    let marks = [0,800,1600,2200].flatMap(start =>
      rhythms(Float64Array.from(y.subarray(start,start+800)))
        .map(e => ({...e,a:start+e.a,b:start+e.b}))
        .filter(e => start === 2200 ? e.a+e.b >= 4600 : e.a+e.b < 4600));
    if (local) marks = marks.filter(e => e.a < end && e.b > first);
    reference ??= marks;
    const tally = counts[name] ??= {};
    if (name in strengths) tally.strength = strengths[name];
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
