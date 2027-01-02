import test from "node:test";
import assert from "node:assert/strict";
import { processRecord } from "../engine.js";
import { groupDecisionEvents, summarizeCleaning } from "../workbench-review.js";
import { scanChannel, sharedEvents } from "../detector.js";
import { reviewSpatial, laneOf, muscleEstimate } from "../spatial.js";
import { autoClean } from "../auto-clean.js";
import { inspect } from "../quality.js";
import { experiment, resample, review } from "../preservation.js";
import data from "../assets/S001R02.js";
import { readRecording } from "../formats.js";

// Deterministic probes for software behaviour, never training or scientific scores.
const fs = 256;
function burst(base = 10) {
  return Float32Array.from(
    { length: fs * 10 },
    (_, i) =>
      Math.sin(i * 0.18) * 3 +
      base * Math.sin(i * 1.12) +
      (i >= 4 * fs && i < 5 * fs
        ? [26, 32, 38, 44, 56, 66, 74].reduce(
            (s, h) => s + 30 * Math.sin((2 * Math.PI * h * i) / fs),
            0,
          )
        : 0),
  );
}
function setup(names, x) {
  const record = inspect({
    fs,
    names,
    channels: names.map(() => x.slice()),
    units: names.map(() => "µV"),
  });
  const warnings = [];
  const byLead = record.channels.map((signal, ch) => {
    if (record.types[ch] !== "EEG") return [];
    const { events, muscleWarning } = scanChannel(signal, fs);
    if (muscleWarning)
      warnings.push({ channel: ch, muscleCoverage: muscleWarning });
    return events;
  });
  const events = reviewSpatial(record, byLead, sharedEvents(byLead, record));
  return { record, scan: { byLead, events, warnings } };
}
test("broad short bursts need edge location or independent EMG, plus a pair for a regional label", () => {
  const x = burst();
  const label = (names) =>
    laneOf(setup(names, x).scan.events.find((e) => e.type === "muscle"));
  assert.equal(label(["T7", "FT7"]), "muscle");
  assert.equal(label(["T7", "TP7"]), "high");
  assert.equal(label(["C3", "C4"]), "high");
  assert.equal(label(["C3", "C4", "EMG"]), "muscle");
  assert.equal(label(["C3", "C4", "肌电"]), "muscle");
  assert.match(muscleEstimate(x, fs, 4.5), /dB/);
  assert.match(muscleEstimate(x, 100, 4.5), /至少/);
});
test("uncertain high frequency stays unchanged in auto clean despite two identical leads", async () => {
  const { record, scan } = setup(["C3", "C4"], burst());
  const { clean, log } = await autoClean(record, scan, () => {});
  assert.ok(
    log.groups.some((g) => g.rows.some((r) => r.reason === "unresolvedHigh")),
  );
  assert.deepEqual(clean, record.channels);
});
test("a stable 38 Hz peak is protected even with high amplitude", async () => {
  const x = Float32Array.from(
    { length: fs * 10 },
    (_, i) =>
      20 * Math.sin(i * 1.12) +
      (i >= 4 * fs && i < 5 * fs
        ? 100 * Math.sin((2 * Math.PI * 38 * i) / fs)
        : 0),
  );
  const { record, scan } = setup(["T7", "FT7"], x);
  assert.ok(
    scan.events.some((e) => laneOf(e) === "protect" && e.emg.peak === 38),
  );
  const { clean, log } = await autoClean(record, scan, () => {});
  assert.ok(
    log.groups.some((g) => g.rows.some((r) => r.reason === "protectedPeak")),
  );
  assert.deepEqual(clean, record.channels);
});
test("persistent high frequency does not veto a lead and identical signals are not independent evidence", async () => {
  const { record, scan } = setup(["T7", "FT7"], burst(32));
  assert.equal(scan.warnings.length, 2);
  assert.ok(
    scan.events.some(
      (e) => e.type === "muscle" && e.start >= 3.875 && e.end <= 5.125,
    ),
  );
  const { clean, log } = await autoClean(record, scan, () => {});
  assert.equal(log.skipped.length, 0);
  assert.ok(log.groups.length);
  assert.equal(log.funnel.trials, 0);
  assert.deepEqual(clean, record.channels);
});
test("on real S001R02 Fc5 the full-window CNN candidates differ from each other and from the untouched preview", async () => {
  const r = await readRecording([
    new File([Buffer.from(data, "base64")], "S001R02.edf"),
  ]);
  const ch = r.names.findIndex((n) => /^fc5\.*$/i.test(n));
  const x = resample(r.channels[ch].subarray(0, 8 * r.fs), r.fs);
  const { waves } = experiment(x, null, 0.5, 40, false);
  assert.deepEqual(review(waves, [], []), x);
  const rms = (a, b) =>
    Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0) / a.length);
  assert.ok(Math.abs(rms(x, waves[2]) - 1.107517) < 1e-5);
  assert.ok(Math.abs(rms(x, waves[3]) - 1.204589) < 1e-5);
  assert.ok(rms(waves[2], waves[3]) > 0.7);
});

test("a continuous high alarm cannot hide a separate bilateral blink", async () => {
  const { record, scan } = setup(["Fp1", "Fp2"], burst(32));
  const mark = { type: "blink", start: 2, end: 2.25, confidence: 0.98 };
  scan.byLead.forEach((list) => list.unshift({ ...mark }));
  const { log } = await autoClean(record, scan, () => {});
  assert.equal(log.skipped.length, 0);
  const eyes = log.groups
    .flatMap((g) => g.rows)
    .filter((e) => e.type === "blink");
  assert.equal(eyes.length, 2);
  assert.ok(eyes.every((e) => !e.needsReference));
  assert.equal(
    Object.values(log.funnel.decisions).reduce((a, b) => a + b, 0),
    log.groups.flatMap((g) => g.rows).length,
  );
  assert.equal(
    log.funnel.changedFraction,
    log.changed / (2 * record.channels[0].length),
  );
});

test("sustained broadband candidates can surface without a local RMS burst", () => {
  const x = Float32Array.from({ length: fs * 8 }, (_, i) =>
    [26, 30, 34, 38, 44, 54, 66, 74].reduce(
      (s, h) => s + 16 * Math.sin((2 * Math.PI * h * i) / fs),
      0,
    ),
  );
  const { events, muscleWarning } = scanChannel(x, fs);
  assert.ok(muscleWarning >= 0.8);
  assert.ok(
    events.some((e) => e.emg?.sustained && !e.emg.burst && !e.emg.peak),
  );
});

test("opt-in EMG regression requires a distinct synchronous reference and confines edits to approved bursts", async () => {
  let seed = 3;
  const noise = () => (seed = Math.imul(seed,1664525)+1013904223|0) / 2147483648;
  const ref = Float32Array.from({length:fs*10}, (_,i) =>
    noise()*(i>=fs*4.5 && i<fs*5.25 ? 100 : 1));
  const eeg = ref.map((v,i) => v*70/100+noise()*6+Math.sin(.08*i)*6);
  const config = {mode:"auto",branch:"NC-auto-Mix",emgRegression:true,emgOnly:true};
  const scan = {byLead:[scanChannel(eeg,fs).events,[]],warnings:[],events:[]};
  const run = async (reference, enabled=true) => {
    const record = inspect({fs,channels:[eeg,reference],names:["C3","EMG"],units:["μV","μV"]});
    return {record,...await processRecord({record,scan,config:{...config,emgRegression:enabled}},()=>{})};
  };
  for (const args of [[ref,false],[eeg],[ref.map(()=>0)],[ref.map((v,i)=>i%2 ? -v : v)]]) {
    const {record,clean,log} = await run(...args);
    assert.equal(log.changed,0);
    assert.deepEqual(clean,record.channels);
  }
  const {record,clean,log,metrics} = await run(ref);
  const row = log.groups.flatMap(g=>g.rows).find(e=>e.changed);
  assert.equal(row.modification.method,"EMG-HP25-1");
  assert.equal(row.attempts.length,4);
  assert.equal(row.outcome,"modifiedUncertain");
  assert.equal(row.referenceCheck,null);
  assert.deepEqual(clean[1],ref);
  assert.ok(log.changed>0);
  const a = Math.round(row.start*fs), b = Math.round(row.end*fs);
  assert.deepEqual(clean[0].slice(0,a+1),eeg.slice(0,a+1));
  assert.deepEqual(clean[0].slice(b-1),eeg.slice(b-1));
  const grouped = groupDecisionEvents(log,record);
  assert.deepEqual(grouped[0].referenceLeads,[1]);
  const summary = summarizeCleaning({record,clean,metrics,auditLog:log,applied:config,grouped});
  assert.match(summary.headline,/肌电/);
});
