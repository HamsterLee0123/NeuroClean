import test from "node:test";
import assert from "node:assert/strict";
import { checkECG, prepareECG } from "../cardiac.js";
import { targetProblem } from "../artifacts.js";
import { readRecording } from "../formats.js";
import { reportData } from "../inspector.js";
import { inferType, inspect } from "../quality.js";
import { demo } from "../signal.js";

const { fs, channels, reference, names } = demo("ecg");
const ecg = channels.at(-1);
const rms = (x, y) =>
  Math.sqrt(x.reduce((s, v, i) => s + (v - y[i]) ** 2, 0) / x.length);

test("ECG screen is polarity independent and rejects unreliable references", () => {
  const normal = checkECG(ecg, fs);
  assert.equal(normal.beats, 22);
  assert.equal(normal.bpm, 66);
  assert.deepEqual(
    checkECG(
      ecg.map((v) => -v),
      fs,
    ).peaks,
    normal.peaks,
  );
  assert.ok(checkECG(ecg, 64).reason);
  assert.ok(checkECG(ecg.slice(0, fs * 7), fs).reason);
  assert.ok(
    checkECG(
      ecg.map(() => 72),
      fs,
    ).reason,
  );
  assert.ok(
    checkECG(
      ecg.map((_, i) => Math.sin((2 * Math.PI * i) / fs)),
      fs,
    ).reason,
  );
  assert.ok(
    checkECG(
      ecg.map((v, i) => v + 200 * Math.sin((2 * Math.PI * i) / fs)),
      fs,
    ).reason,
  );
});

test("cardiac leakage falls on the paired demo while the original and reference are retained", () => {
  const d = inspect({ names, fs, channels, units: names.map(() => "μV") });
  prepareECG(d, "ECG");
  assert.equal(d.cardiac.changed, 8);
  for (let i = 0; i < 8; i++) {
    assert.ok(
      rms(d.channels[i], reference[i]) < 0.5 * rms(channels[i], reference[i]),
    );
    assert.equal(d.beforeECG[i], channels[i]);
  }
  assert.equal(d.channels.at(-1), ecg);
  assert.match(
    targetProblem({ targets: ["ecg"], ecgChannel: "ECG" }, d),
    /已校正/,
  );
  assert.ok(!("beforeECG" in reportData(d)));
});

test("import is opt-in and selective, with independent controls for reference and channel roles", async () => {
  const lines = [
    "time_s,Fz [uV],Pz [uV],Cz [uV],EKG [mV],ECG2 [uV],Trigger,HR",
  ];
  ecg.forEach((v, i) => {
    const x = 10 * Math.sin((2 * Math.PI * 10 * i) / fs);
    lines.push(
      [
        i / fs,
        x - 0.3 * v,
        x + (i < ecg.length / 2 ? 0.4 : -0.4) * v,
        x,
        v / 1000,
        0,
        i === 5 ? 2 : 0,
        70,
      ].join(","),
    );
  });
  const files = [new File([lines.join("\n")], "session.csv")];
  const raw = await readRecording(files);
  assert.deepEqual(raw.types, [
    "EEG",
    "EEG",
    "EEG",
    "ECG",
    "ECG",
    "STIM",
    "AUX",
  ]);
  assert.equal(raw.cardiac, undefined);
  const invalid = await readRecording(files, { ecgName: "ECG2" });
  assert.deepEqual(invalid.channels, raw.channels);
  assert.equal(invalid.beforeECG, undefined);
  const d = await readRecording(files, { ecgName: "EKG" });
  assert.equal(d.cardiac.changed, 1);
  assert.deepEqual(d.beforeECG, raw.channels);
  assert.ok(d.cardiac.leads[0].gain < 0);
  assert.deepEqual(d.channels.slice(1), raw.channels.slice(1));
  assert.deepEqual(d.events, raw.events);
  assert.ok(d.qc[0].rms < raw.qc[0].rms);
  const types = raw.types.slice();
  types[3] = "AUX";
  const aux = await readRecording(files, { ecgName: "EKG", types });
  assert.equal(aux.cardiac, undefined);
});

test("pulse metrics and ambiguous heartbeat labels are not voltage references", () => {
  for (const name of [
    "PPG",
    "Pulse",
    "Heart Rate",
    "ECG HR",
    "ECG_BPM",
    "心率",
    "心跳",
    "脉搏",
  ])
    assert.equal(inferType(name), "AUX");
  for (const name of ["ECG1", "EEG EKG-Ref", "心电"])
    assert.equal(inferType(name), "ECG");
});

test("Lagged regression recovers a delayed ECG, preserving controls and nonstationary leads", async () => {
  const { processRecord } = await import("../engine.js");
  const control = ecg.map((_, i) => 4 * Math.sin((2 * Math.PI * 10 * i) / fs));
  const delayed = control.map((v, i) => v - 0.4 * (ecg[i - 32] ?? 0));
  const unstable = delayed.map((v, i) =>
    i < ecg.length / 2 ? v : control[i] - 0.4 * ecg[i],
  );
  const record = {
    fs,
    names: ["F3", "F4", "Cz", "ECG"],
    types: ["EEG", "EEG", "EEG", "ECG"],
    channels: [delayed, unstable, control, ecg],
  };
  const config = {
    mode: "targeted",
    targets: ["ecg"],
    ecgChannel: "ECG",
    strength: 100,
  };
  const run = () => processRecord({ record, config }, () => {});
  const sync = await run();
  config.lagged = true;
  const { clean, metrics } = await run();
  assert.equal(metrics.lags[0].ms, 125);
  assert.ok(rms(clean[0], control) < 0.35 * rms(sync.clean[0], control));
  assert.deepEqual(clean[0].slice(0, 32), delayed.slice(0, 32));
  assert.deepEqual(clean.slice(1), record.channels.slice(1));
  assert.deepEqual(
    metrics.lags.slice(1).map((l) => l.ms),
    [null, null],
  );
  record.channels[3] = control;
  await assert.rejects(run, /QRS/);
});
