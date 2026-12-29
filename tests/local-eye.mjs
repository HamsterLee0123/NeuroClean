import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { detectLocal, eyeBlock } from "../local-eye.js";

// Software probes only. No recordings or training augmentation.
const signal = Float64Array.from(
  { length: 200 },
  (_, i) => Math.sin(i * 0.42) + Math.cos(i * 0.17),
);
test("quarter-second detector matches NumPy feature order and MLP scores", () => {
  const ref = [
    0.8082774631, 0.8786731974, 0.8642456427, 0.8365227117, 0.8724503745,
    0.8543016948, 0.852154847, 0.8616114347,
  ];
  const scores = detectLocal(signal);
  assert.equal(scores.length, 8);
  scores.forEach(({ eog, emg }, i) => {
    assert.ok(Math.abs(eog - ref[i]) < 1e-8);
    assert.ok(emg < 2e-9);
  });
});
test("no independent or regional evidence means no correction, even for high scores", () => {
  const record = {
    fs: 100,
    names: ["O1", "O2"],
    types: ["EEG", "EEG"],
    channels: [signal, signal],
  };
  const result = eyeBlock(signal, 100, { record, ch: 0 });
  assert.deepEqual(result.guarded, signal);
  assert.ok(result.log.bins.every((b) => b.reason === "unsupported"));
  record.names = ["Fp1", "Fp2"];
  const frontal = eyeBlock(signal, 100, { record, ch: 0 });
  assert.ok(frontal.log.bins.every((b) => b.eyeRef?.lead === "Fp2"));
  assert.notDeepEqual(frontal.predicted, signal);
  record.qc = [{ flags: ["平直"] }];
  assert.deepEqual(eyeBlock(signal, 100, { record, ch: 0 }).predicted, signal);
});
test("VEOG support follows the reference name and the guard rolls back without mutating input", () => {
  const x = Float32Array.from(
    { length: 200 },
    (_, i) => 100 * Math.sin((i * Math.PI) / 50) + 2 * Math.sin(0.327 * i),
  );
  const copy = x.slice();
  const record = {
    fs: 100,
    names: ["VEOG", "Cz"],
    types: ["EOG", "EEG"],
    channels: [x, x],
  };
  const r = eyeBlock(x, 100, { record, ch: 1 });
  assert.ok(r.log.bins.every((b) => b.eyeRef.reference));
  assert.notDeepEqual(r.predicted, copy);
  assert.ok(r.log.failed.length);
  assert.deepEqual(r.guarded, copy);
  assert.deepEqual(x, copy);
});
test("oracle does not touch native samples outside a labeled quarter-second", () => {
  const x = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i / 30));
  const { oracle } = eyeBlock(x, 500, { oracle: [0, 1, 0, 0, 0, 0, 0, 0] });
  assert.deepEqual(x.slice(0, 126), oracle.slice(0, 126));
  assert.deepEqual(x.slice(249), oracle.slice(249));
  assert.notDeepEqual(x, oracle);
});
test("all test windows, including clean windows and rollbacks, are counted", () => {
  const controls = JSON.parse(
    readFileSync(new URL("../research/eye-controls.json", import.meta.url)),
  );
  assert.equal(controls.length, 13);
  for (const r of controls) {
    assert.equal(r.blocks, 128);
    assert.ok(r.rollback <= r.tried);
    for (const { tp, fp, tn, fn } of Object.values(r.counts))
      assert.equal(tp + fp + tn + fn, 128 * 8);
    if (r.local) assert.equal(r.stats.oracle.outsideRMS, 0);
  }
});
