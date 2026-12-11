import test from "node:test";
import assert from "node:assert/strict";
import { makeArtifactProcessor, targetProblem } from "../artifacts.js";
import { demo, samples, calculateMetrics } from "../signal.js";

const fs = 256;
const series = (fn) =>
  Float32Array.from({ length: fs * 20 }, (_, i) => fn(i / fs));
const sine = (hz, t) => Math.sin(2 * Math.PI * hz * t);
const cfg = (targets) => ({
  targets,
  strength: 85,
  mainsHz: 50,
  ecgChannel: "ECG",
});
const record = (values) => ({ fs, names: ["C3"], channels: [values] });
const apply = (data, config) =>
  data.channels.map(makeArtifactProcessor(data, config));
function amplitude(x, freq, start = fs, end = x.length - fs) {
  let re = 0,
    im = 0;
  for (let i = start; i < end; i++) {
    const a = (2 * Math.PI * freq * i) / fs;
    re += x[i] * Math.cos(a);
    im += x[i] * Math.sin(a);
  }
  return (2 * Math.hypot(re, im)) / (end - start);
}

for (const example of samples.filter((x) => x.target)) {
  test(`${example.id}: lower reference error on the synthetic example`, () => {
    const data = demo(example.id),
      config = cfg([example.target]);
    const clean = apply(data, config);
    assert.ok(calculateMetrics(data, clean).improvement > 3);
    if (example.target === "ecg")
      assert.deepEqual(clean.at(-1), data.channels.at(-1));
    assert.deepEqual(apply(data, { ...config, strength: 0 }), data.channels);
  });
}

test("50 and 60 Hz notches preserve each other and alpha", () => {
  const data = record(
    series((t) => 9 * sine(10, t) + 14 * sine(50, t) + 12 * sine(60, t)),
  );
  for (const hz of [50, 60]) {
    const [clean] = apply(data, {
      ...cfg(["mains"]),
      mainsHz: hz,
      strength: 100,
    });
    assert.ok(amplitude(clean, hz) < 0.1);
    for (const pass of [10, hz === 50 ? 60 : 50])
      assert.ok(
        amplitude(clean, pass) / amplitude(data.channels[0], pass) > 0.98,
      );
  }
});

test("blink and muscle gates leave clean intervals and rhythmic activity intact", () => {
  const baseline = series((t) => 11 * sine(10, t) + 3 * sine(38, t));
  for (const target of ["blink", "muscle", "spike"])
    assert.deepEqual(apply(record(baseline), cfg([target]))[0], baseline);
  const mixed = baseline.map((x, i) => {
    const t = i / fs;
    return (
      x +
      95 * Math.exp(-0.5 * ((t - 4) / 0.09) ** 2) +
      (t >= 10 && t < 11 ? 35 * sine(52, t) : 0)
    );
  });
  const [blink] = apply(record(mixed), cfg(["blink"]));
  const [muscle] = apply(record(mixed), cfg(["muscle"]));
  assert.deepEqual(blink.slice(9 * fs), mixed.slice(9 * fs));
  assert.ok(Math.abs(blink[4 * fs]) < Math.abs(mixed[4 * fs]) * 0.6);
  assert.ok(Math.abs(muscle[4 * fs] - mixed[4 * fs]) < 0.01);
  assert.ok(
    amplitude(muscle, 52, 10 * fs, 11 * fs) <
      amplitude(mixed, 52, 10 * fs, 11 * fs) * 0.4,
  );
});

test("combined cleanup uses a single strength blend and leaves inputs intact", () => {
  const mixed = series(
    (t) => 10 * sine(10, t) + 15 * sine(50, t) + 25 * sine(0.2, t),
  );
  const original = mixed.slice();
  const data = record(mixed),
    options = cfg(["mains", "drift"]);
  const [full] = apply(data, { ...options, strength: 100 });
  const [half] = apply(data, { ...options, strength: 50 });
  assert.deepEqual(mixed, original);
  assert.ok(
    half.every((v, i) => Math.abs(v - (original[i] + full[i]) / 2) < 1e-5),
  );
  assert.ok(amplitude(full, 10) / amplitude(mixed, 10) > 0.98);
  assert.ok(amplitude(full, 50) < 0.1 && amplitude(full, 0.2) < 1);
});

test("invalid sampling rates, short drift segments and missing ECG reference are reported", () => {
  const d = record(series(() => 0));
  assert.ok(targetProblem(cfg([]), d));
  assert.ok(targetProblem(cfg(["mains"]), { ...d, fs: 100 }));
  assert.ok(targetProblem(cfg(["muscle"]), { ...d, fs: 64 }));
  assert.ok(targetProblem(cfg(["drift"]), record(new Float32Array(128))));
  assert.ok(targetProblem(cfg(["ecg"]), d));
  const pair = {
    ...d,
    names: ["C3", "ECG"],
    channels: [...d.channels, d.channels[0]],
  };
  assert.throws(() => apply(pair, cfg(["ecg"])), /恒定/);
});
