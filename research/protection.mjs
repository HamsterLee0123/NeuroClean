// Same detector and gate as an isolated 8 s browser import. No sleep labels here.
import { readFileSync } from "node:fs";
import { detectArtifacts } from "../detector.js";
import { jointEvidence } from "../joint.js";
import { cnn, powers } from "../preservation.js";
import { localGate } from "../selective.js";
import { rhythms, protect } from "../rhythm.js";

const data = JSON.parse(readFileSync(0, "utf8"));
function trial([eeg, eog], sign) {
  const pulse = (i) => sign * Math.exp(-0.5 * ((i - 400) / 13) ** 2);
  const x = Float64Array.from(eeg, (v, i) => v + 100 * pulse(i));
  const r = Float64Array.from(eog, (v, i) => v + 150 * pulse(i));
  const record = {
    fs: 100,
    names: ["Fpz-Cz", "EOG"],
    types: ["EEG", "EOG"],
    channels: [x, r],
  };
  const events = detectArtifacts(x, 100);
  const evidence = jointEvidence(record, [events, []], 0, 0, 8);
  const full = cnn(x, "F");
  const local = localGate(x, full, events, [], 0, false).output;
  const joint = protect(x, full, 0, evidence, []).output;
  const guarded = protect(x, full, 0, evidence, rhythms(x)).output;
  const energy = eeg.reduce((s, v) => s + v * v, 0);
  if (!energy) throw Error("No baseline energy");
  const baseline = powers(Float64Array.from(eeg)).Delta;
  return [x, full, local, joint, guarded].map((y) => [
    Math.sqrt(y.reduce((s, v, i) => s + (v - eeg[i]) ** 2, 0) / energy),
    10 * Math.log10(powers(y).Delta / baseline),
  ]);
}
console.log(
  JSON.stringify(
    data.map((pair) => [0, 1, -1].map((sign) => trial(pair, sign))),
  ),
);
