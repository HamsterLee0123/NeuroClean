import { readFileSync, writeFileSync } from "node:fs";
import { propose, decide } from "../../eye2.js";
const dir = process.argv[2];
const suffix = process.argv.includes("--aligned") ? "b" : "";
const model = JSON.parse(readFileSync(dir + "/detector.json"));
const samples = new Float32Array(readFileSync(dir + "/validation.bin").buffer);
const grid = [];
for (const minR of [0.25, 0.5, 0.75])
  for (const maxRisk of [0.15, 0.3, 0.6])
    for (const minGain of [0.05, 0.15, 0.3]) {
      grid.push({ minR, maxRisk, minGain, error: 0 });
    }
for (let i = 0; i < samples.length; i += 4000) {
  const rows = Array.from({ length: 5 }, (_, k) =>
    Float64Array.from(samples.subarray(i + 800 * k, i + 800 * (k + 1))),
  );
  const truth = rows.pop();
  const p = propose(rows, model);
  const energy = rows[0].reduce((s, v, k) => s + (v - truth[k]) ** 2, 0);
  for (const entry of grid) {
    const { residual } = decide(p, entry);
    entry.error +=
      truth.reduce(
        (s, v, k) => s + (v - residual[k]) ** 2 * (v === 0 ? 2 : 1),
        0,
      ) / Math.max(1e-9, energy);
  }
}
grid.sort((a, b) => a.error - b.error);
const { minR, maxRisk, minGain } = grid[0];
model.policy = { minR, maxRisk, minGain };
writeFileSync(
  "model/eye2" + suffix + ".js",
  "export const eye2 = " + JSON.stringify(model) + ";\n",
);
writeFileSync(
  "research/eye2/calibration" + suffix + ".json",
  JSON.stringify(grid, null, 2) + "\n",
);
console.log(model.policy);
