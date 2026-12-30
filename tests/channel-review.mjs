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
