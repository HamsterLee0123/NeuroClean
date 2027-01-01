// Research only. Fail closed if a production gate or anchor has changed.
import { registerHooks } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { inspect, eegQuality, qualityAt } from "../../quality.js";
import { scanChannel } from "../../detector.js";
import { lockedMetrics } from "../../blink-study.js";
import { trace } from "../../joint.js";
import { rhythms, stft } from "../../rhythm.js";
import { mix } from "../../model/mix.js";
import { deepDenoise, powers, resample } from "../../preservation.js";

const url = new URL("../../auto-clean.js", import.meta.url).href;
const source = readFileSync(new URL(url), "utf8");
if (
  createHash("sha256").update(source).digest("hex") !==
  "6843b313a08800437862ef04236a5068d92518bfbb15e76ae6c94c811040a172"
)
  throw Error("Baseline changed");
// Save the simultaneous muscle/high-frequency marks for isolated probes.
const patches = {
  B: [["blinkEvents(record,list,ch)", "front.includes(ch) ? list : blinkEvents(record,list,ch)"]],
  C: [["if (conflicts.length)", "if (false)"]],
  D: [["if (!Number.isFinite(w.before?.[head]) || w.before[head] < policy.nsrDb)", "if (false)"]],
  E: [
    ["attempt.failed.push(head);", "void 0;"],
    ["!Number.isFinite(residual) ||\n              residual >= frame.before[k]", "false"],
  ],
  F: [
    [
      "return { before, after, reduction",
      "failed.length = efficacyFailures; return { before, after, reduction",
    ],
    ["return guard;", "guard.failed = []; return guard;"],
  ],
};
const { names, n, windows, path } = JSON.parse(process.argv[2]);
const fs = 500,
  front = ["FP1", "FP2"].map((k) => names.indexOf(k));
const bytes = readFileSync(0);
const data = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
const channels = names.map((_, i) => data.subarray(i * n, (i + 1) * n));
const record = inspect({ fs, names, channels, units: names.map(() => "μV") });
const real = names.includes("HEOG R");
if (real) {
  for (let i = 29; i < 32; i++) {
    channels[i] = data.subarray((i + 3) * n, (i + 4) * n);
    record.qc[i] = eegQuality(channels[i], fs, 0, null, record.qc[i].localQC);
  }
  record.types[29] = record.types[30] = "AUX";
}
const warnings = [];
const byLead = channels.map((x, i) => {
  if (record.types[i] !== "EEG") return [];
  const { events, muscleWarning } = scanChannel(x, fs);
  if (muscleWarning != null) warnings.push({ channel: i, muscleCoverage: muscleWarning });
  return events;
});
registerHooks({
  load(id, ctx, next) {
    if (!id.startsWith(url + "?arm=")) return next(id, ctx);
    let code = source;
    const loop = "for (const [i, ch] of eligible.entries()) {";
    const capture = "const list = byLead[ch],";
    for (const [old, replacement] of [
      [loop, loop + " if(!front.includes(ch)) continue;"],
      [capture, "marks.set(ch,byLead[ch]); " + capture],
      ...(patches[id.at(-1)] ?? []),
    ]) {
      if (code.split(old).length !== 2) throw Error(old);
      code = code.replace(old, replacement);
    }
    return {
      shortCircuit: true,
      format: "module",
      source:
        code +
        "\nconst front=" +
        JSON.stringify(front) +
        "; export const marks=new Map(); export {effect, centered, nsr, contextCheck, ocularAxis, background};",
    };
  },
});
const { effect, centered, nsr, contextCheck, ocularAxis, background } = await import(url + "?arm=A");
const open = channels.map((x) => x.slice());
const cache = new Map();
// Isolated probes run all checks even when the serial pipeline stops early.
// Actual attempts, including previous and neighboring edits, are saved separately.
function probe(ch, base, e, forced, list) {
  const cross = list.filter((mark) => mark.type !== "blink" && mark.end > e.start && mark.start < e.end);
  const strong = Math.abs(e.reference?.r) >= 0.65;
  const spatial = e.ocular?.paired && e.ocular.regional && e.ocular.fdi > 0;
  const high =
    cross.length > 0 &&
    strong &&
    e.eyeEvent.source === e.reference?.index &&
    cross.every((v) => v.emg?.lane === "high");
  e = { ...e, highOverlap: high };
  const a = Math.round(fs * e.start) - base,
    b = Math.round(fs * e.end) - base;
  const raw = channels[ch].subarray(base, base + 4000);
  const key = ch + "-" + base;
  if (!cache.has(key)) {
    const analysis = centered(raw),
      input = resample(analysis, fs),
      frames = stft(input);
    const cnn = deepDenoise(analysis, fs, { mode: "F", strength: 100 }, mix.models);
    cache.set(key, { analysis, input, frames, marks: rhythms(input, frames), cnn });
  }
  const { analysis, input, frames, marks, cnn } = cache.get(key);
  const conflict = marks.filter((m) => m.a * 5 < b && m.b * 5 > a).map((m) => m.type);
  const pos = Math.max(0, Math.min(n - 1000, fs * Math.ceil((e.start + e.end) / 2 - 1.5))) - base;
  const before = nsr(raw, fs, pos)?.eog;
  const axis = ocularAxis(e, channels, fs);
  const delta = (x) => powers(resample(centered(background(x, base, [axis])), fs)).Delta;
  const doses = [25, 50, 75, 100].map((strength) => {
    const trial = raw.slice();
    let sum = 0,
      peak = 0;
    for (let t = a; t < b; t++) {
      const m = (1 - Math.cos(Math.PI * Math.min(1, (t - a) / 25, (b - 1 - t) / 25))) / 2;
      trial[t] = raw[t] + (strength / 100) * m * (cnn[t] - analysis[t]);
      const d = trial[t] - raw[t];
      sum += d * d;
      peak = Math.max(peak, Math.abs(d));
    }
    if (forced && strength === 100) open[ch].set(trial.subarray(a, b), base + a);
    const check = effect(raw, trial, fs, a, b, e, channels, base, axis);
    const db = axis ? 10 * Math.log10((delta(trial) + 1e-10) / (delta(raw) + 1e-10)) : undefined;
    const guard = contextCheck(input, resample(centered(trial), fs), marks, frames, db);
    const after = nsr(trial, fs, pos)?.eog;
    return {
      strength,
      rms: Math.sqrt(sum / (b - a)),
      peak,
      after,
      post: !(after < before),
      projection: check.projection,
      failed: [...new Set([...check.failed, ...guard.failed])],
    };
  });
  return {
    conflict,
    before,
    doses,
    mixed: !!cross.length && !high,
    high,
    qc: e.localRisk > 1 || (e.localRisk === 1 && !e.strongEye),
    windowQC: qualityAt(record.qc[ch], (base + pos) / fs, (base + pos) / fs + 2) > 1,
    persistent: e.needsReference,
    spatialRule: !!spatial,
    mixEvidence: !!(e.ocular?.supported && (strong || spatial)),
  };
}
const logs = {},
  outputs = [],
  metrics = {};
for (const arm of "0ABCDEFG") {
  let clean = arm === "G" ? open : channels;
  if ("ABCDEF".includes(arm)) {
    const scan = structuredClone({ byLead, warnings, events: [] });
    if (arm === "B")
      for (const ch of front) {
        scan.byLead[ch] = [
          ...scan.byLead[ch].filter((e) => e.type !== "blink"),
          ...windows.map(([a, b]) => ({
            type: "blink",
            start: a / fs,
            end: b / fs,
            confidence: 1,
            eyeEvent: { source: names.indexOf("VEOG L") },
          })),
        ].sort((a, b) => a.start - b.start);
      }
    const api = await import(url + "?arm=" + arm);
    const result = await api.autoClean(record, scan, () => {});
    clean = result.clean;
    logs[arm] = result.log.groups.flatMap(({ ch, start, rows }) =>
      rows
        .filter((e) => e.type === "blink")
        .map((e) => ({
          lead: names[ch],
          base: Math.round(start * fs),
          a: Math.round(e.start * fs),
          b: Math.round(e.end * fs),
          reason: e.reason,
          applied: !!e.changed,
          strength: e.strength,
          ref: e.reference?.r,
          spatial: e.spatial,
          paired: e.ocular?.paired,
          ocular: e.ocular?.supported,
          supported: e.supported,
          high: e.highOverlap,
          rhythms: e.rhythms,
          nsr: result.log.tcn[ch].find((f) => f.sample === fs * e.window)?.nsr?.eog,
          attempts: e.attempts?.map((t) => ({
            strength: t.strength,
            after: t.nsrAfter,
            projection: t.projection,
            failed: t.failed,
          })),
          isolated:
            arm === "B" ||
            (arm === "A" && e.eyeEvent && windows.some(([a, b]) => e.start * fs < b && e.end * fs > a))
              ? probe(ch, Math.round(start * fs), e, arm === "B", api.marks.get(ch))
              : undefined,
        })),
    );
  }
  for (const ch of front) {
    outputs.push(Buffer.from(clean[ch].buffer, clean[ch].byteOffset, 4 * n));
    if (real) {
      const held = trace(channels[29], fs, "blink");
      const v = lockedMetrics(clean[ch], fs, windows, held);
      v.events = windows.map((w) => {
        const { lockedUv, absR } = lockedMetrics(clean[ch], fs, [w], held);
        return { lockedUv, absR };
      });
      metrics[arm + names[ch]] = v;
    }
  }
}
writeFileSync(path + ".bin", Buffer.concat(outputs));
writeFileSync(path + ".json", JSON.stringify({ logs, metrics }));
