import { readFileSync } from "node:fs";
import { eyeBlock, localPolicy } from "../local-eye.js";
import { inspect } from "../quality.js";
const { fs, n, names, masks } = JSON.parse(process.argv[2]);
const data = readFileSync(0);
const x = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
const channels = Array.from({ length: x.length / n }, (_, i) =>
  x.subarray(i * n, (i + 1) * n),
);
// Separate synchronized epochs must have separate QC and reference channels.
const width = names?.length ?? channels.length;
if (channels.length % width) throw Error("Incomplete recording");
let record;
const keys = masks
  ? ["full", "oracle", "predicted", "guarded"]
  : ["full", "predicted", "guarded"];
const outputs = keys.map(() => x.slice());
const stats = { keys, blocks: 0, tried: 0, rollback: 0, detections: [] };
for (const [index, raw] of channels.entries()) {
  const ch = index % width;
  if (ch === 0 && names)
    record = inspect(
      { names, channels: channels.slice(index, index + width), fs },
      { unit: "μV" },
    );
  if (record && record.types[ch] !== "EEG") continue;
  for (let i = 0; i + 2 * fs <= n; i += 2 * fs) {
    const r = eyeBlock(raw.subarray(i, i + 2 * fs), fs, {
      record,
      ch,
      start: i / fs,
      oracle: masks?.[ch],
    });
    keys.forEach((k, j) => outputs[j].set(r[k], index * n + i));
    stats.blocks++;
    stats.tried += Number(r.log.bins.some((b) => b.reason === "try"));
    stats.rollback += Number(r.log.failed.length > 0);
    if (masks)
      stats.detections.push(
        r.log.bins.map((b) =>
          [b.eog, b.emg].map((p, j) => Number(p >= localPolicy.thresholds[j])),
        ),
      );
  }
}
for (const y of outputs) process.stdout.write(Buffer.from(y.buffer));
console.error(JSON.stringify(stats));
