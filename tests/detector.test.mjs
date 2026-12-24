import test from "node:test";
import assert from "node:assert/strict";
import { demo } from "../signal.js";
import { detectArtifacts, sharedEvents } from "../detector.js";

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

test("regional concurrence uses synchronous EEG support, not reference channels or successive leads", () => {
  const e = (start, end, type = "blink") => ({ type, start, end });
  const r = {
    fs: 256,
    channels: [new Float32Array(256)],
    types: ["EEG", "EEG", "EEG", "EOG", "EEG"],
    names: ["Fp1", "EEG Fp2-REF", "C3", "EOG", "F3"],
  };
  const rows = [
    [e(0, 0.5)],
    [e(0.25, 0.5)],
    [e(0.375, 0.75)],
    [e(0, 1)],
    [e(0.5, 0.875, "muscle")],
  ];
  assert.deepEqual(sharedEvents(rows, r), [
    {
      start: 0.25,
      end: 0.5,
      peak: 0.375,
      hits: 3,
      area: "额区",
      support: 2,
      share: 2 / 3,
      type: "blink",
    },
  ]);
});

test("a pair across unrelated regions or types cannot create a regional event", () => {
  const record = {
    fs: 100,
    channels: [new Float32Array(200)],
    types: ["EEG", "EEG", "EEG"],
    names: ["Fp1", "Fp2", "O1"],
  };
  const eye = { type: "blink", start: 0, end: 0.13 };
  const muscle = { ...eye, type: "muscle" };
  assert.deepEqual(sharedEvents([[eye], [muscle], [eye]], record), []);
});

test("a small group can lead the review even if a larger group has more votes", () => {
  const names = ["Fp1", "Fp2", "F3", "F4", "T7", "T8"];
  const record = {
    fs: 100,
    channels: [new Float32Array(200)],
    types: names.map(() => "EEG"),
    names,
  };
  const hit = { type: "muscle", start: 1.95, end: 2 };
  const [event] = sharedEvents(
    names.map((n) => (n === "F4" ? [] : [hit])),
    record,
  );
  assert.equal(event.area, "颞区");
  assert.equal(event.share, 1);
  assert.equal(event.hits, 5);
  assert.equal(event.end, 2);
});
