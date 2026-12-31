// Report offsets only. Use the same 100 Hz event rules as the sleep audit.
import { readFileSync } from "node:fs";
import { rhythms } from "../rhythm.js";

const bytes = readFileSync(0);
const x = new Float32Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/4);
const starts = {slow:[], spindle:[]};
for (let i=0; i+800<=x.length; i+=800) {
  for (const {type,a,b} of rhythms(Float64Array.from(x.subarray(i,i+800)))) {
    if (type === "slow" || type === "spindle")
      starts[type].push(i+Math.max(0,Math.min(600,Math.round((a+b)/2)-100)));
  }
}
console.log(JSON.stringify(starts));
