import test from "node:test";
import assert from "node:assert/strict";
import { noiseEstimate } from "../noise-tcn.js";
import { gate, alphaPeak, estimateWindows, localGate } from "../selective.js";
import { highVarianceWindows } from "../quality.js";
import { references, ris } from "../references.js";

test("run 9 TCN matches Keras output heads and skips flat input", () => {
  const x = Float64Array.from(
    { length: 250 },
    (_, i) => 40 * Math.exp(-(((i - 80) / 15) ** 2)) + Math.cos(0.31 * i),
  );
  const nsr = noiseEstimate(x);
  assert.ok(
    Math.abs(nsr.eog - 9.835269) < 1e-4 && Math.abs(nsr.emg + 11.440658) < 1e-4,
  );
  for (const fs of [100, 125, 256]) {
    const windows = estimateWindows(new Float64Array(8 * fs), fs, 10, []);
    assert.equal(windows.length, 4);
    assert.ok(windows.every((w) => w.nsr === null));
  }
});
test("only matching times and artifact types are eligible across boundaries", () => {
  const raw = new Float64Array(400).fill(10),
    full = new Float64Array(400);
  const regions = [
    { type: "blink", start: 11.8, end: 12.4 },
    { type: "muscle", start: 10, end: 14 },
  ];
  const windows = [10, 12].map((from) => ({
    from,
    regions,
    nsr: { eog: 3, emg: -4 },
  }));
  const { active, output } = gate(raw, full, windows, 3, true);
  assert.equal(
    active.reduce((a, b) => a + b),
    60,
  );
  assert.ok(output.every((v, i) => (i >= 180 && i < 240 ? v < 10 : v === 10)));
  assert.equal(output[200], 0);
  assert.deepEqual(gate(raw, full, windows, 6, false).output, raw);
  assert.ok(raw.every((v) => v === 10));
});
test("fixed SD check rejects no data and ignores partial tail", () => {
  const x = Float64Array.from(
    { length: 450 },
    (_, i) => 1000 + (i % 2 ? 1 : -1) * (i < 200 ? 50 : 51),
  );
  assert.deepEqual(highVarianceWindows(x, 100), [2]);
});
test("spectral screen distinguishes a 10 Hz sine and flatline", () => {
  assert.equal(alphaPeak(new Float64Array(800)), null);
  assert.equal(
    alphaPeak(
      Float64Array.from({ length: 800 }, (_, i) => Math.cos(0.2 * Math.PI * i)),
    ).hz,
    10,
  );
});
test("ten distinct DOI records are exported", () => {
  assert.equal(new Set(references.map((r) => r.doi)).size, 10);
  assert.equal(ris().match(/TY  - JOUR/g).length, 10);
});

test("local detector uses its own intervals independently of external thresholds", () => {
  const x = new Float64Array(800).fill(12),
    y = new Float64Array(800);
  const flags = [{ type: "blink", start: 12, end: 13 }];
  const regions = [
    { type: "muscle", start: 12, end: 13 },
    { type: "blink", start: 12.5, end: 14 },
  ];
  const local = localGate(x, y, flags, regions, 10, false);
  const both = localGate(x, y, flags, regions, 10, true);
  assert.equal(
    local.active.reduce((a, b) => a + b),
    100,
  );
  assert.equal(
    both.active.reduce((a, b) => a + b),
    50,
  );
  assert.deepEqual(localGate(x, y, flags, [], 10, true).output, x);
  assert.equal(both.output[240], 12);
  assert.equal(both.output[260], 0);
  assert.equal(both.output[300], 12);
});
