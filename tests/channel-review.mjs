import test from "node:test";
import assert from "node:assert/strict";
import {
  suggestions,
  setType,
  profileReady,
  confirmProfile,
  restoreProfile,
} from "../channel-review.js";
import { inferType } from "../quality.js";
import { processRecord } from "../engine.js";
import { readRecording } from "../formats.js";

test("nonstandard labels require confirmation even if the reader guessed EEG", () => {
  const names = [
    "Fp1",
    "EEG Fp2-Ref",
    "Cz",
    "VEOG",
    "ECG",
    "EMG",
    "STI 014",
    "GSR",
    "EXG1",
    "AUX1",
    "M1",
    "A2",
    "Sensor X",
  ];
  const rows = suggestions({ names, types: names.map(inferType) });
  assert.deepEqual(
    rows.map((r) => r.type),
    [
      "EEG",
      "EEG",
      "EEG",
      "EOG",
      "ECG",
      "EMG",
      "STIM",
      "AUX",
      "",
      "",
      "",
      "",
      "",
    ],
  );
  assert.equal(profileReady(rows), false);
  for (const row of rows) if (!row.type) setType(row, "AUX");
  assert.ok(profileReady(rows));
  const template = JSON.stringify(rows);
  assert.equal(restoreProfile(template, names)[0].ref, true);
  assert.throws(() => restoreProfile(template, names.toReversed()));
  rows[8].ref = true;
  assert.throws(() => restoreProfile(JSON.stringify(rows), names));
});

test("bad EEG remains in the output and is excluded from AI processing", async () => {
  const record = {
    names: ["Fp1", "Cz"],
    types: ["EEG", "EEG"],
    fs: 200,
    channels: [1, 2].map((a) =>
      Float64Array.from({ length: 800 }, (_, i) => Math.sin(i) * a),
    ),
  };
  const rows = suggestions(record);
  Object.assign(rows[1], { bad: true, ref: false });
  confirmProfile(record, rows);
  const { clean } = await processRecord(
    { record, config: { mode: "F", strength: 100 } },
    () => {},
  );
  assert.deepEqual(clean[1], record.channels[1]);
  assert.notDeepEqual(clean[0], record.channels[0]);
  assert.equal(record.channelProfile[1].type, "EEG");
  rows[0].bad = true;
  assert.equal(profileReady(rows), false);
});

test("renamed files need consistent BrainVision header and marker references", async () => {
  const file = (ext, text) => new File([text], "sample." + ext);
  const header = file(
    "vhdr",
    `Brain Vision Data Exchange Header File Version 1.0
[Common Infos]
DataFile=old.eeg
MarkerFile=old.vmrk
DataFormat=BINARY
DataOrientation=MULTIPLEXED
NumberOfChannels=1
SamplingInterval=5000
[Binary Infos]
BinaryFormat=INT_16
[Channel Infos]
Ch1=Fp1,,1,µV`,
  );
  const read = (name) =>
    readRecording([
      header,
      file("eeg", new Int16Array(1000)),
      file(
        "vmrk",
        "Brain Vision Data Exchange Marker File, Version 1.0\n[Common Infos]\nDataFile=" +
          name,
      ),
    ]);
  assert.deepEqual((await read("old.eeg")).names, ["Fp1"]);
  await assert.rejects(read("other.eeg"), /不同的 EEG/);
});

test("A Chinese muscle label is an EMG reference, excluded from EEG correction", async () => {
  for (const name of ["EMG", "肌电1", "下颌肌電"])
    assert.equal(inferType(name), "EMG");
  const csv = "Fp1,肌电\n" + Array.from({length:800}, (_, i) =>
    [Math.sin(i / 4), 35 * Math.cos(i)]).join("\n");
  const d = await readRecording([new File([csv], "emg.csv")], {fs:200,unit:"μV"});
  const rows = suggestions(d);
  assert.deepEqual(rows.map(r => r.type), ["EEG", "EMG"]);
  confirmProfile(d, rows);
  const before = d.channels[1].slice();
  const config = {mode:"targeted", targets:["drift"], strength:100};
  const {clean} = await processRecord({record:d, config}, () => {});
  assert.deepEqual(clean[1], before);
});

test("RESP is a selectable, preserved sensor with per-channel units", async () => {
  for (const label of ["RESP", "resp1", "Respiration", "EEG Resp Belt", "Breathing", "呼吸带"])
    assert.equal(inferType(label), "RESP");
  assert.notEqual(inferType("Response"), "RESP");
  const csv = "Fp1,RESP [L/s],呼吸,Resp2 [mV],AUX1\n" + "1,37,2,0.5,8\n".repeat(400);
  const file = new File([csv], "resp.csv");
  const d = await readRecording([file], {fs:200,unit:"mV"});
  assert.deepEqual(d.types, ["EEG","RESP","RESP","RESP","AUX"]);
  assert.deepEqual(d.units, ["μV","L/s","原值","μV","原值"]);
  assert.deepEqual(d.channels.map(x=>x[0]), [1000,37,2,500,8]);
  assert.deepEqual(d.blockers, []);
  const rows = suggestions(d);
  setType(rows[4],"RESP");
  const mapped = await readRecording([file], {fs:200,unit:"mV",types:rows.map(r=>r.type)});
  confirmProfile(mapped, restoreProfile(JSON.stringify(rows),d.names));
  assert.equal(mapped.types[4],"RESP");
  const {clean} = await processRecord({record:mapped,config:{mode:"bandpass",strength:100}},()=>{});
  assert.deepEqual(clean.slice(1),d.channels.slice(1));
});
