import { autoClean } from "./auto-clean.js";
import { correlation, trace } from "./joint.js";
import { fitEOG } from "./eog-regression.js";
import { bands, deepDenoise, resample } from "./preservation.js";
import { mix } from "./model/mix.js";
import { denoise } from "./signal.js";
import { stft } from "./rhythm.js";
import { qualityAt } from "./quality.js";

function ranges(x,y) {
  const runs = [];
  for (let i=0; i<x.length;) {
    if (x[i] === y[i]) { i++; continue; }
    const start = i;
    while (i<x.length && x[i] !== y[i]) i++;
    runs.push([start,i]);
  }
  return runs;
}

// All methods share identical validation windows, including unchanged events.
export function lockedMetrics(y, fs, windows, reference) {
  if (!windows.length) return null;
  const width = windows[0][1]-windows[0][0];
  const average = new Float64Array(width);
  const low = trace(y,fs,"blink");
  const power = Object.fromEntries(Object.keys(bands).map(k => [k,0]));
  let peakToPeak = 0, r = 0, valid = 0;
  for (const [a,b] of windows) {
    const x = y.subarray(a,b);
    const base = x.subarray(0,Math.round(.2*fs));
    const dc = base.reduce((s,v)=>s+v,0)/base.length;
    for (let i=0;i<width;i++) average[i] += (x[i]-dc)/windows.length;
    peakToPeak += (Math.max(...x)-Math.min(...x))/windows.length;
    const corr = reference && correlation(low,reference,a,b);
    if (Number.isFinite(corr)) { r += Math.abs(corr); valid++; }
    const [frame] = stft(resample(x,fs,100));
    for (const [key,[lo,hi]] of Object.entries(bands))
      power[key] += frame.slice(lo-1,hi-1).reduce((s,v)=>s+v,0)/windows.length;
  }
  const response = average.subarray(Math.round(.25*fs),Math.round(.75*fs));
  return { lockedUv:Math.max(...response.map(Math.abs)), peakToPeak,
    absR:valid === windows.length ? r/valid : null, power };
}

export function compareBlinks(record, ch, { ica, automatic, used = new Set(), heldOut } = {}) {
  const { fs, channels, names } = record;
  const fit = fitEOG(record,true);
  const test = fit.report.test.filter(([a,b]) => !qualityAt(record.qc?.[ch],a/fs,b/fs));
  const independent = heldOut ?? fit.valid.find(i => i !== fit.primary && !used.has(i) &&
    Math.abs(correlation(channels[ch],channels[i],0,channels[i].length)) < .99999);
  const ref = independent ?? fit.primary;
  const validRef = ref != null && test.every(([a,b]) =>
    !qualityAt(record.qc?.[ref],a/fs,b/fs) && !channels[ref].subarray(a,b).some(v=>Math.abs(v)>1000));
  const reference = validRef && test.length ? trace(channels[ref],fs,"blink") : null;
  const raw = channels[ch];
  const methods = {};
  function add(key,y) {
    if (!y) { methods[key] = null; return; }
    const result = lockedMetrics(y,fs,test,reference);
    if (result) {
      result.db = {};
      for (const [band,p] of Object.entries(result.power)) {
        const original = key === "raw" ? p : methods.raw.power[band];
        result.db[band] = original > 0 && p > 0 ? 10*Math.log10(p/original) : null;
      }
      result.changedEvents = test.filter(([a,b]) =>
        y.subarray(a,b).some((v,i) => v !== raw[a+i])).length;
    }
    const edits = ranges(raw,y);
    const changed = edits.reduce((n,[a,b])=>n+b-a,0);
    methods[key] = { ...result, changed, coverage:changed/raw.length, ranges:edits };
  }
  add("raw",raw);
  add("BP",denoise(raw,fs,100,"bandpass"));
  add("ICA",ica);
  add("EOG",fit.indices.length && !fit.report.skipped.includes(ch) ? fit.correct(raw,ch) : null);
  for (const mode of ["T","F"]) add("Mix-"+mode,deepDenoise(raw,fs,{mode,strength:100},mix.models));
  add("NC-auto-Mix",automatic);
  return { channel:names[ch], fs, reference:validRef ? names[ref] : null, independent:validRef && independent != null,
    regression:fit.report, test, methods };
}

export async function runBlinkStudy({ record, scan, ch, ica }, progress) {
  const { clean, log } = await autoClean(record,scan,progress);
  const used = new Set();
  if (ica) used.add(record.types.indexOf("EOG"));
  for (const list of [...scan.byLead,scan.events])
    for (const e of list) used.add(e.ocular?.refIndex);
  for (const group of log.groups) {
    for (const e of group.rows) {
      used.add(e.ocular?.refIndex);
      used.add(e.reference?.index);
      used.add(e.eyeEvent?.source);
    }
  }
  const skipped = log.skipped.find(s => s.ch === ch);
  return { ...compareBlinks(record,ch,{ica,automatic:skipped ? null : clean[ch],used}),
    policy:log.policy, funnel:log.funnel, skipped:skipped?.flags };
}
