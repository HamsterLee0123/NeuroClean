import test from "node:test";
import assert from "node:assert/strict";
import {
  experiment,
  controlledInputs,
  powers,
  resample,
  review,
  markers,
} from "../preservation.js";
import { explainSummary } from "../research-assistant.js";
const sine = (f, fs = 100) =>
  Float64Array.from({ length: fs * 8 }, (_, i) =>
    Math.sin((i * 2 * Math.PI * f) / fs),
  );
test("100 Hz lab working copy limits aliasing, passes Alpha", () => {
  const rms = (x) =>
    Math.sqrt(x.slice(100, 700).reduce((s, t) => s + t * t, 0) / 600);
  assert.ok(rms(resample(sine(80, 256), 256)) < 0.001);
  assert.ok(Math.abs(rms(resample(sine(10, 256), 256)) - Math.SQRT1_2) < 0.001);
  const p = powers(sine(2));
  assert.ok(Math.abs(p.Delta - 0.5) < 1e-9 && p.Theta < 1e-10);
});
test("controlled injection uses exactly opposite polarities, reference metrics stay absent on recordings", () => {
  const x = sine(2);
  const [_, pos, neg] = controlledInputs(x);
  const power = (t) => t.reduce((s, v) => s + v * v, 0);
  assert.ok(
    Math.abs(power(x.slice(300, 500)) - power(pos.map((v, i) => v - x[i]))) <
      1e-6,
  );
  assert.ok(pos.every((v, i) => Math.abs(v + neg[i] - 2 * x[i]) < 1e-6));
  const { stats } = experiment(x, null, 0.5, 35, false);
  assert.ok(stats.every((s) => s.rrmse === null && s.correlation === null));
  assert.equal(stats[0].C, 0);
  assert.equal(stats[0].R, 1);
  const pulse = experiment(x, null, 0.5, 35, true);
  assert.ok(Math.abs(pulse.stats[0].rrmse - 0.5) < 1e-6);
  const flat = experiment(new Float64Array(800), null, 0.5, 35, false);
  assert.ok(flat.stats.every((s) => s.C === null && s.R === null));
  assert.equal(explainSummary, null);
});
test("manual review protects marked intervals without mutating inputs", () => {
  const raw = new Float64Array(800);
  raw[14] = 155;
  const e = markers(raw, 100).find((m) => m.type === "异常振幅");
  assert.equal(e.peak, 155);
  const clean = raw.map(() => 1);
  const result = review([raw, clean], [e, { start: 0.1, end: 0.2 }], [1, 0]);
  assert.equal(result[14], 155);
  assert.ok(result[0] > 0 && result[0] < 1);
  assert.equal(result[4], 1);
  assert.equal(raw[0], 0);
  assert.equal(result[50], 0);
});
