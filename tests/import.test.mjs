import { test } from "node:test";
import assert from "node:assert/strict";
import { readRecording } from "../formats.js";
import { processRecord } from "../engine.js";
import { exportEDF } from "../edf-export.js";
import { compatibility, validSize } from "../quality.js";
const file = (name, content) => new File([content], name);
const text = (header, row, n = 256) =>
  file(
    "sample.csv",
    [header, ...Array.from({ length: n }, (_, i) => row(i))].join("\n"),
  );
const close = (a, b, eps = 1e-4) =>
  assert.ok(Math.abs(a - b) < eps, a + " != " + b);

test("millisecond times, mixed units, flat channel and simultaneous trigger runs", async () => {
  const f = text("time_ms,Fp1 (V),EOG [mV],EMG_uV,ECG (µV),Status", (i) =>
    [2000 + i * 4, 0.00002, 0.05, 1, 3, i >= 10 && i < 20 ? 7 : 0].join(","),
  );
  const d = await readRecording([f]);
  assert.equal(d.fs, 250);
  assert.equal(d.origin, 2);
  assert.deepEqual(d.types, ["EEG", "EOG", "EMG", "ECG", "STIM"]);
  close(d.channels[0][0], 20);
  close(d.channels[1][0], 50);
  assert.deepEqual(d.qc[0].flags, ["疑似平直"]);
  assert.equal(d.events.length, 1);
  close(d.events[0].onset, 0.04);
  close(d.events[0].duration, 0.04);
  for (const config of [
    { mode: "bandpass", strength: 100 },
    { mode: "targeted", targets: ["spike"], strength: 100 },
  ]) {
    const { clean } = await processRecord({ record: d, config }, () => {});
    for (let i = 1; i < 5; i++) assert.deepEqual(clean[i], d.channels[i]);
  }
});

test("unknown units and sampling rate require review, explicit metadata prevails", async () => {
  const f = text("C3;P4[mV];external", (i) => [i, 0.01, i].join(";"));
  await assert.rejects(readRecording([f]), /采样率/);
  assert.ok((await readRecording([f], { fs: 100 })).blockers.length);
  const d = await readRecording([f], {
    fs: 64,
    types: ["EEG", "EEG", "AUX"],
    unit: "V",
  });
  assert.deepEqual(d.blockers, []);
  close(d.channels[1][1], 10);
  close(d.channels[0][1], 1e6);
  assert.equal(d.channels[2][1], 1);
  assert.match(compatibility(d).join(" "), /80 Hz/);
});
test("invalid, missing, out-of-order and duplicate data are rejected without interpolation", async () => {
  for (const [f, reason] of [
    [text("Fp1,Fp2", (i) => (i === 3 ? "4," : i + ",3")), /第 5 行.*1 个缺失/],
    [
      text("time_s,Pz", (i) => [(i + (i > 90 ? 1 : 0)) / 256, i].join(",")),
      /不连续/,
    ],
    [text("Fp1,fp1", () => "1,2"), /唯一/],
    [text("time_s,Fp1", (i) => [i / 8192, i].join(",")), /32–2048/],
  ])
    await assert.rejects(readRecording([f], { fs: 256 }), reason);
  assert.throws(() => validSize(64, 501000, 256), /容量/);
  assert.throws(() => validSize(257, 500, 256), /256/);
});
test("OpenBCI header, sample rollover, missing packet and auxiliary columns", async () => {
  const head =
    "%OpenBCI Raw EEG Data\n%Sample Rate = 250 Hz\nSample Index, EXG Channel 0, Accel Channel 0, Timestamp, Marker Channel, Timestamp (Formatted)";
  const make = (skip) =>
    text(head, (i) =>
      [
        (250 + i + (skip && i >= 99 ? 1 : 0)) % 256,
        i,
        2,
        1.2,
        i === 22 ? 1 : 0,
        "example",
      ].join(","),
    );
  const d = await readRecording([make(false)]);
  assert.deepEqual(d.types, ["EEG", "AUX", "STIM"]);
  assert.equal(d.events.length, 1);
  assert.equal(d.fs, 250);
  await assert.rejects(readRecording([make(true)]), /丢包/);
});
test("QC flags 50 Hz, 60 Hz, clipping and unusually large EEG amplitude", async () => {
  const f = text("Fp1,C3,Pz", (i) =>
    [
      12 * Math.sin((i * 2 * Math.PI * 50) / 256),
      9 * Math.sin((i * 2 * Math.PI * 60) / 256),
      i < 24 ? 1200 : i,
    ].join(","),
  );
  const d = await readRecording([f], { fs: 256, unit: "μV" });
  assert.deepEqual(d.qc[0].lines, [50]);
  assert.deepEqual(d.qc[1].lines, [60]);
  assert.deepEqual(d.qc[2].flags, ["振幅偏大", "疑似削顶"]);
});
test("TSV permits empty markers and preserves text labels", async () => {
  const f = text("time_s\tCz[uV]\tMarker", (i) =>
    [i / 256, i, i === 20 ? "提示音" : ""].join("\t"),
  );
  const d = await readRecording([f]);
  assert.equal(d.events[0].label, "提示音");
  assert.equal(d.events.length, 1);
});
test("large table exceeds old channel, sample and byte limits", async () => {
  const channels = 64,
    rows = 48000;
  const f = file(
    "long.tsv",
    Array.from({ length: channels }, (_, i) => "C" + i).join("\t") +
      "\n" +
      (Array(channels).fill("0.123456").join("\t") + "\n").repeat(rows),
  );
  assert.ok(f.size > 24 * 1024 ** 2);
  const d = await readRecording([f], { fs: 500, unit: "mV" });
  assert.equal(d.names.length, 64);
  close(d.channels.at(-1).at(-1), 123.456);
});
test("BrainVision companion checks, channel gains and marker alignment", async () => {
  const data = new Int16Array(256);
  data[0] = 10;
  data[1] = -4;
  const header = file(
    "demo.vhdr",
    "Brain Vision Data Exchange Header File Version 1.0\n[Common Infos]\nDataFile=demo.eeg\nMarkerFile=demo.vmrk\nDataFormat=BINARY\nDataOrientation=MULTIPLEXED\nNumberOfChannels=2\nSamplingInterval=7812.5\n[Binary Infos]\nBinaryFormat=INT_16\n[Channel Infos]\nCh1=Fp1,,0.5,uV\nCh2=ECG,,0.01,mV\n",
  );
  const marker = file(
    "demo.vmrk",
    "Brain Vision Data Exchange Marker File, Version 1.0\n[Marker Infos]\nMk1=Stimulus,S1,65,4,0",
  );
  const eeg = file("demo.eeg", data);
  await assert.rejects(readRecording([header]), /demo.eeg/);
  await assert.rejects(readRecording([header, eeg]), /demo.vmrk/);
  const d = await readRecording([eeg, marker, header]);
  assert.equal(d.fs, 128);
  close(d.channels[0][0], 5);
  close(d.channels[1][0], -40);
  close(d.events[0].onset, 0.5);
});
test("EDF+ roundtrip preserves signed amplitudes, event times and triggers; refuses truncation and gaps", async () => {
  const f = text("C3[uV],Trigger", (i) =>
    [-40 * Math.cos(i / 30), i === 5 ? 2 : 0].join(","),
  );
  const d = await readRecording([f], { fs: 128 });
  d.events.push({
    onset: 1.125,
    duration: 0.125,
    label: "刺激",
    source: "manual",
  });
  const buf = new Uint8Array(
    await (await exportEDF(d, d.channels)).arrayBuffer(),
  );
  const back = await readRecording([file("e.edf", buf)]);
  close(back.channels[0][0], -40, 0.002);
  assert.equal(back.events.length, 2);
  assert.equal(back.events[1].label, "刺激");
  close(back.events[1].onset, 1.125);
  await assert.rejects(
    readRecording([file("e.edf", buf.slice(0, -1))]),
    /截断/,
  );
  buf[196] = 68;
  await assert.rejects(readRecording([file("e.edf", buf)]), /非连续/);
});
test("Neuroscan CNT calibrates signed samples and aligns the event table", async () => {
  const n = 128,
    start = 975,
    end = start + 2 * n,
    buf = Buffer.alloc(end + 17);
  buf.write("Version 3.0");
  buf.writeUInt16LE(1, 370);
  buf.writeUInt16LE(128, 376);
  buf.writeUInt32LE(n, 864);
  buf.writeUInt32LE(end, 886);
  buf.write("C3", 900);
  buf.writeInt16LE(3, 947);
  buf.writeFloatLE(204.8, 959);
  buf.writeFloatLE(0.25, 971);
  buf.writeInt16LE(-5, start);
  buf[end] = 1;
  buf.writeUInt32LE(8, end + 1);
  buf.writeUInt16LE(81, end + 9);
  buf.writeUInt32LE(start + 128, end + 13);
  const d = await readRecording([file("test.cnt", buf)]);
  close(d.channels[0][0], -2);
  close(d.events[0].onset, 0.5);
  assert.equal(d.events[0].label, "81");
});
test("XDF reads one regular EEG stream and timestamped markers", async () => {
  const dbl = (x) => {
    const b = Buffer.alloc(8);
    b.writeDoubleLE(x);
    return b;
  };
  const chunk = (id, kind, data) => {
    const b = Buffer.alloc(11);
    b[0] = 4;
    b.writeUInt32LE(6 + data.length, 1);
    b.writeUInt16LE(kind, 5);
    b.writeUInt32LE(id, 7);
    return Buffer.concat([b, data]);
  };
  const head = (id, type, fmt, fs) =>
    chunk(
      id,
      2,
      Buffer.from(
        "<info><type>" +
          type +
          "</type><channel_count>1</channel_count><channel_format>" +
          fmt +
          "</channel_format><nominal_srate>" +
          fs +
          "</nominal_srate><desc><channels><channel><label>Fp2</label><unit>mV</unit></channel></channels></desc></info>",
      ),
    );
  const eeg = Buffer.concat([
    Buffer.from([1, 128, 8]),
    dbl(100),
    dbl(0.025),
    ...Array.from({ length: 127 }, () =>
      Buffer.concat([Buffer.from([0]), dbl(0.025)]),
    ),
  ]);
  const mark = Buffer.concat([
    Buffer.from([1, 1, 8]),
    dbl(100.5),
    Buffer.from([1, 1, 65]),
  ]);
  const buf = Buffer.concat([
    Buffer.from("XDF:"),
    head(2, "Markers", "string", 0),
    head(1, "EEG", "double64", 128),
    chunk(2, 3, mark),
    chunk(1, 3, eeg),
  ]);
  const d = await readRecording([file("test.xdf", buf)]);
  close(d.channels[0][0], 25);
  close(d.events[0].onset, 0.5);
  assert.equal(d.events[0].label, "A");
});

test("large BrainVision slices stay within the requested segment and keep marker onsets unique", async () => {
  for (const layout of ["MULTIPLEXED", "VECTORIZED"]) {
    const multi = layout === "MULTIPLEXED";
    const size = multi ? 64 : 2;
    const total = multi ? 1200001 : 4500001;
    const count = multi ? 5 : 3;
    const boundary = (total - 1) / count;
    const header = file(
      "large.vhdr",
      [
        "Brain Vision Data Exchange Header File Version 1.0",
        "DataFile=large.eeg",
        "MarkerFile=large.vmrk",
        "DataFormat=BINARY",
        "DataOrientation=" + layout,
        "BinaryFormat=IEEE_FLOAT_32",
        "NumberOfChannels=" + size,
        "SamplingInterval=1000",
        ...Array.from(
          { length: size },
          (_, i) => "Ch" + (i + 1) + "=C" + i + ",,1,uV",
        ),
      ].join("\n"),
    );
    const marker = file(
      "large.vmrk",
      [
        "Brain Vision Data Exchange Marker File, Version 1.0",
        "Mk1=Stimulus,last," + boundary + ",1,0",
        "Mk2=Stimulus,first," + (boundary + 1) + ",1,0",
        "Mk3=Stimulus,end," + total + ",1,0",
      ].join("\n"),
    );
    // A virtual file can assert exact byte ranges without storing 300 MB.
    let bytes = 0;
    const data = {
      name: "large.eeg",
      size: size * total * 4,
      slice(a, b) {
        assert.ok(a >= 0 && b <= this.size && b - a <= 4194304);
        bytes += b - a;
        const samples = new Float32Array((b - a) / 4);
        for (const j of [0, samples.length - 1]) {
          const index = a / 4 + j;
          samples[j] = multi ? Math.floor(index / size) : index % total;
        }
        return new Blob([samples]);
      },
    };
    const files = [marker, data, header];
    let offset = 0;
    const labels = [];
    for (let part = 1; part <= count; part++) {
      const d = await readRecording(files, { part });
      assert.equal(d.origin * d.fs, offset);
      assert.equal(d.segment.count, count);
      assert.equal(d.name, "large_part" + part + ".vhdr");
      assert.equal(d.channels[0][0], offset);
      offset += d.channels[0].length;
      assert.equal(d.channels.at(-1).at(-1), offset - 1);
      if (part === 2) assert.equal(d.events[0].onset, 0);
      labels.push(...d.events.map((e) => e.label));
    }
    assert.equal(offset, total);
    assert.deepEqual(labels, ["last", "first", "end"]);
    assert.equal(bytes, data.size);
    await assert.rejects(readRecording(files, { part: count + 1 }), /片段/);
    data.size--;
    await assert.rejects(readRecording(files), /长度/);
  }
});
