import test from "node:test";
import assert from "node:assert/strict";
import { waveScale } from "../scale.js";

test("offset traces share gain without changing samples", () => {
  const raw = Float32Array.of(-2520, -2500, -2480);
  const before = raw.slice();
  const traces = [raw, [-10, 8]];
  const { centers, radius } = waveScale(traces);
  assert.deepEqual(centers, [-2500, 0]);
  assert.ok(radius >= 20 && radius < 30);
  const zero = waveScale(traces, false);
  assert.deepEqual(zero.centers, [0, 0]);
  assert.ok(zero.radius >= 2520);
  assert.deepEqual(raw, before);
});

test("flat channels stay flat and the waiting plot has a valid scale", () => {
  const { centers, radius } = waveScale([[3000, 3000], null]);
  assert.deepEqual(centers, [3000, 0]);
  assert.ok(Number.isFinite(radius) && radius > 0);
});
