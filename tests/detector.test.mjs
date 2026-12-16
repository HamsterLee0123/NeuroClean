import test from "node:test";
import assert from "node:assert/strict";
import { demo } from "../signal.js";
import { detectArtifacts } from "../detector.js";

for (const id of ["blink", "muscle", "line", "spike", "drift", "ecg"]) {
  test(`detector distinguishes the first channel of the ${id} example`, () => {
    const { channels, fs } = demo(id);
    const input = channels[0];
    const before = input.slice();
    const events = detectArtifacts(input, fs);
    assert.deepEqual(input, before);
    if (id === "blink" || id === "muscle") {
      assert.ok(events.length > 0);
      for (const e of events) {
        assert.equal(e.type, id);
        assert.ok(
          e.start >= 0 && e.end > e.start && e.end <= input.length / fs,
        );
        assert.ok(e.confidence >= 0.5 && e.confidence <= 1);
      }
    } else {
      assert.deepEqual(events, []);
    }
  });
}

test("overlapping blink and muscle bursts can trigger both classifiers", () => {
  for (const fs of [256, 512]) {
    const wave = Float32Array.from({ length: 5 * fs }, (_, i) => {
      const t = i / fs;
      const sine = (hz) => Math.sin(2 * Math.PI * hz * t);
      const burst = Math.exp(-0.5 * ((t - 2) / 0.1) ** 2);
      return (
        10 * sine(10) +
        burst * (120 + 20 * sine(32) + 30 * Math.cos(2 * Math.PI * 73 * t))
      );
    });
    const events = detectArtifacts(wave, fs);
    for (const type of ["blink", "muscle"]) {
      assert.ok(
        events.some((e) => e.type === type && e.start < 2 && e.end > 2),
      );
    }
  }
});

test("low sampling rates allow blink detection without reporting muscle", () => {
  const fs = 64;
  const raw = Float32Array.from(
    { length: 5 * fs + 1 },
    (_, i) =>
      120 * Math.exp(-0.5 * ((i / fs - 2) / 0.1) ** 2) + 8 * Math.sin(i * 2.9),
  );
  const events = detectArtifacts(raw, fs);
  assert.ok(events.some((e) => e.type === "blink"));
  assert.ok(!events.some((e) => e.type === "muscle"));
});
