import test from "node:test";
import assert from "node:assert/strict";
import { exportEDF } from "../edf-export.js";
import { readRecording } from "../formats.js";

const file = (ext, content) => new File([content], "session." + ext);

test("BrainVision coordinate and comment sections cannot replace calibrated channel metadata", async () => {
  const vhdr = file(
    "vhdr",
    `Brain Vision Data Exchange Header File Version 1.0
[Common Infos]
DataFile=session.eeg
DataFormat=BINARY
DataOrientation=MULTIPLEXED
NumberOfChannels=3
SamplingInterval=10000
[Binary Infos]
BinaryFormat=INT_16
[Channel Infos]
Ch1=Fp1,Cz,0.5,µV
Ch2=Fp2,Cz,0.25,µV
Ch3=EOG,,0.01,mV
[Coordinates]
Ch1=1,-92,-72
Ch2=1,92,72
Ch3=0,0,0
[Comment]
NumberOfChannels=32`,
  );
  const eeg = file(
    "eeg",
    Int16Array.from({ length: 300 }, (_, i) => i - 3),
  );
  const d = await readRecording([eeg, vhdr]);
  assert.deepEqual(d.names, ["Fp1", "Fp2", "EOG"]);
  assert.deepEqual(d.types, ["EEG", "EEG", "EOG"]);
  assert.deepEqual(d.blockers, []);
  assert.deepEqual(
    d.channels.map((c) => c[0]),
    [-1.5, -0.5, -10],
  );
  assert.deepEqual(
    d.channels.map((c) => c[1]),
    [0, 0.25, 20],
  );
});

test("vectorized big-endian channels retain order and sign", async () => {
  const vhdr = file(
    "vhdr",
    `Brain Vision Data Exchange Header File Version 1.0
DataFile=session.eeg
DataFormat=BINARY
DataOrientation=VECTORIZED
NumberOfChannels=2
SamplingInterval=10000
BinaryFormat=INT_32
UseBigEndianOrder=YES
Ch1=Fp1,,0.125,uV
Ch2=Fp2,,0.25,uV`,
  );
  const data = new DataView(new ArrayBuffer(200 * 4));
  for (let i = 0; i < 200; i++) data.setInt32(i * 4, i - 75, false);
  const d = await readRecording([vhdr, file("eeg", data.buffer)]);
  assert.deepEqual(
    d.channels.map((c) => c[0]),
    [-9.375, 6.25],
  );
  assert.deepEqual(
    d.channels.map((c) => c[99]),
    [3, 31],
  );
});

test("64-channel large recording reads one bounded segment and keeps overlapping markers", async () => {
  const vhdr = file(
    "vhdr",
    `Brain Vision Data Exchange Header File Version 1.0
[Common Infos]
DataFile=session.eeg
MarkerFile=session.vmrk
DataFormat=BINARY
DataOrientation=MULTIPLEXED
NumberOfChannels=64
SamplingInterval=1000
[Binary Infos]
BinaryFormat=IEEE_FLOAT_32
[Channel Infos]
${Array.from({ length: 64 }, (_, i) => "Ch" + (i + 1) + "=C" + (i + 1) + ",,1,uV").join("\n")}`,
  );
  const vmrk = file(
    "vmrk",
    `Brain Vision Data Exchange Marker File, Version 1.0
[Common Infos]
DataFile=session.eeg
[Marker Infos]
Mk1=Stimulus,previous,240000,1,0
Mk2=Stimulus,overlap,239901,300,0
Mk3=Stimulus,S 1,240001,0,0
Mk6=Response,S 1,240002,4,0
Mk4=Stimulus,last,480000,20,0
Mk5=Stimulus,next,480001,0,0`,
  );
  const stride = 64 * 4;
  let bytes = 0;
  const eeg = {
    name: "session.eeg",
    size: 1200000 * stride,
    slice(a, b) {
      assert.equal(a, 240000 * stride + bytes);
      assert.ok(b - a <= 4 * 1024 ** 2);
      bytes += b - a;
      const chunk = new Float32Array((b - a) / 4);
      chunk[0] = a / stride;
      chunk[chunk.length - 1] = b / stride - 1;
      return new Blob([chunk]);
    },
  };
  const d = await readRecording([vmrk, eeg, vhdr], { part: 2 });
  assert.equal(bytes, 240000 * stride);
  assert.equal(d.channels.length, 64);
  assert.equal(d.channels[0][0], 240000);
  assert.equal(d.channels[63].at(-1), 479999);
  assert.equal(d.segment.count, 5);
  assert.equal(d.origin, 240);
  assert.deepEqual(
    d.events.map((e) => [e.label, e.onset, e.duration]),
    [
      ["overlap", 0, 0.2],
      ["S 1", 0, 0],
      ["S 1", .001, .004],
      ["last", 239.999, 0.001],
    ],
  );
  assert.deepEqual(
    d.events.map(e => [e.source, e.triggerCode, e.sourceSample, e.sourceSamples]),
    [["Stimulus", null, 239900, 300], ["Stimulus", "1", 240000, 0],
      ["Response", "1", 240001, 4], ["Stimulus", null, 479999, 20]],
  );
  assert.equal(d.events[0].sourceDuration, 0.3);
  assert.equal(d.events[0].sourceOnset, 239.9);
});

test("BrainVision conditions stay distinct after EDF+ export and re-import", async () => {
  const channels = [new Float32Array(600)];
  const events = ["Stimulus", "Response"].map((source, i) => ({
    source, label: "S 1", onset: 1 + i, duration: 0.02,
  }));
  const blob = await exportEDF({
    format: "BrainVision", fs: 200, types: ["EEG"], names: ["Cz"], units: ["μV"], events,
  }, channels);
  const d = await readRecording([file("edf", blob)]);
  assert.deepEqual(d.events.map(e => e.label), ["Stimulus/S 1", "Response/S 1"]);
});

test("BrainVision checks references and complete marker extents before reading samples", async () => {
  const read = (ref, marker, points = 500, name = "session.vmrk") => readRecording([
    file("vhdr", `Brain Vision Data Exchange Header File Version 1.0
[Common Infos]
DataFile=session.eeg
MarkerFile=session.vmrk
DataFormat=BINARY
DataOrientation=MULTIPLEXED
NumberOfChannels=1
SamplingInterval=5000
DataPoints=${points}
[Binary Infos]
BinaryFormat=INT_16
[Channel Infos]
Ch1=Cz,,1,µV`),
    file("eeg", new Int16Array(500)),
    new File([`Brain Vision Data Exchange Marker File, Version 1.0
[Common Infos]
${ref}
[Marker Infos]
Mk1=Stimulus,S 1,${marker},0`], name),
  ]);
  const correct = "DataFile=session.eeg";
  await assert.rejects(read("DataFile=B/session.eeg", "1,1"), /不同的 EEG/);
  await assert.rejects(read(correct, "1,1", 500, "B.vmrk"), /配套文件/);
  await assert.rejects(read(correct + "\nDataFile=B.eeg", "1,1"), /重复/);
  await assert.rejects(read(correct, "1,1", 501), /长度/);
  await assert.rejects(read(correct, "501,0"), /超出/);
  await assert.rejects(read(correct, "500,2"), /超出/);
  assert.equal((await read(correct, "500,1")).events[0].sourceSample, 499);
  assert.match((await read("", "1,1")).pairingWarning, /缺少 DataFile/);
});
