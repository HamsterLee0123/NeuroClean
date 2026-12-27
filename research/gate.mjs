import { historical } from "./historical.js";
// One 2 s segment per decision. Keep reference and mixture at matching scales.
import { readFileSync } from "node:fs";
import { resample, cnn } from "../preservation.js";
import { gate } from "../selective.js";
import { noiseEstimate } from "../noise-tcn.js";

const cases = JSON.parse(readFileSync(0, "utf8"));
console.log("condition,n,model,threshold_dB,active,full_rrmse,selective_rrmse");
for (const [label, [rows, targets]] of Object.entries(cases)) {
  const scores = rows.map((row, i) => {
    const x = Float64Array.from(row);
    const ref = targets[i];
    const nsr = noiseEstimate(resample(x, 100, 250, 125));
    const error = (signal) =>
      Math.sqrt(
        ref.reduce((s, v, j) => s + (signal[j] - v) ** 2, 0) /
          ref.reduce((s, v) => s + v * v, 0),
      );
    return ["T", "F"].flatMap((k) => {
      const full = cnn(x, k, historical);
      return [-3, 0, 3, 6, 9].map((threshold) => {
        const { output, active } = gate(x, full, [{ nsr }], threshold, false);
        return {
          k,
          threshold,
          active: active[0],
          full: error(full),
          gated: error(output),
        };
      });
    });
  });
  scores[0].forEach(({ k, threshold }, j) => {
    const sum = (key) => scores.reduce((s, row) => s + row[j][key], 0);
    console.log(
      [
        label,
        rows.length,
        k,
        threshold,
        sum("active"),
        sum("full") / rows.length,
        sum("gated") / rows.length,
      ].join(","),
    );
  });
}
