import test from "node:test";
import assert from "node:assert/strict";
import { jointEvidence } from "../joint.js";
import { rhythms, stft, protect } from "../rhythm.js";
import { gate, localGate } from "../selective.js";
import { sleepAudit } from "../model/protection-study.js";

const wave = (fn) => Float64Array.from({ length: 800 }, (_, i) => fn(i / 100));
const tone = (hz, amp = 20) =>
  wave((t) => amp * Math.sin(2 * Math.PI * hz * t));
const x = tone(2),
  flat = new Float64Array(800);
const blink = (start, end) => ({ start, end, type: "blink", confidence: 0.85 });

test("only same-region, same-type, locally overlapping intervals can open either regional gate", () => {
  const rec = {
    channels: [x, x, x, x, x],
    fs: 100,
    names: ["Fp1", "Fp2", "Fp1", "O1", "O2"],
    types: Array(5).fill("EEG"),
  };
  const events = [
    [blink(1, 2)],
    [blink(1.5, 1.75), { ...blink(1.75, 2), type: "muscle" }],
    [blink(1, 2)],
    [blink(1, 2)],
    [blink(1, 2)],
  ];
  const rows = jointEvidence(rec, events, 0, 0, 8);
  const common = rows.filter((e) => e.others.length);
  assert.deepEqual(
    common.map((e) => [e.start, e.end, e.supported]),
    [[1.5, 1.75, true]],
  );
  const local = localGate(x, flat, events[0], common, 0, true);
  const paper = gate(
    x,
    flat,
    [{ nsr: { eog: 2, emg: -1 }, from: 0, regions: common }],
    0,
    true,
  );
  assert.deepEqual(local.active, paper.active);
  assert.equal(
    local.active.reduce((a, b) => a + b),
    25,
  );
});

test("flat references are missing evidence, inverse EOG is valid, negative peer correlation alone is not", () => {
  const neg = x.map((v) => -v);
  const r = {
    fs: 100,
    channels: [x, neg, flat],
    names: ["Fp1", "Fp2", "VEOG"],
    types: ["EEG", "EEG", "EOG"],
  };
  const events = [[blink(3, 4)], [blink(3, 4)], []];
  const check = () => jointEvidence(r, events, 0, 2, 6)[0];
  assert.equal(check().reference.r, null);
  assert.equal(check().supported, false);
  r.channels[2] = neg;
  assert.equal(check().supported, true);
  r.channels[1] = x;
  r.channels[2] = tone(8);
  assert.equal(check().supported, false);
});

test("STFT integrates to tone variance and locates its peak", () => {
  const frames = stft(tone(10));
  assert.equal(frames.length, 71);
  for (const p of frames) {
    assert.equal(p.indexOf(Math.max(...p)) + 1, 10);
    assert.ok(Math.abs(p.reduce((a, b) => a + b) - 200) < 1e-7);
  }
});

test("a sustained 12 Hz oscillation alone does not imply a spindle", () => {
  assert.deepEqual(rhythms(flat), []);
  assert.deepEqual(
    rhythms(tone(12)).map((e) => e.type),
    ["alpha"],
  );
  const burst = wave(
    (t) =>
      40 *
      Math.cos(2 * Math.PI * 14 * t) *
      Math.exp(-0.5 * ((t - 4) / 0.25) ** 2),
  );
  const [spindle] = rhythms(burst).filter((e) => e.type === "spindle");
  assert.ok(
    Math.abs(spindle.hz - 14) < 0.4 && spindle.a < 400 && spindle.b > 400,
  );
  assert.ok(rhythms(tone(1, 60)).some((e) => e.type === "slow"));
});

test("conflicts and insufficient evidence override correction, with nonzero time origin", () => {
  const input = flat.map(() => 10);
  const flags = [
    { ...blink(11, 13), supported: true },
    { type: "muscle", start: 11.5, end: 12, supported: false },
  ];
  const c = protect(input, flat, 10, flags, [{ a: 180, b: 250 }]);
  for (let i = 0; i < 800; i++) {
    const apply = (i >= 100 && i < 150) || (i >= 250 && i < 300);
    assert.equal(c.active[i], +apply);
    assert.equal(c.conflict[i], +(i >= 180 && i < 250));
    if (!apply) assert.equal(input[i], c.output[i]);
  }
  assert.equal(c.output[120], 0);
  assert.equal(input[120], 10);
});

test("paired sleep results are averages of ten subjects, not independent window counts", () => {
  for (const trials of Object.values(sleepAudit))
    for (const { subjects, means, paired } of trials) {
      assert.equal(subjects.length, 10);
      means.forEach((m, j) =>
        assert.ok(
          Math.abs(m - subjects.reduce((s, row) => s + row[j] / 10, 0)) < 1e-9,
        ),
      );
      assert.ok(Math.abs(paired[0] - (means[4] - means[3])) < 1e-9);
    }
});
