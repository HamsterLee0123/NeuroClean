import data from "../assets/S001R02.js";
import { readRecording } from "../formats.js";
import { detectArtifacts, sharedEvents } from "../detector.js";
import test from "node:test";
import assert from "node:assert/strict";
import { markers } from "../preservation.js";
import { reviewSpatial, laneOf } from "../spatial.js";

test("adjacent amplitude flags merge without swallowing a simultaneous ocular hit", () => {
  const x = Float32Array.from({ length: 150 }, (_, i) =>
    i < 100 ? (i % 2) * 160 : 0,
  );
  const list = markers(x, 100, [
    { start: 0.25, end: 0.5, confidence: 0.7, type: "blink" },
  ]);
  assert.deepEqual(
    list.map((e) => [e.type, e.start, e.end, e.score]),
    [
      ["异常振幅", 0, 1, null],
      ["疑似眼电", 0.25, 0.5, 0.7],
      ["疑似平直", 1, 1.5, null],
    ],
  );
  assert.equal(list[0].windows, 2);
});

test("ocular review needs reference or corroborated frontal dominance", () => {
  const wave = (amp) =>
    Float32Array.from({ length: 200 }, (_, i) => amp * Math.sin(i * 0.1));
  const record = {
    fs: 100,
    names: ["Fp1", "Fp2", "Cz", "Pz"],
    types: Array(4).fill("EEG"),
    channels: [10, 10, 30, 30].map(wave),
  };
  const row = {
    start: 0.5,
    end: 1,
    type: "blink",
    supported: true,
    spatial: 0.9,
  };
  const check = (front = true) => {
    const lists = record.channels.map((_, i) =>
      (front || i >= 2) && i < 4 ? [{ ...row }] : [],
    );
    return laneOf(reviewSpatial(record, lists, [{ ...row, peak: 0.75 }])[0]);
  };
  assert.equal(check(), "uncertain");
  record.channels.reverse();
  assert.equal(check(), "blink");
  assert.equal(check(false), "uncertain");
  record.standard = "other";
  assert.equal(check(), "uncertain");
  record.channels.push(wave(-30));
  record.types.push("EOG");
  record.names.push("VEOG");
  assert.equal(check(), "blink");
});

test("S001R02 posterior event remains visible without an ocular attribution", async () => {
  const r = await readRecording([
    new File([Buffer.from(data, "base64")], "S001R02.edf"),
  ]);
  r.names = r.names.map((x) => x.replace(/\.+$/, ""));
  const leads = r.channels.map((x) => detectArtifacts(x, r.fs));
  const events = reviewSpatial(r, leads, sharedEvents(leads, r));
  const e = events.find((e) => e.start === 15.625 && e.type === "blink");
  assert.equal(e.ocular.frontalHits, 0);
  assert.ok(e.ocular.fdi < 0);
  assert.equal(laneOf(e), "uncertain");
  for (const list of leads)
    for (const hit of list)
      if (hit.type === "blink" && hit.start <= e.peak && hit.end > e.peak)
        assert.equal(hit.ocular.supported, false);
});
