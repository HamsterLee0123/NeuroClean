// Research only. Accept a batch of short single leads, or one synchronous recording.
import { readFileSync } from "node:fs";
import { autoClean } from "../auto-clean.js";
import { inspect } from "../quality.js";
import { scanChannel } from "../detector.js";
import { noiseEstimate } from "../noise-tcn.js";
import { deepDenoise, resample } from "../preservation.js";

import { mix } from "../model/mix.js";

const { fs, names, batch, study } = JSON.parse(process.argv[2]);
const bytes = readFileSync(0);
const data = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
const n = data.length / names.length;
const channels = names.map((_, i) => data.subarray(i * n, (i + 1) * n));
const report = { ms: {} };
function emit(method, x, start) {
  report.ms[method] = performance.now() - start;
  for (const signal of x)
    process.stdout.write(
      Buffer.from(signal.buffer, signal.byteOffset, signal.byteLength),
    );
}
for (const mode of ["T", "F"]) {
  const start = performance.now();
  const y = channels.map((x) => deepDenoise(x, fs, { mode, strength: 100 }));
  emit(mode, y, start);
}
const mixed = {};
if (study) {
  for (const mode of ["T", "F"]) {
    const start = performance.now();
    mixed[mode] = channels.map((x) =>
      deepDenoise(x, fs, { mode, strength: 100 }, mix.models),
    );
    emit("Mix-" + mode, mixed[mode], start);
  }
}
if (batch === true) {
  // Exploratory only. The published TCN may have seen EEGdenoiseNet.
  const start = performance.now();
  const y = channels.map((x, i) => {
    const v = noiseEstimate(resample(x, fs, 250, 125));
    if (!v || Math.max(v.eog, v.emg) < 0) return x;
    return study
      ? mixed.F[i]
      : deepDenoise(x, fs, { mode: "F", strength: 100 });
  });
  emit(study ? "TCN-Mix-F" : "TCN-F", y, start);
} else if (!batch) {
  const start = performance.now();
  const r = inspect({ names, channels, fs, units: names.map(() => "μV") });
  const warnings = [];
  const byLead = channels.map((x, channel) => {
    if (r.types[channel] !== "EEG") return [];
    const { events, muscleWarning } = scanChannel(x, fs);
    if (muscleWarning)
      warnings.push({ channel, muscleCoverage: muscleWarning });
    return events;
  });
  const { log, clean } = await autoClean(
    r,
    { byLead, warnings, events: [] },
    () => {}, undefined, "NC-auto-2.4", // Reproduce the published Real-F control.
  );
  report.funnel = log.funnel;
  emit("NC", clean, start);
  // Replay the pre-guard mask without adaptive attenuation or acceptance checks.
  const y = channels.map((x) => x.slice());
  for (const g of log.groups) {
    const rows = g.rows.filter((e) => e.attempts);
    if (!rows.length) continue;
    const base = Math.round(g.start * fs),
      raw = channels[g.ch].subarray(base, base + 8 * fs);
    const mean = raw.reduce((a, b) => a + b, 0) / raw.length;
    const x = Float64Array.from(raw, (v) => v - mean);
    const f = deepDenoise(x, fs, { mode: "F", strength: 100 });
    for (const e of rows) {
      const a = Math.round(e.start * fs) - base,
        b = Math.round(e.end * fs) - base;
      for (let t = a; t < b; t++) {
        const taper =
          (1 -
            Math.cos(
              Math.PI *
                Math.min(1, Math.min(t - a, b - 1 - t) / Math.round(fs * 0.05)),
            )) /
          2;
        y[g.ch][base + t] = raw[t] + taper * (f[t] - x[t]);
      }
    }
  }
  emit("GateReplay", y, start);
}
console.error(JSON.stringify(report));
