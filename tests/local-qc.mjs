import test from "node:test";
import assert from "node:assert/strict";
import { inspect, eegQuality, qualityAt } from "../quality.js";
import { autoClean } from "../auto-clean.js";
import { demo } from "../signal.js";
import { scanChannel } from "../detector.js";

// Software probes only, never used for training or accuracy estimates.
const fs = 256;
const wave = demo("blink")
  .reference[0].slice(0, 8 * fs)
  .map(
    (v, i) =>
      v -
      120 * Math.exp(-Math.abs(i / fs - 2.18) / (i / fs < 2.18 ? 0.025 : 0.15)),
  );
function record(names, channels) {
  return inspect({ fs, names, channels, units: names.map(() => "μV") });
}
function clean(r, byLead = r.channels.map((x) => scanChannel(x, fs).events)) {
  return autoClean(r, { byLead, events: [], warnings: [] }, () => {}, undefined, "NC-auto-2.4");
}

test("opposite DC offsets preserve candidate decisions and native baselines", async () => {
  const r = record(
    ["Fp1", "Fp2"],
    [wave.map((x) => x - 3500), wave.map((x) => x + 2200)],
  );
  const before = r.channels.map((x) => x.slice());
  const result = await clean(r);
  assert.equal(result.log.skipped.length, 0);
  assert.equal(result.log.affected, 2);
  assert.deepEqual(r.channels, before);
  assert.deepEqual(r.qc[0].localQC, []);
  assert.ok(result.log.tcn[0].some((w) => w.nsr));
  assert.ok(result.log.tcn[0].some((w) => !("nsr" in w)));
  result.clean[0].forEach((v, i) => {
    assert.ok(Math.abs(result.clean[1][i] - v - 5700) < 0.01);
    if (i < fs || i >= 3 * fs) assert.equal(v, before[0][i]);
  });
});

test("local loss and clipping do not block a distant blink on the same lead", async () => {
  const x = new Float32Array(fs * 16);
  x.set(wave);
  x.set(wave, 8 * fs);
  x.fill(4500, 12 * fs, 12 * fs + 20);
  x.fill(0, 14 * fs, 15 * fs);
  const r = record(["Fp1", "Fp2"], [x, x.slice()]);
  const { log, clean: y } = await clean(r);
  assert.equal(log.affected, 2);
  assert.equal(qualityAt(r.qc[0], 12, 12.01), 3);
  assert.equal(qualityAt(r.qc[0], 14.5, 14.6), 4);
  assert.ok(log.groups.some((g) => g.rows.some((e) => e.reason === "localQC")));
  assert.deepEqual(y[0].slice(11 * fs), x.slice(11 * fs));
});

test("hard spikes and EDF rails override amplitude warnings, including partial tails", () => {
  const x = wave.slice(0, -1);
  x[fs] = 750;
  x[fs * 3] = 1500;
  const q = eegQuality(x, fs, 1, new Set([31]));
  assert.equal(qualityAt(q, 1, 1.1), 1);
  assert.equal(qualityAt(q, 3, 3.1), 2);
  assert.equal(qualityAt(q, 5, 6), 0);
  assert.equal(qualityAt(q, 7.99, 8), 5);
  assert.equal(q.localQC.at(-1).end, x.length / fs);
});

test("large ocular marks need independent EOG, frontal support and no protected overlap", async () => {
  const x = wave.map((v) => v * 5);
  const back = wave.map((v) => v / 10);
  let r = record(
    ["Fp1", "Fp2", "O1", "O2", "EOG"],
    [x, x.slice(), back, back.slice(), wave.slice()],
  );
  const blink = { type: "blink", start: 2.125, end: 2.25, confidence: 0.99 };
  const check = async (emg) => {
    const { log } = await clean(r, [
      [blink, { ...blink, type: "muscle", emg }],
      [blink],
      [],
      [],
      [],
    ]);
    return log.groups
      .find((g) => g.ch === 0)
      .rows.find((e) => e.type === "blink");
  };
  const uncertain = await check({});
  assert.equal(uncertain.highOverlap, true);
  assert.equal(uncertain.quality, "局部大振幅");
  assert.equal(uncertain.reason, "rhythm");
  assert.ok(uncertain.rhythms.includes("slow"));
  assert.equal((await check({ peak: true })).reason, "mixed");
  assert.equal((await check({ broad: true, burst: true })).reason, "mixed");
  r.types[4] = "AUX";
  assert.equal((await check({})).reason, "localQC");
  r = record(r.names, [wave, wave.slice(), back, back.slice(), wave.slice()]);
  const small = await check({});
  assert.ok(small.attempts.every((t) => Number.isFinite(t.highChange)));
  assert.ok(
    small.attempts.every(
      (t) => t.highChange <= 0.05 || t.failed.includes("highChange"),
    ),
  );
});

import { referenceLead } from "../joint.js";
import { localChanges } from "../auto-clean.js";
import { stft } from "../rhythm.js";

test("blink reference uses channel metadata and local integrity, not largest correlation", () => {
  const r = record(
    ["Fp1", "HEOG R", "VEOG L"],
    [wave, wave.slice(), wave.slice()],
  );
  assert.equal(referenceLead(r, "EOG", 1, 2), 2);
  r.qc[2].localQC = [{ start: 1, end: 2, level: 4 }];
  assert.equal(referenceLead(r, "EOG", 1, 2), 1);
  assert.equal(referenceLead(r, "EOG", 2, 3), 2);
});

test("one second power checks expose brief loss and preserve the input frames", () => {
  const x = Float64Array.from({ length: 800 }, (_, i) =>
    Math.sin((i * 2 * Math.PI * 12) / 100),
  );
  const y = x.map((v, i) => (i >= 300 && i < 400 ? v / 2 : v));
  const before = stft(x);
  const local = localChanges(before, stft(y));
  assert.ok(local.Sigma.min < -6 && local.Alpha.min < -6);
  assert.equal(localChanges(before, before).Beta.max, 0);
});
