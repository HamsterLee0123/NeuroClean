import test from "node:test";
import assert from "node:assert/strict";
import { autoClean, riskCheck } from "../auto-clean.js";
import { processRecord } from "../engine.js";
import { mix } from "../model/mix.js";
import { deepDenoise } from "../preservation.js";
import { demo } from "../signal.js";
import { inspect } from "../quality.js";
import { scanChannel, sharedEvents } from "../detector.js";

function screen(record) {
  const byLead = record.channels.map((x, i) =>
    record.types[i] === "EEG" ? scanChannel(x, record.fs).events : [],
  );
  return { byLead, events: sharedEvents(byLead, record), warnings: [] };
}

test("Large spectral shifts and new peaks fail the risk checks", () => {
  const x = Float64Array.from({ length: 800 }, (_, i) =>
    Math.sin((Math.PI * i) / 5),
  );
  assert.deepEqual(riskCheck(x, x).failed, []);
  const g = riskCheck(
    x,
    x.map((t) => 3 * t),
  );
  assert.ok(g.failed.includes("peak") && g.failed.includes("Alpha"));
});

test("Historical Real-F control logs TCN, leaves raw data, references, rejected and unmarked samples intact", async () => {
  const d = demo("blink");
  const record = inspect({ ...d, units: d.names.map(() => "μV") });
  const before = record.channels.map((x) => x.slice());
  const scan = screen(record);
  const { clean, log } = await autoClean(record, scan, () => {}, undefined, "NC-auto-2.4");
  assert.deepEqual(record.channels, before);
  assert.deepEqual(clean.at(-1), before.at(-1));
  assert.equal(log.tcn[0].length, 19);
  assert.equal(log.tcn.at(-1).length, 0);
  const masks = before.map((x) => new Uint8Array(x.length));
  const seen = new Set();
  for (const g of log.groups)
    for (const row of g.rows) {
      seen.add(row.reason);
      if (row.reason !== "apply") continue;
      assert.ok(row.supported && g.guard.failed.length === 0 && g.outputPower);
      masks[g.ch].fill(
        1,
        Math.round(row.start * d.fs),
        Math.round(row.end * d.fs),
      );
    }
  assert.ok(seen.has("rollback") && seen.has("rhythm"));
  // Failure to reduce a proxy is not, by itself, a fidelity risk.
  const rows = log.groups.flatMap(g => g.rows);
  assert.equal(log.funnel.outcomes.unchanged, rows.length);
  assert.ok(rows.every(e => e.outcome === "unchanged"));
  let n = 0;
  clean.forEach((x, i) =>
    x.forEach((v, j) => {
      if (v !== before[i][j]) {
        assert.equal(masks[i][j], 1);
        n++;
      }
    }),
  );
  assert.equal(n, log.changed);
  let total = 0;
  for (const { ch, first, end } of log.ranges) {
    for (let t = first; t < end; t++)
      assert.notEqual(clean[ch][t], before[ch][t]);
    total += end - first;
  }
  assert.equal(total, n);
});

test("NC-auto-Mix writes only approved ocular residuals from Mix-F on the original grid", async () => {
  const d = demo("blink");
  const record = inspect({ ...d, units: d.names.map(() => "μV") });
  const { fs } = record, before = record.channels.map(x => x.slice());
  const config = { mode: "auto" };
  const { clean, log } = await processRecord({ record, scan: screen(record), config }, () => {});
  assert.deepEqual(record.channels, before);
  assert.equal(log.policy.id, "NC-auto-Mix");
  assert.equal(log.policy.denoiser, "NC-Mix-1 CNN-F");
  assert.equal(log.policy.epoch, 16);
  assert.ok(log.changed > 0 && log.funnel.outcomes.riskRollback > 0);
  const rows = log.groups.flatMap(g => g.rows);
  const selected = rows.filter(e => e.changed).map(e => e.attempts.find(a => a.strength === e.strength));
  assert.ok(selected.some(a => a.db.Delta < -3 && Math.abs(a.backgroundDeltaDb) <= 3));
  assert.ok(selected.some(a => a.rawPeerShift > .25 && a.maxPeerShift <= .25));
  assert.ok(selected.every(a => a.rhythms.checked === a.rhythms.retained));
  assert.ok(rows.some(e => e.attempts?.some(a => a.eogAdjusted && a.failed.includes("spatial"))));
  // Fixed demo, all EEG samples. Known zero injection is independent of
  // the detected masks. The previous guard left 86.79% pooled projection.
  let dot = 0, power = 0;
  for (const [ch, x] of record.channels.entries()) {
    if (record.types[ch] !== "EEG") continue;
    for (let j=0; j<x.length; j++) {
      const noise = x[j]-d.reference[ch][j];
      if (!noise) assert.equal(clean[ch][j],x[j]);
      dot += noise*(clean[ch][j]-d.reference[ch][j]);
      power += noise*noise;
    }
  }
  assert.ok(Math.abs(dot/power) < .8679);
  const first = rows.find(e => e.changed);
  assert.ok(first.start < first.eyeEvent.seed[0] && first.end > first.eyeEvent.seed[1]);
  assert.ok(first.start < 1 && first.end > 1);
  assert.ok(rows.some(e => e.changed && e.start < 4 && e.end > 4));
  assert.ok(rows.some(e => e.strength > 25 && !e.attempts[0].failed.length));
  let count = 0;
  for (const g of log.groups) {
    const base = Math.round(g.start * fs);
    const raw = record.channels[g.ch].subarray(base, base + 8 * fs);
    const expected = before[g.ch];
    for (const e of g.rows) {
      if (e.attempts) {
        assert.equal(e.type, "blink");
        assert.ok(e.supported && e.ocular.supported);
        assert.deepEqual(e.attempts.map(a => a.strength), [25,50,75,100]);
        const eligible = e.attempts.filter(a => !a.failed.length);
        eligible.sort((a,b) => a.projection[1] - b.projection[1]);
        assert.equal(e.strength, eligible[0]?.strength);
        assert.ok(eligible.every(a => a.projection[1] < a.projection[0]));
      }
      if (e.reason !== "apply") {
        assert.equal(e.modification, undefined);
        continue;
      }
      const mean = raw.reduce((sum, v) => sum + v, 0) / raw.length;
      const input = Float64Array.from(raw, v => v - mean);
      const mixF = deepDenoise(input, fs, { mode: "F", strength: 100 }, mix.models);
      const a = Math.round(e.start * fs), b = Math.round(e.end * fs), fade = Math.round(.05 * fs);
      for (let t = a; t < b; ++t) {
        const taper = (1 - Math.cos(Math.PI * Math.min(1, (t-a)/fade, (b-1-t)/fade))) / 2;
        expected[t] += (e.strength / 100) * taper * (mixF[t-base] - input[t-base]);
      }
      const delta = Array.from(expected.subarray(a,b), (v,i) => v - raw[a-base+i]);
      const samples = delta.filter(v => v !== 0).length;
      assert.deepEqual(e.modification, {
        weights: log.policy.denoiser, epoch: 16, samples,
        rmsUv: Math.sqrt(delta.reduce((sum,v) => sum + v*v, 0) / delta.length),
        peakUv: Math.max(...delta.map(Math.abs)),
      });
      count += samples;
    }
  }
  assert.equal(count, log.changed);
  assert.deepEqual(clean, before);
});

test("NC-auto-Mix leaves muscle marks and overlapping blinks unchanged", async () => {
  const d = demo("blink");
  const record = inspect({ ...d, units: d.names.map(() => "μV") });
  const scan = screen(record);
  scan.byLead = scan.byLead.map((list,ch) => list.flatMap(e =>
    [e, { ...e, type: "muscle", emg: ch < 2 ? { broad:true, burst:true } : { peak:38 } }]));
  const { clean, log } = await processRecord({
    record, scan, config: { mode: "auto", branch: "NC-auto-2.4" },
  }, () => {});
  assert.equal(log.policy.id, "NC-auto-Mix");
  const rows = log.groups.flatMap(g => g.rows);
  assert.ok(rows.some(e => e.reason === "mixed" && e.strongEye));
  assert.ok(rows.some(e => e.reason === "mixEyeOnly"));
  assert.equal(log.funnel.trials, 0);
  assert.deepEqual(clean, record.channels);
});

test("only a strong EOG can open an unresolved high overlap, with every guard still active", async () => {
  const d = demo("blink");
  const record = inspect({ ...d, units: d.names.map(() => "μV") });
  const scan = screen(record);
  scan.byLead = scan.byLead.map(list => list.filter(e => e.start < 5));
  // First alert touches only the recovered tail. Second crosses the four-second core.
  scan.byLead[0].push({ type:"muscle", start:.96, end:1.1 }, { type:"muscle", start:3.99, end:4.2 });
  scan.byLead[1].push({ type:"muscle", start:.7, end:1, emg:{ peak:38 } },
    { type:"muscle", start:4, end:4.5, emg:{ broad:true, burst:true } });
  scan.byLead[3].push({ type:"muscle", start:4, end:4.25 });
  const run = () => autoClean(record, scan, () => {});
  const { log, clean } = await run();
  const rows = log.groups.flatMap(g => g.rows);
  assert.equal(log.policy.id, "NC-auto-Mix");
  assert.ok(rows.some(e => e.reason === "unresolvedHigh"));
  assert.ok(rows.some(e => e.reason === "protectedPeak"));
  assert.ok(rows.some(e => e.reason === "mixEyeOnly"));
  assert.ok(rows.every(e => !e.attempts || e.type === "blink"));
  assert.ok(rows.some(e => e.highOverlap && e.reason === "rhythm" && !e.attempts));
  const eyes = rows.filter(e => e.highOverlap && e.attempts);
  assert.equal(eyes.length,2);
  for (const e of eyes) {
    assert.ok(e.changed && e.attempts.length === 4);
    const allowed = e.attempts.filter(a => !a.failed.length);
    assert.ok(allowed.every(a => a.highChange <= .05));
    assert.equal(e.strength, allowed.sort((a,b) => a.projection[1]-b.projection[1])[0].strength);
    assert.ok(e.attempts.some(a => a.highChange > .05 && a.failed.includes("highChange")));
  }
  assert.deepEqual(clean[1], record.channels[1]);
  record.types[8] = "AUX";
  const spatialOnly = await run();
  assert.deepEqual(spatialOnly.clean[0], record.channels[0]);
  assert.ok(spatialOnly.log.groups.some(g => g.ch === 0 && g.rows.some(e => e.reason === "mixed")));
});

test("Mix rejects truncated evidence and checks the full event for QC and muscle", async () => {
  const d = demo("blink");
  const record = inspect({ ...d, units: d.names.map(() => "μV") });
  const scan = screen(record);
  scan.byLead = scan.byLead.map(list => list.filter(e => e.start < 1));
  // Outside the short detector hit, but inside the recovered blink.
  record.qc[0].localQC = [{ start: .94, end: .99, level: 2 }];
  scan.byLead[1].push({ start: .96, end: 1.07, type: "muscle", emg: { broad:true, burst:true } });
  const run = () => autoClean(record, scan, () => {}, undefined, "NC-auto-Mix");
  const { clean, log } = await run();
  for (const [ch,reason] of [[0,"localQC"],[1,"mixed"]]) {
    assert.ok(log.groups.some(g => g.ch === ch && g.rows.some(e => e.eyeEvent && e.reason === reason)));
    assert.deepEqual(clean[ch], record.channels[ch]);
  }
  record.channels = record.channels.map(x => x.subarray(128));
  scan.byLead = scan.byLead.map(list => list.map(e => ({...e,start:e.start-.5,end:e.end-.5})));
  const truncated = await run();
  assert.ok(truncated.log.groups.some(g => g.rows.some(e => e.reason === "mixBoundary")));
  assert.equal(truncated.log.changed,0);
  assert.deepEqual(truncated.clean, record.channels);
});

test("No usable signals or low sample rate produces an explicit unchanged result", async () => {
  for (const fs of [100, 500]) {
    const x = new Float32Array(8 * fs);
    const d = inspect({ names: ["Fp1"], channels: [x], fs, units: ["μV"] });
    const { clean, log } = await autoClean(d, screen(d), () => {});
    assert.equal(log.skipped.length, 1);
    assert.deepEqual(clean, [x]);
    assert.equal(log.changed, 0);
  }
});

test("Unknown montage cannot supply spatial evidence, even for identical signals", async () => {
  const x = demo("blink").channels[0].slice(0, 8 * 256);
  const d = inspect({
    names: ["Ch1", "Ch2"],
    channels: [x, x.slice()],
    fs: 256,
    units: ["μV", "μV"],
  });
  d.standard = "other";
  const { log } = await autoClean(d, screen(d), () => {});
  assert.ok(log.groups.length > 0);
  assert.ok(
    log.groups.every((g) => g.rows.every((e) => e.reason === "unsupported")),
  );
  assert.equal(log.changed, 0);
});

test("500/1000 Hz preserve the original grid, triggers and the uncovered tail", async () => {
  for (const fs of [500, 1000]) {
    const d = demo("blink");
    const n = 8 * fs + Math.round(fs * 0.37);
    const signals = [0, 1, 8].map((ch) =>
      Float32Array.from(
        { length: n },
        (_, i) => d.channels[ch][Math.floor((i * d.fs) / fs)],
      ),
    );
    const trigger = new Float32Array(n);
    trigger[fs] = 7;
    const rec = inspect({
      format: "CSV",
      fs,
      channels: [...signals, trigger],
      names: ["Fp1", "Fp2", "EOG", "Trigger"],
      types: ["EEG", "EEG", "EOG", "STIM"],
      units: ["μV", "μV", "μV", ""],
    });
    const { log, clean } = await autoClean(rec, screen(rec), () => {});
    assert.equal(log.tcn[0].at(-1).sample, n - 2 * fs);
    assert.deepEqual(clean.slice(2), rec.channels.slice(2));
    assert.equal(rec.events[0].onset, 1);
    for (const ch of [0, 1]) {
      const ranges = log.groups
        .filter((g) => g.ch === ch)
        .flatMap((g) => g.rows)
        .filter((r) => r.reason === "apply");
      assert.equal(clean[ch].length, n);
      clean[ch].forEach((v, i) => {
        assert.ok(Number.isFinite(v));
        if (
          !ranges.some(
            (e) => i >= Math.round(e.start * fs) && i < Math.round(e.end * fs),
          )
        )
          assert.equal(v, rec.channels[ch][i]);
      });
    }
  }
});

test("historical Real-F guard accepts the first passing strength and preserves the rest", async () => {
  const fs=256;
  const x=demo("blink").reference[0].slice(0,fs*8).map((v,i)=>
    v-120*Math.exp(-Math.abs(i/fs-2.18)/(i/fs<2.18 ? .025 : .15)));
  const rec=inspect({fs,names:["Fp1","Fp2"],channels:[x,x.slice()],units:["μV","μV"]});
  const {clean,log}=await autoClean(rec,screen(rec),()=>{},undefined,"NC-auto-2.4");
  const accepted=log.groups.flatMap(g=>g.rows).filter(r=>r.reason==="apply");
  assert.ok(log.changed>0 && accepted.length>0);
  assert.equal(log.policy.id, "NC-auto-2.4");
  for (const r of accepted) {
    assert.equal(r.modification.weights, "NC-Real-1 CNN-F");
    assert.equal(r.outcome, "modifiedUncertain");
    assert.equal(r.strength,25);
    assert.equal(r.attempts.length,1);
    assert.ok(r.attempts[0].reduction >= log.policy.minReduction[r.type]);
  }
  // Two synchronized frontal leads alone cannot establish frontal dominance.
  const result = await autoClean(rec, screen(rec), () => {}, undefined, "NC-auto-Mix");
  assert.ok(result.log.groups.some(g => g.rows.some(e => e.reason === "mixEvidence")));
  assert.equal(result.log.funnel.trials, 0);
  assert.deepEqual(result.clean, rec.channels);
  assert.equal(log.outsideMaskChanged,0);
  clean[0].forEach((v,i)=>{
    if (!accepted.some(r=>i>=Math.round(r.start*fs)&&i<Math.round(r.end*fs))) assert.equal(v,x[i]);
  });
});

test("a new 14 Hz spectral line is checked separately from waveform peak height",()=>{
  const x=Float64Array.from({length:800},(_,i)=>Math.sin(.2*Math.PI*i));
  const y=x.map((v,i)=>v+.1*Math.sin(.28*Math.PI*i));
  assert.ok(riskCheck(x,y).newPeaks.includes(14));
});

import { explainUnchanged } from "../audit.js";
test("zero changes distinguish skip, detection, evidence and rollback", () => {
  const log = { skipped: [{flags:["持续高频"]}], groups:[] };
  assert.match(explainUnchanged(log,1).title,/全部/);
  assert.match(explainUnchanged(log,2).title,/未定位/);
  const row = {reason:"weak"};
  log.groups.push({rows:[row]});
  assert.match(explainUnchanged(log,2).detail,/TCN/);
  row.reason = "rollback";
  row.attempts = [{failed:["residual"]},{failed:["residual"]}];
  assert.match(explainUnchanged(log,2).detail,/降幅不足 1段/);
});

test("only a held-out reference or clean target can establish metric improvement", async () => {
  const fs = 256;
  const base = demo("blink").reference[0].slice(0, 8 * fs);
  const pulse = base.map((_, i) =>
    -120 * Math.exp(-Math.abs(i/fs - 2.18) / (i/fs < 2.18 ? .025 : .15)));
  const x = base.map((v, i) => v + pulse[i]);
  const eog = pulse.map((v, i) => v + 2*Math.sin(i*.08));
  const check = async (extra, target) => {
    const channels = [x, x.slice(), eog, extra];
    const d = inspect({ fs, names: ["Fp1","Fp2","VEOG","HEOG"], channels,
      units: channels.map(() => "μV") });
    if (target) d.reference = [target, target];
    const { log, clean } = await autoClean(d, screen(d), () => {}, undefined, "NC-auto-2.4");
    const rows = log.groups.flatMap(g => g.rows);
    assert.equal(Object.values(log.funnel.outcomes).reduce((a,b) => a+b), rows.length);
    const row = rows.find(e => e.changed);
    assert.equal(row.reference.name, "VEOG");
    return { row, output: clean[0] };
  };
  const copy = await check(eog.map(v => -v));
  assert.equal(copy.row.outcome, "modifiedUncertain");
  assert.equal(copy.row.referenceCheck, null);
  const independent = await check(eog.map((v,i) => -v + 5*Math.sin(i*.05)));
  assert.equal(independent.row.outcome, "referenceImproved");
  const { name, before, after } = independent.row.referenceCheck;
  assert.equal(name, "HEOG");
  assert.ok(before < 0 && Math.abs(after) < Math.abs(before));
  assert.deepEqual(independent.output, copy.output);
  const known = await check(eog, base);
  assert.equal(known.row.referenceCheck.metric, "rmseUv");
  assert.equal(known.row.outcome, "referenceImproved");
  const worse = await check(eog, x);
  assert.equal(worse.row.outcome, "modifiedUncertain");
  assert.deepEqual(worse.output, known.output);
});

test("a rejected projection that violated fidelity limits restores the input", async () => {
  const fs = 256;
  const x = demo("blink").reference[0].slice(0, 8*fs).map((v, i) =>
    v - 200*Math.exp(-Math.abs(i/fs - 2.18)/(i/fs < 2.18 ? .025 : .15)));
  const record = inspect({fs, names:["Fp1","Fp2"], channels:[x, x.slice()], units:["μV","μV"]});
  const { log, clean } = await autoClean(record, screen(record), () => {}, undefined, "NC-auto-2.4");
  assert.deepEqual(clean, record.channels);
  assert.equal(log.funnel.outcomes.riskRollback, 2);
  for (const row of log.groups.flatMap(g => g.rows)) {
    assert.equal(row.outcome, "riskRollback");
    assert.ok(row.attempts.some(a => a.fidelityRisk && a.failed.includes("morphology")));
  }
});

test("Delta guard distinguishes common ocular loss, residual damage and amplification", () => {
  const x = Float64Array.from({length:800}, (_,i) => Math.sin(.04*Math.PI*i));
  const y = x.map(v => .3*v);
  assert.ok(riskCheck(x,y).failed.includes("Delta"));
  assert.ok(!riskCheck(x,y,0).failed.includes("Delta"));
  for (const db of [-3.01,3.01,NaN]) assert.ok(riskCheck(x,y,db).failed.includes("Delta"));
  assert.ok(riskCheck(y,x,0).failed.includes("Delta"));
});

test("an EMG-only custom step cannot silently run the Mix-F blink correction", async () => {
  const d = demo("blink");
  const record = inspect({...d, units:d.names.map(()=>"μV")});
  const config = {mode:"auto",branch:"NC-auto-Mix",emgRegression:true,emgOnly:true};
  const {clean,log} = await processRecord({record,scan:screen(record),config},()=>{});
  assert.deepEqual(clean,record.channels);
  assert.equal(log.policy.id,"EMG-HP25-1");
  assert.ok(log.groups.every(g=>g.rows.every(r=>r.type==="muscle")));
});
