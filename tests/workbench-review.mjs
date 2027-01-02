import test from "node:test";
import assert from "node:assert/strict";
import { eventTime, groupDecisionEvents, summarizeCleaning, buildExportManifest } from "../workbench-review.js";

const mockRecord = (withRef = false) => ({
  name: "sub01.edf",
  fs: 200,
  names: ["Fp1", "Fp2", "Cz", "VEOG"],
  types: ["EEG", "EEG", "EEG", "EOG"],
  channels: [
    new Float32Array(2000),
    new Float32Array(2000),
    new Float32Array(2000),
    new Float32Array(2000),
  ],
  reference: withRef ? [new Float32Array(2000)] : undefined,
});

const mockLog = {
  skipped: [],
  ranges: [
    { ch: 0, first: 400, end: 500 },
    { ch: 1, first: 405, end: 505 },
  ],
  changed: 200,
  affected: 2,
  groups: [
    {
      ch: 0,
      rows: [
        {
          type: "blink",
          start: 2.0,
          end: 2.5,
          changed: true,
          reason: "apply",
          outcome: "referenceImproved",
          strength: 50,
          reference: { index: 3, name: "VEOG", r: 0.85 },
          referenceCheck: { metric: "correlation", index: 3, name: "VEOG", before: 0.82, after: 0.31, improved: true },
        },
        {
          type: "blink",
          start: 6.0,
          end: 6.4,
          changed: false,
          reason: "rhythm",
          outcome: "unchanged",
        },
      ],
    },
    {
      ch: 1,
      rows: [
        {
          type: "blink",
          start: 2.02,
          end: 2.52,
          changed: true,
          reason: "apply",
          outcome: "modifiedUncertain",
          strength: 75,
          reference: { index: 3, name: "VEOG", r: 0.8 },
        },
        {
          type: "blink",
          start: 6.05,
          end: 6.45,
          changed: false,
          reason: "rollback",
          outcome: "riskRollback",
          attempts: [{ strength: 25, failed: ["Delta"] }],
        },
      ],
    },
  ],
};

test("groupDecisionEvents merges simultaneous multi-channel blinks while keeping per-channel entries", () => {
  const rec = mockRecord(false);
  const events = groupDecisionEvents(mockLog, rec);
  assert.equal(events.length, 2);
  assert.deepEqual(events[0].channels.sort(), [0, 1]);
  assert.equal(events[0].entries.length, 2);
  assert.equal(events[0].modified, true);
  assert.deepEqual(events[0].referenceLeads, [3]);
  assert.equal(events[1].modified, false);
  assert.equal(events[1].hasConflict, true);
  assert.equal(events[1].needsReview, true);
});

test("summarizeCleaning hides SNR for real EEG and shows SNR only when synthetic reference exists", () => {
  const realRec = mockRecord(false);
  const grouped = groupDecisionEvents(mockLog, realRec);
  const realSummary = summarizeCleaning({
    record: realRec,
    clean: realRec.channels,
    metrics: { improvement: 8.5, removed: 4.2, attenuation: 12.1, seconds: 0.4 },
    applied: { mode: "auto", branch: "NC-auto-Mix" },
    auditLog: mockLog,
    grouped,
    syncReview: { events: [], index: 0 },
  });
  assert.equal(realSummary.metrics.length, 4);
  assert.ok(!realSummary.metrics.some(m => /信噪比|SNR/.test(m.label)));
  assert.match(realSummary.metrics[2].label, /独立 EOG 参考/);
  assert.match(realSummary.metrics[2].value, /1\/1/);
  assert.match(realSummary.headline, /共 2 处疑似眼电，处理了 1 处，保留了 1 处/);

  const synRec = mockRecord(true);
  const synSummary = summarizeCleaning({
    record: synRec,
    clean: synRec.channels,
    metrics: { improvement: 8.5, removed: 4.2, attenuation: 12.1, seconds: 0.4 },
    applied: { mode: "auto", branch: "NC-auto-Mix" },
    auditLog: mockLog,
    grouped,
    syncReview: { events: [], index: 0 },
  });
  assert.equal(synSummary.metrics[2].label, "信噪比提升");
  assert.match(synSummary.metrics[2].value, /\+8\.5 dB/);
});

test("buildExportManifest lists source, baseline, methods, scope and review count transparently", () => {
  const rec = { ...mockRecord(false), drift: { mode: "linear", label: "去除线性趋势" } };
  const grouped = groupDecisionEvents(mockLog, rec);
  const m = buildExportManifest({
    record: rec,
    steps: [],
    applied: { mode: "auto", branch: "NC-auto-Mix" },
    clean: rec.channels,
    grouped,
    stepNameFn: () => "尝试去除眼电",
  });
  assert.equal(m.source, "sub01.edf");
  assert.match(m.baseline, /去除线性趋势/);
  assert.match(m.methods, /尝试去除眼电/);
  assert.match(m.scope, /4 路/);
  assert.equal(m.hasReview, true);
  assert.equal(m.ready, true);
});

test("waveform navigation centers local marks and preserves shared peaks", () => {
  assert.equal(eventTime({start: 12, end: 12.5}), 12.25);
  assert.equal(eventTime({start: 12, end: 12.5, peak: NaN}), 12.25);
  assert.equal(eventTime({start: 0, end: 1, peak: 0}), 0);
});
