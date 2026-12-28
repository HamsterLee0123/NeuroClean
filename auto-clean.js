import { jointEvidence, correlation } from "./joint.js";
import { rhythms } from "./rhythm.js";
import { noiseEstimate } from "./noise-tcn.js";
import {
  bands,
  deepDenoise,
  powers,
  resample,
  version,
} from "./preservation.js";
import { calculateMetrics } from "./signal.js";

// Exploratory operating points, not validated clinical cutoffs.
const policy = {
  id: "NC-auto-1",
  detector: version + " + TCN run 9",
  denoiser: version + " CNN-F",
  nsrDb: 0,
  tcnHz: 125,
  cnnHz: 100,
  localThreshold: 0.5,
  persistentFraction: 0.8,
  maxPeerShift: 0.25,
  spatialR: 0.65,
  referenceVeto: 0.25,
  taperMs: 50,
  maxChangeDb: 3,
  maxPeakRatio: 1.2,
  bandsHz: bands,
  contextSec: 8,
  coreSec: 4,
  tcnWindowSec: 2,
  tcnStepSec: 1,
};

function peak(x) {
  const mean = x.reduce((a, b) => a + b, 0) / x.length;
  return x.reduce((m, v) => Math.max(m, Math.abs(v - mean)), 0);
}

export function riskCheck(before, after) {
  const input = powers(before),
    candidate = powers(after);
  const db = {};
  for (const k of Object.keys(input))
    db[k] = 10 * Math.log10((candidate[k] + 1e-10) / (input[k] + 1e-10));
  const peakRatio = peak(after) / Math.max(peak(before), 1e-9);
  const failed = Object.keys(db).filter(
    (k) => !Number.isFinite(db[k]) || Math.abs(db[k]) > policy.maxChangeDb,
  );
  if (!(peakRatio <= policy.maxPeakRatio)) failed.push("peak");
  return { input, candidate, db, peakRatio, failed };
}

const overlap = (a, b) => a.start < b.end && b.start < a.end;
function nsr(x, fs, pos) {
  const segment = x.subarray(pos, pos + Math.round(2 * fs));
  return noiseEstimate(resample(segment, fs, 250, 125));
}

function assess(record, ch, byLead, from, to, log, out) {
  const { fs, channels } = record,
    raw = channels[ch];
  const start = Math.max(
    0,
    Math.min(from - 2, raw.length / fs - policy.contextSec),
  );
  const base = Math.round(start * fs),
    n = Math.round(8 * fs);
  const slice = raw.subarray(base, base + n);
  const rows = jointEvidence(record, byLead, ch, base / fs, (base + n) / fs)
    .filter((e) => overlap(e, { start: from, end: to }))
    .map((e) => ({
      ...e,
      start: Math.max(from, e.start),
      end: Math.min(to, e.end),
    }));
  if (!rows.length) return;
  const group = { ch, start: base / fs, rows, windows: [] };
  log.groups.push(group);
  for (const e of rows) {
    if (!e.supported) e.reason = "unsupported";
    else if (rows.some((b) => b.type !== e.type && overlap(b, e)))
      e.reason = "mixed";
  }
  if (rows.every((e) => e.reason)) return;
  const input = resample(slice, fs);
  const candidates = rhythms(input);
  // Use the nearest 2 s window for each local mark, never the whole bin as a mask.
  const split = [];
  for (const e of rows) {
    if (e.reason) {
      split.push(e);
      continue;
    }
    for (let j = Math.floor(e.start); j < e.end; j++) {
      const part = {
        ...e,
        start: Math.max(j, e.start),
        end: Math.min(j + 1, e.end),
      };
      split.push(part);
      const conflicts = candidates.filter((r) =>
        overlap(part, {
          start: group.start + r.a / 100,
          end: group.start + r.b / 100,
        }),
      );
      if (conflicts.length) {
        part.reason = "rhythm";
        part.rhythms = conflicts.map((r) => r.type);
        continue;
      }
      const frames = log.tcn[ch];
      const center = (part.start + part.end) / 2 - 1;
      const left = Math.max(0, Math.min(frames.length - 1, Math.floor(center)));
      const right = frames[left + 1];
      const frame =
        right && right.sample / fs - center < center - frames[left].sample / fs
          ? right
          : frames[left];
      const pos = frame.sample - base;
      let w = group.windows.find((w) => w.pos === pos);
      if (!w) {
        w = { pos, start: frame.sample / fs, before: frame.nsr };
        group.windows.push(w);
      }
      part.window = w.start;
      const head = e.type === "blink" ? "eog" : "emg";
      if (!Number.isFinite(w.before?.[head]) || w.before[head] < policy.nsrDb)
        part.reason = "weak";
    }
  }
  group.rows = split;
  const active = split.filter((e) => !e.reason);
  if (!active.length) return;
  const candidate = deepDenoise(slice, fs, { mode: "F", strength: 100 });
  const trial = slice.slice();
  const fade = Math.max(1, Math.round((fs * policy.taperMs) / 1000));
  for (const e of active) {
    const a = Math.round(e.start * fs) - base,
      b = Math.round(e.end * fs) - base;
    for (let t = a; t < b; t++) {
      const m =
        (1 -
          Math.cos(Math.PI * Math.min(1, (t - a) / fade, (b - 1 - t) / fade))) /
        2;
      trial[t] += m * (candidate[t] - slice[t]);
    }
  }
  // Compare the actual tapered proposal, not the unmasked network prediction.
  group.guard = riskCheck(input, resample(trial, fs));
  for (const w of group.windows) {
    const hits = active.filter((e) => e.window === w.start);
    if (!hits.length) continue;
    w.after = nsr(trial, fs, w.pos);
    for (const e of hits) {
      const head = e.type === "blink" ? "eog" : "emg";
      if (!Number.isFinite(w.after?.[head]) || w.after[head] >= w.before[head])
        group.guard.failed.push(head);
    }
  }
  for (const e of active) {
    const a = Math.max(0, Math.round((e.start - 0.25) * fs) - base);
    const b = Math.min(n, Math.round((e.end + 0.25) * fs) - base);
    const pair = (i) => {
      const peer = channels[i].subarray(base, base + n);
      return [correlation(slice, peer, a, b), correlation(trial, peer, a, b)];
    };
    if (e.type === "blink" && e.reference) {
      e.eogRawR = pair(e.reference.index);
      const [r, s] = e.eogRawR;
      if (
        Math.abs(r) >= 0.65 &&
        (!Number.isFinite(s) || Math.abs(s) >= Math.abs(r))
      )
        group.guard.failed.push("reference");
    }
    const shifts = e.others
      .map((p) => pair(p.index))
      .filter((v) => v.every(Number.isFinite))
      .map(([r, s]) => Math.abs(r - s));
    if (shifts.length) {
      e.maxPeerShift = Math.max(...shifts);
      if (e.maxPeerShift > policy.maxPeerShift)
        group.guard.failed.push("spatial");
    }
  }
  const rollback = group.guard.failed.length > 0;
  for (const e of active) {
    e.reason = rollback ? "rollback" : "apply";
    if (!rollback) {
      const a = Math.round(e.start * fs),
        b = Math.round(e.end * fs);
      out.set(trial.subarray(a - base, b - base), a);
    }
  }
}

export async function autoClean(record, scan, progress, yieldPage) {
  const started = performance.now();
  const { fs, channels, types, qc } = record;
  const seconds = channels[0].length / fs;
  const clean = channels.map((x) => x.slice());
  const log = {
    policy,
    at: new Date().toISOString(),
    groups: [],
    skipped: [],
    warnings: scan.warnings,
    tcn: channels.map(() => []),
    local: scan.byLead,
    shared: scan.events,
    ranges: [],
    changed: 0,
    affected: 0,
  };
  const byLead = scan.byLead.map((list, ch) => {
    if (types[ch] !== "EEG") return [];
    const flags = qc[ch].flags.filter((s) => /平直|削顶|量程|振幅偏大/.test(s));
    if (fs < 125 || seconds < 8) flags.push("需至少 125 Hz、8 秒");
    if (scan.warnings.some((w) => w.channel === ch)) flags.push("持续高频");
    if (!flags.length) return list;
    log.skipped.push({ ch, flags });
    return [];
  });
  const eligible = types.flatMap((t, ch) =>
    t === "EEG" && !log.skipped.some((e) => e.ch === ch) ? [ch] : [],
  );
  let last = 0;
  for (const [i, ch] of eligible.entries()) {
    const list = byLead[ch],
      raw = channels[ch];
    const final = raw.length - Math.round(2 * fs);
    const frames = log.tcn[ch];
    for (let j = 0; ; j++) {
      const sample = Math.min(final, Math.round(j * fs));
      frames.push({ sample, nsr: nsr(raw, fs, sample) });
      if (performance.now() - last > 90) {
        progress((i + (0.75 * sample) / final) / eligible.length);
        if (yieldPage) await yieldPage();
        last = performance.now();
      }
      if (sample === final) break;
    }
    const cores = new Set();
    for (const e of list)
      for (let t = Math.floor(e.start / 4) * 4; t < e.end; t += 4) cores.add(t);
    const firstGroup = log.groups.length;
    for (const t of cores) {
      if (performance.now() - last > 90) {
        progress((i + 0.75 + (0.25 * t) / seconds) / eligible.length);
        if (yieldPage) await yieldPage();
        last = performance.now();
      }
      assess(record, ch, byLead, t, Math.min(t + 4, seconds), log, clean[ch]);
    }
    let changed = 0;
    for (let t = 0; t < raw.length;) {
      if (raw[t] === clean[ch][t]) {
        t++;
        continue;
      }
      const first = t;
      while (t < raw.length && raw[t] !== clean[ch][t]) t++;
      log.ranges.push({ ch, first, end: t });
      changed += t - first;
    }
    log.changed += changed;
    if (changed) log.affected++;
    // Final output can include accepted edits from adjacent groups.
    for (const g of log.groups.slice(firstGroup)) {
      if (!g.guard || g.guard.failed.length) continue;
      const p = Math.round(g.start * fs);
      g.outputPower = powers(
        resample(clean[ch].subarray(p, p + Math.round(8 * fs)), fs),
      );
    }
  }
  progress(1);
  const metrics = calculateMetrics(record, clean);
  metrics.seconds = (performance.now() - started) / 1000;
  return { clean, metrics, log };
}
