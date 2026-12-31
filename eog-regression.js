import { eegQuality, qualityAt, qcLabels } from "./quality.js";
import { electrodeLayout } from "./detector.js";
import { correlation, trace } from "./joint.js";

const mean = x => x.reduce((s,v) => s+v,0) / x.length;
const median = x => x.sort()[x.length >> 1];

// A fixed, input-only event list. Require a prominent EOG peak and a
// synchronous frontal EEG. Never use a cleaner's output or acceptance mask.
function blinkWindows(record, ref, quality) {
  const { fs, channels, qc } = record;
  const x = trace(channels[ref],fs,"blink");
  const center = median(x.slice());
  const height = x.map(v => Math.abs(v-center));
  const threshold = Math.max(30, 6*median(height.slice()));
  const half = Math.round(.5*fs);
  const front = electrodeLayout(record).flatMap((p,i) => /^(FP|AF)[Z0-9]/.test(p?.id) ? [i] : []);
  const windows = [];
  for (let i=half; i+half<=x.length; i++) {
    if (height[i] < threshold || height[i] <= height[i-1] || height[i] < height[i+1]) continue;
    const a = i-half, b = i+half;
    if (a < windows.at(-1)?.[1] || height.subarray(a,b).some(v => v > height[i])) continue;
    if (qualityAt(quality,a/fs,b/fs) || channels[ref].subarray(a,b).some(v=>Math.abs(v)>1000)) continue;
    const ok = front.some(j => {
      if (qualityAt(qc?.[j],a/fs,b/fs)) return false;
      const y = trace(channels[j].subarray(a,b),fs,"blink");
      return Math.abs(correlation(y,x.subarray(a,b),0,b-a)) >= .65;
    });
    if (ok) windows.push([a,b]);
  }
  return windows;
}

export function checkEOG(record, byEvent = false) {
  const { channels, types, names, fs } = record;
  const valid = [], excluded = [], quality = {};
  for (const [i,x] of channels.entries()) {
    if (types[i] !== "EOG") continue;
    const q = record.qc?.[i]?.localQC ? record.qc[i] : eegQuality(x,fs);
    quality[i] = q;
    const level = qualityAt(q,0,x.length/fs);
    // A local fault bars its entire window. Whole-record fits need a sound
    // reference throughout, whereas blink-only fits never write across gaps.
    const partial = byEvent && q.min <= 1000 && q.max >= -1000 &&
      q.localQC.reduce((s,v)=>s+v.end-v.start,0) < x.length/fs;
    const reason = (!partial && qcLabels[level]) || (q.max-q.min < .1 ? "平直" :
      !partial && Math.max(Math.abs(q.min),Math.abs(q.max)) > 1000 ? "异常振幅" :
      valid.some(j => Math.abs(correlation(x,channels[j],0,x.length)) >= .99999) ? "冗余参考" : "");
    if (reason) excluded.push({ name:names[i], reason });
    else valid.push(i);
  }
  return { valid, excluded, quality };
}

// Orthogonalize on training samples only, applying exactly the same linear
// transformations to the rest of the recording. Preserve the fitted intercept.
export function fitEOG(record, byEvent = false) {
  const { channels, names } = record;
  const { valid, excluded, quality } = checkEOG(record,byEvent);
  const primary = valid.find(i => /VEOG|EOG[ _-]*V/i.test(names[i])) ?? valid[0];
  const windows = byEvent && primary != null ? blinkWindows(record,primary,quality[primary]) : [];
  const cut = Math.ceil(windows.length/2);
  const train = windows.slice(0,cut), test = windows.slice(cut);
  const samples = byEvent ? train.reduce((n,[a,b]) => n+b-a,0) : channels[0].length;
  function dot(x,y) {
    let sum = 0;
    for (const [a,b] of byEvent ? train : [[0,x.length]])
      for (let i=a; i<b; i++) sum += x[i]*y[i];
    return sum;
  }
  const basis = [], indices = [];
  for (const i of byEvent ? (windows.length >= 3 ? [primary] : []) : valid) {
    const x = channels[i];
    const dc = byEvent ? train.reduce((s,[a,b]) => s+mean(x.subarray(a,b))*(b-a),0)/samples : mean(x);
    const q = Float64Array.from(x, v => v-dc);
    const energy = dot(q,q);
    for (const u of basis) {
      const scale = dot(q,u);
      for (let t=0; t<q.length; t++) q[t] -= scale*u[t];
    }
    const norm = Math.sqrt(dot(q,q));
    if (!(norm > 1e-6*Math.sqrt(energy))) {
      excluded.push({ name:names[i], reason:"线性冗余" });
      continue;
    }
    for (let t=0; t<q.length; t++) q[t] /= norm;
    basis.push(q);
    indices.push(i);
  }
  // Do not fit a channel using corrupted target samples.
  const skipped = byEvent ? record.types.flatMap((type,ch) => type === "EEG" &&
    train.some(([a,b]) => qualityAt(record.qc?.[ch],a/record.fs,b/record.fs)) ? [ch] : []) : [];
  function correct(x, ch) {
    if (skipped.includes(ch)) return x.slice();
    const gains = basis.map(q => dot(q,x));
    const y = x.slice();
    const fade = Math.max(1,Math.round(.05*record.fs));
    for (const [a,b] of byEvent ? windows : [[0,x.length]]) {
      if (byEvent && qualityAt(record.qc?.[ch],a/record.fs,b/record.fs)) continue;
      for (let t=a;t<b;t++) {
        const w = byEvent ? .5-.5*Math.cos(Math.PI*Math.min(1,(t-a)/fade,(b-1-t)/fade)) : 1;
        y[t] -= w*basis.reduce((s,q,i) => s + gains[i]*q[t], 0);
      }
    }
    return y;
  }
  const report = { references:indices.map(i=>names[i]), rank:indices.length, excluded,
    method:"centered multivariate OLS", byEvent, samples, train, test, skipped,
    blocked:byEvent ? quality[primary]?.localQC : undefined };
  return { indices, valid, primary, correct, report };
}
