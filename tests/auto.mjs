import test from "node:test";
import assert from "node:assert/strict";
import { autoClean, riskCheck } from "../auto-clean.js";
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

test("Auto-clean logs TCN, leaves raw data, references, rejected and unmarked samples intact", async () => {
  const d = demo("blink");
  const record = inspect({ ...d, units: d.names.map(() => "μV") });
  const before = record.channels.map((x) => x.slice());
  const scan = screen(record);
  const { clean, log } = await autoClean(record, scan, () => {});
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

test("adaptive guard accepts the first passing strength and preserves the rest", async () => {
  const fs=256;
  const x=demo("blink").reference[0].slice(0,fs*8).map((v,i)=>
    v-120*Math.exp(-Math.abs(i/fs-2.18)/(i/fs<2.18 ? .025 : .15)));
  const rec=inspect({fs,names:["Fp1","Fp2"],channels:[x,x.slice()],units:["μV","μV"]});
  const {clean,log}=await autoClean(rec,screen(rec),()=>{});
  const accepted=log.groups.flatMap(g=>g.rows).filter(r=>r.reason==="apply");
  assert.ok(log.changed>0 && accepted.length>0);
  for (const r of accepted) {
    assert.equal(r.strength,25);
    assert.equal(r.attempts.length,1);
    assert.ok(r.attempts[0].reduction >= log.policy.minReduction[r.type]);
  }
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
