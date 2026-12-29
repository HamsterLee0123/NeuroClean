import { readFileSync } from "node:fs";
const { eye2 } = await import(
  process.argv.includes("--aligned")
    ? "../../model/eye2b.js"
    : "../../model/eye2.js"
);
import { propose, decide } from "../../eye2.js";
import { eyeBlock } from "../../local-eye.js";

const data = readFileSync(0);
const src = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
const n = src.length / 3200;
const outputs = Array.from({ length: 5 }, () => new Float32Array(n * 800));
const counts = [0, 0, 0, 0, 0];
for (let i = 0; i < n; i++) {
  const rows = Array.from({ length: 4 }, (_, k) =>
    Float64Array.from(
      src.subarray(i * 3200 + 800 * k, i * 3200 + 800 * (k + 1)),
    ),
  );
  const [x] = rows;
  const p = propose(rows, eye2);
  const { residual, logs } = decide(p, eye2.policy);
  const offset = 800 * i;
  outputs[2].set(
    x.map((v, j) => v - residual[j]),
    offset,
  );
  outputs[3].set(
    x.map((_, j) => p.scores[Math.floor(j / 25)]),
    offset,
  );
  const record = {
    channels: rows,
    fs: 100,
    names: ["F3", "Fz", "Pz", "VEOG"],
    types: ["EEG", "EEG", "EEG", "EOG"],
  };
  for (let j = 0; j < 4; j++) {
    counts[logs[j].strength * 4]++;
    const b = eyeBlock(x.subarray(j * 200, j * 200 + 200), 100, {
      record,
      ch: 0,
      start: j * 2,
    });
    outputs[0].set(b.full, offset + j * 200);
    outputs[1].set(b.predicted, offset + j * 200);
    outputs[4].set(
      Float32Array.from(
        { length: 200 },
        (_, t) => b.log.bins[Math.floor(t / 25)].eog,
      ),
      offset + j * 200,
    );
  }
}
for (const y of outputs) process.stdout.write(Buffer.from(y.buffer));
console.error(JSON.stringify(counts));
