import { readFileSync } from "node:fs";
import { inspect, eegQuality } from "../quality.js";
import { scanChannel } from "../detector.js";
import { autoClean } from "../auto-clean.js";
import { compareBlinks } from "../blink-study.js";
import { correlation } from "../joint.js";
import { checkEOG } from "../eog-regression.js";

const names = JSON.parse(process.argv[2]);
const bytes = readFileSync(0);
const data = new Float32Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/4);
const n = 64*500;
const channels = names.map((_,i)=>data.subarray(i*n,(i+1)*n));
const record = inspect({fs:500,names,channels,units:names.map(()=>"μV")});
const hold = names.indexOf("HEOG R"), primary = names.indexOf("VEOG L");
if (process.argv[3] === "hp") {
  for (let i=29;i<32;i++) {
    channels[i] = data.subarray((i+5)*n,(i+6)*n);
    record.qc[i] = eegQuality(channels[i],500,0,null,record.qc[i].localQC);
  }
}
const whole = process.argv[3] === "whole";
const eligible = checkEOG(record,!whole).valid.includes(hold) &&
  Math.abs(correlation(channels[hold],channels[primary],0,n)) < .99999;
record.types[hold] = record.types[names.indexOf("HEOG L")] = "AUX";
const warnings = [];
const byLead = channels.map((x,i)=>{
  if (record.types[i] !== "EEG") return [];
  const { events, muscleWarning } = scanChannel(x,500);
  if (muscleWarning != null) warnings.push({channel:i,muscleCoverage:muscleWarning});
  return events;
});
const { clean, log } = await autoClean(record,{ byLead, warnings, events:[] },()=>{});
const strict = whole && checkEOG(record);
if (whole && !strict.valid.length) record.types[primary] = "AUX";
const leads = ["FP1","FP2"].map((name,index)=>{
  const ch = names.indexOf(name);
  const offset = (names.length+index)*n;
  const row = compareBlinks(record,ch,{automatic:clean[ch],ica:data.subarray(offset,offset+n),
    used:new Set([primary]),heldOut:eligible ? hold : undefined});
  if (whole) row.regression.excluded = strict.excluded;
  for (const m of Object.values(row.methods)) if (m) { delete m.ranges; delete m.power; }
  return row;
});
const trials = log.groups.flatMap(g => g.rows.flatMap(e => e.attempts ?? []));
console.log(JSON.stringify({leads, funnel:log.funnel, fidelity:log.policy.fidelity,
  adjustedTrials:trials.filter(a => a.eogAdjusted).length,
  adjustedDeltaChecks:trials.filter(a => a.backgroundDeltaDb != null).length}));
