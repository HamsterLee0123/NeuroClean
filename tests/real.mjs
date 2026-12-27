import test from "node:test";
import assert from "node:assert/strict";
import { predict, reviewedPatch, review } from "../preservation.js";
import { electrodeLayout, scanChannel, sharedEvents } from "../detector.js";
import { positions } from "../electrodes.js";
import { sleepReal } from "../model/real-sleep.js";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

test("the real-input weights reproduce independent PyTorch forward passes", () => {
  // Deterministic unit-test vector only. No training or scoring on this signal.
  const x = Float64Array.from({ length: 200 }, (_, i) => ((i * 17) % 31) - 15);
  const expected = {
    F: [-14.377679, 3.128769, 5.79794, -11.057386],
    T: [-13.481222, 3.884058, 6.256109, -10.700754],
    cnn: [-13.90744, 5.17809, 6.87045, -12.159454],
    unet: [-13.715049, 2.549469, 4.164354, -7.985725],
    mlp: [-8.37855, 3.995101, 6.196731, -5.685338],
  };
  for (const [kind, values] of Object.entries(expected)) {
    const y = predict(x, kind);
    [0, 59, 143, 199].forEach((n, i) =>
      assert.ok(Math.abs(y[n] - values[i]) < 1e-5, kind),
    );
  }
});

test("the sleep audit uses the deployed reconstruction weights", () => {
  const bytes = readFileSync(new URL("../model/real.js", import.meta.url));
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    sleepReal.weights_sha256,
  );
  assert.equal(sleepReal.epochs, 9913);
  assert.equal(new Set(sleepReal.test_groups.flat()).size, 10);
});

test("montage selection respects reference, duplicates, unknown and auxiliary leads", () => {
  const names = ["EEG Fp1-REF", "CP2", "T3", "T7", "Cz", "F13", "Extra"];
  const types = names.map((_, i) => (i === 4 ? "ECG" : "EEG"));
  const ids = (standard) =>
    electrodeLayout({ names, types, standard })
      .filter(Boolean)
      .map((s) => s.id);
  assert.deepEqual(ids("10-20"), ["FP1", "T7"]);
  assert.deepEqual(ids("10-10"), ["FP1", "CP2", "T7"]);
  assert.deepEqual(ids("10-5"), ids("10-10"));
  assert.deepEqual(ids("other"), []);
  const all = [...positions.keys()];
  assert.ok(all.length >= 64);
  assert.equal(
    electrodeLayout({
      names: all,
      types: all.map(() => "EEG"),
      standard: "10-10",
    }).filter(Boolean).length,
    all.length,
  );
  assert.equal(new Set([...positions.values()].map(String)).size, all.length);
});

test("only the chosen event's CNN-F residual is written on the original time grid", () => {
  const input = Float64Array.from({ length: 800 }, (_, i) => i / 2);
  const waves = [input, null, null, input.map((v) => v - 10)];
  for (const fs of [100, 250, 500, 1024]) {
    const raw = Float32Array.from(
      { length: 8 * fs },
      (_, i) => 3000 + Math.cos(i),
    );
    const copy = raw.slice();
    const a = Math.round(fs * 1.152),
      b = Math.round(fs * 1.628);
    const event = { start: a / fs, end: b / fs, score: 0.8 };
    const { from, to, samples } = reviewedPatch(raw, fs, waves, event);
    assert.deepEqual([from, to, samples.length], [a, b, b - a]);
    assert.deepEqual(raw, copy);
    const output = raw.slice();
    output.set(samples, from);
    assert.deepEqual(output.subarray(0, a), raw.subarray(0, a));
    assert.deepEqual(output.subarray(b), raw.subarray(b));
    assert.equal(
      output[a + Math.round(fs * 0.2)],
      raw[a + Math.round(fs * 0.2)] - 10,
    );
    if (fs === 100) {
      const preview = review(waves, [event], [3]);
      for (let i = 0; i < raw.length; i++)
        assert.ok(
          Math.abs(output[i] - raw[i] - (preview[i] - input[i])) < 0.0002,
        );
    }
    assert.throws(() =>
      reviewedPatch(raw, fs, waves, { ...event, score: null }),
    );
  }
});

test("persistent high-frequency alarms abstain without masking independent blink candidates", () => {
  const fs = 250;
  const x = Float64Array.from(
    { length: 10 * fs },
    (_, i) =>
      100 * Math.sin((2 * Math.PI * 38 * i) / fs) +
      800 * Math.exp(-0.5 * ((i / fs - 4) / 0.09) ** 2),
  );
  const { events, muscleWarning } = scanChannel(x, fs);
  assert.ok(muscleWarning >= 0.8);
  assert.ok(
    events.some((e) => e.type === "blink" && e.start <= 4 && e.end > 4),
  );
  assert.ok(!events.some((e) => e.type === "muscle"));
});

test("regional event timing requires a recognized pair", () => {
  const lead = new Float32Array(2500);
  const record = {
    fs: 250,
    names: ["FC1", "FC2"],
    types: ["EEG", "EEG"],
    channels: [lead, lead],
  };
  const hits = [
    [{ type: "blink", start: 1, end: 1.5 }],
    [{ type: "blink", start: 1, end: 1.5 }],
  ];
  assert.equal(sharedEvents(hits, { ...record, standard: "10-10" }).length, 1);
  assert.deepEqual(sharedEvents(hits, { ...record, standard: "10-20" }), []);
  assert.deepEqual(sharedEvents(hits, { ...record, standard: "other" }), []);
});
