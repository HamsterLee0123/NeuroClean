import test from "node:test";
import assert from "node:assert/strict";
import { correctDrift, driftModes, trend } from "../drift.js";
import { displayTraces } from "../scale.js";
import { translate } from "../i18n.js";
import { inspect, qualityAt } from "../quality.js";
import { reportData } from "../inspector.js";
import { autoClean } from "../auto-clean.js";
import { demo } from "../signal.js";
import { scanChannel, sharedEvents } from "../detector.js";

function recording(fs, duration, f) {
  return inspect({
    fs,
    names: ["Fp1"],
    units: ["μV"],
    channels: [
      Float64Array.from({ length: fs * duration }, (_, i) => f(i / fs, i)),
    ],
  });
}

test("linear correction on the full segment keeps 10 Hz and is independent of previous corrections", async () => {
  const fs = 200;
  const alpha = (t) => 13 * Math.cos(2 * Math.PI * 10 * (t + 0.5 / fs));
  for (const offset of [-21514, 11270]) {
    const raw = recording(fs, 40, (t) => offset - 4 * (t - 19.9975) + alpha(t));
    const original = raw.channels[0].slice();
    const dc = await correctDrift(raw, "dc");
    assert.ok(Math.abs(dc.qc[0].mean) < 1e-7);
    assert.ok(Math.abs(trend(dc.channels[0], fs).slopeUvPerSec + 4) < 1e-7);
    const linear = await correctDrift(dc, "linear");
    assert.deepEqual(
      linear.channels,
      (await correctDrift(raw, "linear")).channels,
    );
    assert.ok(
      linear.channels[0].every((v, i) => Math.abs(v - alpha(i / fs)) < 1e-7),
    );
    assert.ok(raw.qc[0].flags.includes("振幅偏大"));
    assert.ok(!linear.qc[0].flags.includes("振幅偏大"));
    assert.deepEqual(raw.channels[0], original);
    assert.deepEqual(await correctDrift(linear, "off"), raw);
    const report = reportData(linear);
    assert.equal(report.qcBeforeDrift[0].mean, raw.qc[0].mean);
    assert.ok(!("beforeDrift" in report) && !("channels" in report));
  }
});

test("zero-phase residual matches SciPy butter(2) + sosfiltfilt with one-period odd padding", async () => {
  for (const [fs, mode, expected] of [
    [
      200,
      "hp01",
      [0.02482707, 3.11981166, -7.81190706, 3.50382512, 0.08267496],
    ],
    [
      500,
      "hp05",
      [-0.01008642, 1.2431681, 3.66872179, 2.48284252, -0.02670067],
    ],
  ]) {
    const raw = recording(
      fs,
      40,
      (t) =>
        -21514 +
        50 * Math.sin(2 * Math.PI * 0.05 * t) +
        10 * Math.sin(2 * Math.PI * 10 * t) +
        3 * t,
    );
    const y = (await correctDrift(raw, mode)).channels[0];
    [0, 1, 53, fs * 17 + 2, -1].forEach((j, k) =>
      assert.ok(Math.abs(y.at(j) - expected[k]) < 1e-5),
    );
  }
  await assert.rejects(
    correctDrift(
      recording(200, 10, (t) => t),
      "hp01",
    ),
    /过短/,
  );
});

test("fault flags survive refitting, samples are not replaced and auxiliary leads stay untouched", async () => {
  const raw = recording(200, 10, (t) =>
    t > 4 && t < 5 ? 12000 : 1000 + Math.sin(t * 62),
  );
  const y = await correctDrift(raw, "linear");
  assert.ok(qualityAt(y.qc[0], 4.1, 4.8) >= 3);
  assert.ok(y.channels[0][900] > 10000);
  assert.ok(y.drift.leads[0].bridgedForFit);
  const d = demo("blink");
  const multi = inspect({ ...d, units: d.names.map(() => "μV") });
  multi.types[2] = "BAD";
  const result = await correctDrift(multi, "linear");
  for (const [i, type] of multi.types.entries())
    if (type !== "EEG") assert.equal(result.channels[i], multi.channels[i]);
  assert.equal(result.events, multi.events);
  assert.equal(result.fs, multi.fs);
  await assert.rejects(
    correctDrift(
      recording(200, 10, () => 5000),
      "linear",
    ),
    /没有可校正/,
  );
});

test("automatic candidates and rollback are relative to the corrected input", async () => {
  const d = demo("blink");
  const raw = inspect({ ...d, units: d.names.map(() => "μV") });
  const y = await correctDrift(raw, "linear");
  const byLead = y.channels.map((x, i) =>
    y.types[i] === "EEG" ? scanChannel(x, y.fs).events : [],
  );
  const { clean, log } = await autoClean(
    y,
    { byLead, events: sharedEvents(byLead, y), warnings: [] },
    () => {},
  );
  assert.ok(log.funnel.trials > 0);
  assert.equal(log.outsideMaskChanged, 0);
  for (let i = 0; i < clean.length; i++) {
    const ranges = log.ranges.filter((r) => r.ch === i);
    for (let k = 0; k < clean[i].length; k++)
      if (!ranges.some((r) => r.first <= k && k < r.end))
        assert.equal(clean[i][k], y.channels[i][k]);
  }
});


test("baseline menu starts with unchanged input and translates every mode", async () => {
  const raw = recording(200, 8, t => 500 + t);
  assert.equal(Object.keys(driftModes)[0], "off");
  assert.equal(await correctDrift(raw, "off"), raw);
  for (const label of Object.values(driftModes)) assert.doesNotMatch(translate(label), /\p{Script=Han}/u);
});

test("display mean preserves native samples, output offset and difference trace", () => {
  const input = Float32Array.of(100, 101, 105);
  const output = Float32Array.of(90, 91, 95);
  const pair = [input, output];
  assert.equal(displayTraces(pair, false), pair);
  const [a,b] = displayTraces(pair, true);
  assert.deepEqual([...a], [-2,-1,3]);
  assert.deepEqual([...b], [-12,-11,-7]);
  assert.equal(displayTraces(pair, true, true)[1], output);
  assert.deepEqual([...input], [100,101,105]);
  assert.deepEqual([...output], [90,91,95]);
  assert.equal(displayTraces([input,null], true)[1], null);
});
