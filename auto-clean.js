import {profileBlock,profileGuard} from "./profile.js";
import { zeroPhase } from "./artifacts.js";
import { blinkEvents } from "./blink-event.js";
import { qualityAt, qcLabels, localPolicy } from "./quality.js";
import {reviewSpatial} from "./spatial.js";
import { musclePairR, jointEvidence, correlation, trace, referenceLead } from "./joint.js";
import { rhythms, stft } from "./rhythm.js";
import { mix } from "./model/mix.js";
import { real } from "./model/real.js";
import { noiseEstimate } from "./noise-tcn.js";
import {
  bands,
  spectrum,
  bandPeak,
  bandPowers,
  deepDenoise,
  powers,
  resample,
} from "./preservation.js";
import { calculateMetrics } from "./signal.js";

// Exploratory operating points, not validated clinical cutoffs.
const policy = {
  id: "NC-auto-Mix",
  localPolicy,
  tcnScope: "candidate-windows",
  strengths: [25, 50, 75, 100],
  minReduction: { blink: 0.01, muscle: 0.01 },
  maxSlopeRatio: 1.2,
  maxHighChange: 0.05,
  durationTolerance: 0.2,
  minShapeR: 0.95,
  newPeakGainDb: 6,
  detector: real.version + " + TCN run 9",
  nsrDb: 0,
  tcnHz: 125,
  cnnHz: 100,
  localThreshold: 0.5,
  persistentFraction: 0.8,
  sustainedMinUv: 10,
  maxPeerShift: 0.25,
  musclePairR,
  spatialR: 0.65,
  referenceVeto: 0.25,
  referenceDuplicateR: 0.99999,
  taperMs: 50,
  maxChangeDb: 3,
  localBands: { Alpha: [8, 13], Sigma: [11, 16], Beta: [13, 30], lowGamma: [30, 45] },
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

// Fit only the bounded low-frequency EOG excursion, relative to the line
// between its endpoints. These copies are for scoring only, never for output.
function excursion(x, a, b) {
  const slope = (x[b-1]-x[a])/(b-a-1);
  return Float64Array.from(x.subarray(a,b), (v,i) => v-x[a]-i*slope);
}

function ocularAxis(e, channels, fs) {
  if (!e.eyeEvent || !e.reference || e.reference.index !== e.eyeEvent.source ||
      !(Math.abs(e.reference.r) >= policy.spatialR) ||
      Math.abs(e.reference.r) >= policy.referenceDuplicateR) return;
  const first = Math.round(e.start*fs), end = Math.round(e.end*fs);
  const left = Math.max(0,first-Math.round(.25*fs));
  const low = trace(channels[e.reference.index].subarray(left,end+Math.round(.25*fs)),fs,"blink");
  const axis = excursion(low,first-left,end-left);
  const energy = axis.reduce((s,v) => s+v*v,0);
  if (energy > 1e-10) return {first,end,axis,energy};
}

function background(x, base, axes) {
  const y = Float64Array.from(x);
  for (const {first,end,axis,energy} of axes) {
    const a = first-base;
    const local = excursion(x,a,end-base);
    const gain = local.reduce((s,v,i) => s+v*axis[i],0)/energy;
    for (let i=0; i<axis.length; i++) y[a+i] -= gain*axis[i];
  }
  return y;
}

export function riskCheck(before, after, backgroundDeltaDb, profile) {
  const p = spectrum(before), q = spectrum(after);
  const input = bandPowers(p), candidate = bandPowers(q);
  const db = {};
  for (const k of Object.keys(input))
    db[k] = 10 * Math.log10((candidate[k] + 1e-10) / (input[k] + 1e-10));
  const peakRatio = peak(after) / Math.max(peak(before), 1e-9);
  const failed = Object.keys(db).filter(k => {
    if (!Number.isFinite(db[k]) || db[k] > policy.maxChangeDb) return true;
    // Only an EOG-supported decrease is confounded. Still veto gains and
    // check both signs of the EOG-adjusted change at the original limit.
    if (k === "Delta" && backgroundDeltaDb != null)
      return !(Math.abs(backgroundDeltaDb) <= policy.maxChangeDb);
    return db[k] < -policy.maxChangeDb;
  });
  if (!(peakRatio <= policy.maxPeakRatio)) failed.push("peak");
  const newPeaks = [];
  for (let k = 4; k < 120; k++) {
    if (q[k] < 1e-9 || q[k] < p[k] * 10 ** (policy.newPeakGainDb / 10))
      continue;
    const found = bandPeak(q, [k / 4, (k + 1) / 4]);
    if (found && !bandPeak(p, [Math.max(1, k - 1) / 4, (k + 2) / 4]))
      newPeaks.push(k / 4);
  }
  if (newPeaks.length) failed.push("newPeak");
  const guard={ input, candidate, db, backgroundDeltaDb, peakRatio, newPeaks, failed };
  if (profile && (profile.study!=="erp" || profile.target!=="erp")) {
    guard.profileBand=profileGuard(profile,p,q);
    if (guard.profileBand.fail) failed.push("profileBand");
  }
  return guard;
}

const overlap = (a, b) => a.start < b.end && b.start < a.end;
// Only the model copy loses its mean. Apply the residual on the native grid.
function centered(x) {
  const mean = x.reduce((s, v) => s + v, 0) / x.length;
  return Float64Array.from(x, v => v - mean);
}

function nsr(x, fs, pos) {
  const segment = x.subarray(pos, pos + Math.round(2 * fs));
  return noiseEstimate(resample(centered(segment), fs, 250, 125));
}

// These measurements do not use either network's output scores.
function effect(raw, trial, fs, a, b, e, channels, base, axis) {
  const x = trace(raw, fs, e.type),
    y = trace(trial, fs, e.type);
  const left = Math.max(0, a - Math.round(0.25 * fs));
  const right = Math.min(raw.length, b + Math.round(0.25 * fs));
  const level = (z) => {
    const v = z.subarray(a, b);
    const center =
      e.type === "blink" ? v.reduce((s, t) => s + t, 0) / v.length : 0;
    return Math.sqrt(v.reduce((s, t) => s + (t - center) ** 2, 0) / v.length);
  };
  const before = level(x),
    after = level(y);
  const reduction = before > 1e-9 ? 1 - after / before : null;
  const failed = [];
  if (!(reduction >= policy.minReduction[e.type])) failed.push("residual");
  const peer = (i) => channels[i].subarray(base, base + raw.length);
  let reference = null;
  if (e.reference) {
    const ref = trace(peer(e.reference.index), fs, e.type);
    reference = [
      correlation(x, ref, left, right),
      correlation(y, ref, left, right),
    ];
    const [r, s] = reference;
    if ((e.emgFit && !(r >= policy.spatialR)) || (
      Math.abs(r) >= policy.spatialR &&
      (!Number.isFinite(s) || Math.abs(s) >= Math.abs(r))
    ))
      failed.push("reference");
  }
  let projection;
  if (e.eyeEvent) {
    const source = trace(peer(e.eyeEvent.source), fs, "blink");
    const r = correlation(x, source, a, b);
    const s = correlation(y, source, a, b);
    if (r != null && s != null) projection = [Math.abs(r)*before, Math.abs(s)*after];
    if (!projection || Math.abs(r) < policy.spatialR || projection[1] >= projection[0])
      failed.push("projection");
  }
  // Residual and reference failures concern efficacy, not signal preservation.
  const efficacyFailures = failed.length;
  const adjust = z => axis ? background(z,base,[axis]) : z;
  const peerInput = adjust(raw), peerOutput = adjust(trial);
  let maxPeerShift = 0, rawPeerShift = 0;
  for (const p of e.others) {
    const ref = peer(p.index);
    const other = adjust(ref);
    const r = correlation(peerInput, other, left, right), s = correlation(peerOutput, other, left, right);
    const r0 = axis ? correlation(raw, ref, left, right) : r;
    const s0 = axis ? correlation(trial, ref, left, right) : s;
    if (r0 != null && s0 != null) rawPeerShift = Math.max(rawPeerShift,Math.abs(s0-r0));
    if (axis && r0 != null && r == null) failed.push("spatial");
    if (r != null && s == null) failed.push("spatial");
    if (r != null && s != null)
      maxPeerShift = Math.max(maxPeerShift, Math.abs(s - r));
  }
  if (maxPeerShift > policy.maxPeerShift) failed.push("spatial");
  let slope = 0,
    original = 0;
  for (let i = Math.max(1, a); i < Math.min(raw.length, b + 1); i++) {
    slope = Math.max(slope, Math.abs(trial[i] - trial[i - 1]));
    original = Math.max(original, Math.abs(raw[i] - raw[i - 1]));
  }
  if (slope > policy.maxSlopeRatio * original) failed.push("boundary");
  let highChange;
  if (e.highOverlap) {
    const u = trace(raw, fs, "muscle"), v = trace(trial, fs, "muscle");
    let energy = 0, delta = 0;
    for (let i = a; i < b; i++) {
      energy += u[i] ** 2;
      delta += (u[i] - v[i]) ** 2;
    }
    highChange = Math.sqrt(delta / Math.max(1e-12, energy));
    if (!(highChange <= policy.maxHighChange)) failed.push("highChange");
  }
  return { before, after, reduction, reference, projection, maxPeerShift, rawPeerShift, eogAdjusted: !!axis, highChange, failed,
    fidelityRisk: failed.length > efficacyFailures };
}

// Check the worst one-second change instead of averaging away a short loss.
// Low gamma attenuation is reported separately because it can include EMG.
export function localChanges(before, after) {
  const changes = {};
  for (const [band, [lo, hi]] of Object.entries(policy.localBands)) {
    const power = p => p.slice(lo-1, hi-1).reduce((a,b) => a+b, 0);
    let min = 0, max = 0;
    for (let i=0; i<before.length; i++) {
      const db = 10 * Math.log10((power(after[i])+1e-10)/(power(before[i])+1e-10));
      min = Math.min(min, db);
      max = Math.max(max, db);
    }
    changes[band] = {min, max};
  }
  return changes;
}

function contextCheck(x, y, originalRhythms, frames, backgroundDeltaDb, profile) {
  const guard = riskCheck(x, y, backgroundDeltaDb, profile);
  guard.rhythms = { checked: originalRhythms.length, retained: 0 };
  const next = stft(y);
  guard.local = localChanges(frames, next);
  for (const [band, {min, max}] of Object.entries(guard.local))
    if (max > policy.maxChangeDb || (band !== "lowGamma" && min < -policy.maxChangeDb))
      guard.failed.push("local" + band);
  const candidates = rhythms(y, next);
  for (const r of originalRhythms) {
    const match = candidates.find(t => t.type === r.type && t.a < r.b && t.b > r.a);
    const shape = correlation(x, y, r.a, r.b);
    if (
      !match ||
      !(shape >= policy.minShapeR) ||
      Math.abs((match.b - match.a) / (r.b - r.a) - 1) > policy.durationTolerance
    ) {
      if (!guard.failed.includes("morphology")) guard.failed.push("morphology");
    } else guard.rhythms.retained++;
  }
  return guard;
}

// Fit the synchronous high-frequency waveform, never the rectified envelope.
// The envelope supports detection but does not determine polarity or gain.
function fitMuscle(raw, ref, fs, a, b) {
  const x = zeroPhase(raw, fs, 25, false, true);
  const y = zeroPhase(ref, fs, 25, false, true);
  const r = correlation(x, y, a, b);
  if (!(Math.abs(r) >= policy.spatialR && Math.abs(r) < policy.referenceDuplicateR)) return;
  let xy = 0, yy = 0;
  for (let i = a; i < b; i++) {
    xy += x[i] * y[i];
    yy += y[i] ** 2;
  }
  const gain = xy / yy;
  return { r, gain, residual: y.map(v => -gain * v) };
}

function assess(record, ch, byLead, from, to, log, out, recent, weights, profile) {
  const mixMode = weights === mix;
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
    .filter(e => !log.policy.emgOnly || e.type === "muscle")
    .filter((e) => e.eyeEvent ? e.start >= from && e.start < to : overlap(e, { start: from, end: to }))
    .map((e) => e.eyeEvent ? e : ({
      ...e,
      start: Math.max(from, e.start),
      end: Math.min(to, e.end),
    }));
  if (!rows.length) return;
  const group = { ch, start: base / fs, rows, windows: [] };
  log.groups.push(group);
  for (const e of rows) {
    const block=profileBlock(e,profile);
    if (block) { e.reason=block; continue; }
    const { localRisk: level, strongEye } = e;
    if (level) e.quality = qcLabels[level];
    if (level > 1 || (level === 1 && !strongEye && !e.pairedMuscle)) e.reason = "localQC";
    else if (e.emg?.lane === "protect") e.reason = "protectedPeak";
    else if (e.emg?.lane === "high") e.reason = "unresolvedHigh";
    else if (mixMode && e.type === "muscle" && !log.policy.emgRegression) e.reason = "mixEyeOnly";
    else if (mixMode && e.type === "muscle" && (
      !e.emg?.burst || !e.emg.broad || e.emg.lane !== "muscle" || e.persistent ||
      !(e.reference?.r >= policy.spatialR && e.reference.r < policy.referenceDuplicateR) ||
      e.reference.index !== e.emg.refIndex || qualityAt(record.qc[e.reference.index], e.start, e.end)
    )) e.reason = "emgReference";
    else if (e.needsReference) e.reason = "persistent";
    else if (!e.supported) e.reason = "unsupported";
    else if (mixMode && e.type === "blink" && !(e.ocular?.supported && (
      Math.abs(e.reference?.r) >= policy.spatialR ||
      (e.ocular.paired && e.ocular.regional && e.ocular.fdi > 0)
    ))) e.reason = "mixEvidence";
    else if (mixMode && e.type === "blink" && (!e.eyeEvent || e.eyeEvent.ambiguous)) e.reason = "mixBoundary";
    else {
      // Recovered blinks may extend past the current four-second core.
      const cross = (mixMode ? byLead[ch] : rows).filter(b => b.type !== e.type && overlap(b, e));
      if (cross.length) {
        // Only a time-aligned EOG can resolve an uncertain high-frequency alert.
        // The high-band envelope and rhythm checks remain mandatory.
        const supportedEye = mixMode
          ? e.type === "blink" && e.eyeEvent.source === e.reference?.index && Math.abs(e.reference.r) >= policy.spatialR
          : strongEye;
        if (supportedEye && cross.every(b => b.emg?.lane === "high")) e.highOverlap = true;
        else e.reason = "mixed";
      }
    }
  }

  const analysis = centered(slice);
  const input = resample(analysis, fs);
  const framesBefore = rows.every(e => e.reason) ? [] : stft(input);
  const candidates = framesBefore.length ? rhythms(input, framesBefore) : [];
  // Use the nearest 2 s window for each local mark, never the whole bin as a mask.
  const split = [];
  for (const e of rows) {
    if (e.reason) {
      split.push(e);
      continue;
    }
    // Keep a recovered blink intact even across a second boundary.
    for (let start = e.start; start < e.end;) {
      const end = mixMode ? e.end : Math.min(Math.floor(start)+1, e.end);
      const part = { ...e, start, end };
      start = end;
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
      const risk = qualityAt(record.qc[ch], frame.sample / fs, (frame.sample + Math.round(2 * fs)) / fs);
      if (risk > 1) {
        part.reason = "localQC";
        part.quality = "TCN 窗含" + qcLabels[risk];
        continue;
      }
      if (!("nsr" in frame)) {
        frame.nsr = nsr(raw, fs, frame.sample);
        if (frame.nsr && Math.max(frame.nsr.eog, frame.nsr.emg) >= policy.nsrDb)
          frame.alarm = "window-only";
      }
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
      else frame.alarm = "corroborated";
    }
  }
  for (const e of split)
    e.evidence = !e.reason
      ? "supported"
      : e.reason === "unsupported" &&
          !(e.reference && Number.isFinite(e.reference.r)) &&
          !e.others.length
        ? "uncertain"
        : "conflict";
  group.rows = split;
  const active = split.filter((e) => !e.reason);
  if (!active.length) return;
  const candidate = active.some(e => !mixMode || e.type === "blink")
    ? deepDenoise(analysis, fs, { mode: "F", strength: 100 }, weights.models) : null;
  const fade = Math.max(1, Math.round((fs * policy.taperMs) / 1000));
  const view = out.subarray(base, base + n);
  const context = { base, input, candidates, framesBefore, view, group, accepted: [], axes: [] };
  // Keep only contexts that a later write can still affect.
  while (recent.length && recent[0].base + n <= Math.round(from * fs))
    recent.shift();
  recent.push(context);
  for (const e of active) {
    const a = Math.round(e.start * fs) - base,
      b = Math.round(e.end * fs) - base;
    const head = e.type === "blink" ? "eog" : "emg";
    const w = group.windows.find((w) => w.start === e.window);
    let fit;
    if (mixMode && e.type === "muscle") {
      const ref = channels[e.reference.index].subarray(base, base + slice.length);
      fit = fitMuscle(slice, ref, fs, a, b);
      if (!fit) {
        e.reason = "emgReference";
        e.evidence = "conflict";
        continue;
      }
      e.emgFit = { r: fit.r, gain: fit.gain };
    }
    const initial = nsr(view, fs, w.pos)?.[head];
    e.attempts = [];
    e.reason = "rollback";
    const axis = mixMode && ocularAxis(e,channels,fs);
    let best;
    for (const strength of policy.strengths) {
      // Only the new interval is speculative. Previous edits remain in view.
      for (let t = a; t < b; t++) {
        const m =
          (1 -
            Math.cos(
              Math.PI * Math.min(1, (t - a) / fade, (b - 1 - t) / fade),
            )) /
          2;
        view[t] = slice[t] + (strength / 100) * m * (fit ? fit.residual[t] : candidate[t] - analysis[t]);
      }
      const check = effect(slice, view, fs, a, b, e, channels, base, axis);
      const attempt = { strength, ...check };
      e.attempts.push(attempt);
      if (!attempt.failed.length) {
        attempt.nsrAfter = nsr(view, fs, w.pos)?.[head];
        if (!(
          Number.isFinite(initial) &&
          Number.isFinite(attempt.nsrAfter) &&
          attempt.nsrAfter < Math.min(initial, w.before[head])
        ))
          attempt.failed.push(head);
      }
      const updates = [];
      if (!attempt.failed.length) {
        for (const c of recent) {
          if (c.base + n <= base + a || (c !== context && !c.accepted.length))
            continue;
          // Recheck every overlapping context with all its accepted edits.
          // A clipped event cannot supply a complete EOG axis: stay conservative.
          const axes = axis ? [...recent.flatMap(ctx => ctx.axes), axis] : [];
          const inside = axes.filter(t => t.first < c.base+n && t.end > c.base);
          let backgroundDeltaDb;
          if (inside.length && inside.every(t => t.first >= c.base && t.end <= c.base+n)) {
            const delta = z => powers(resample(centered(background(z,c.base,inside)),fs)).Delta;
            const before = delta(raw.subarray(c.base,c.base+n)), after = delta(c.view);
            backgroundDeltaDb = 10*Math.log10((after+1e-10)/(before+1e-10));
          }
          const guard = contextCheck(
            c.input,
            resample(centered(c.view), fs),
            c.candidates, c.framesBefore, backgroundDeltaDb, profile,
          );
          if ((fit || c.accepted.some(row => row.emgFit)) && guard.local.lowGamma.min < -policy.maxChangeDb)
            guard.failed.push("locallowGamma");
          if (guard.failed.length) attempt.fidelityRisk = true;
          if (c === context) {
            if (guard.profileBand) attempt.profileBand=guard.profileBand;
            attempt.db = guard.db;
            attempt.backgroundDeltaDb = guard.backgroundDeltaDb;
            attempt.rhythms = guard.rhythms;
            attempt.local = guard.local;
            attempt.newPeaks = guard.newPeaks;
            attempt.failed.push(...guard.failed);
          } else if (guard.failed.length) attempt.failed.push("neighbor");
          updates.push([c, guard]);
          // Recheck earlier accepted events whose local evidence or TCN window overlaps.
          for (const prior of c.accepted) {
            if (Math.max(prior.end + 0.25, prior.window + 2) <= e.start)
              continue;
            const i = Math.round(prior.start * fs) - c.base;
            const j = Math.round(prior.end * fs) - c.base;
            const old = effect(
              raw.subarray(c.base, c.base + n),
              c.view,
              fs,
              i,
              j,
              prior,
              channels,
              c.base,
              ocularAxis(prior,channels,fs),
            );
            if (old.fidelityRisk) attempt.fidelityRisk = true;
            const frame = c.group.windows.find((w) => w.start === prior.window);
            const k = prior.type === "blink" ? "eog" : "emg";
            const residual = nsr(c.view, fs, frame.pos)?.[k];
            if (
              old.failed.length ||
              !Number.isFinite(residual) ||
              residual >= frame.before[k]
            )
              attempt.failed.push("neighbor");
          }
        }
      }
      const score = fit ? attempt.after * Math.abs(attempt.reference[1]) : attempt.projection?.[1];
      if (!attempt.failed.length && (!best || score < best.score)) {
        best = { strength, score, samples: view.slice(a,b), updates };
        if (!mixMode) break;
      }
    }
    view.set(best ? best.samples : slice.subarray(a,b), a);
    if (best) {
      e.strength = best.strength;
      e.reason = "apply";
      context.accepted.push(e);
      if (axis) context.axes.push(axis);
      for (const [c, guard] of best.updates) c.group.guard = guard;
    }
  }
}

// Only evaluate final output. Neither the clean target nor held-out sensors
// may influence the choice of interval, strength or rollback.
function referenceCheck(record, clean, ch, e, used) {
  const { fs, channels } = record;
  const a = Math.round(e.start * fs), b = Math.round(e.end * fs);
  const target = record.reference?.[ch];
  if (target) {
    const rmse = x => {
      let sum = 0;
      for (let i = a; i < b; i++) sum += (x[i] - target[i]) ** 2;
      return Math.sqrt(sum / (b - a));
    };
    const before = rmse(channels[ch]), after = rmse(clean[ch]);
    return { metric: "rmseUv", before, after, improved: after < before };
  }

  const kind = e.type === "blink" ? "EOG" : "EMG";
  const pad = Math.round(.25 * fs);
  const left = Math.max(0, a - pad), right = Math.min(channels[ch].length, b + pad);
  const index = referenceLead(record, kind, left / fs, right / fs, used);
  if (index < 0) return null;
  const filtered = x => trace(x.subarray(left, right), fs, e.type);
  const ref = filtered(channels[index]);
  const r = x => correlation(filtered(x), ref, 0, ref.length);
  // A duplicate of a screening channel is not a separate measurement.
  for (const i of used)
    if (record.types[i] === kind && Math.abs(r(channels[i])) >= policy.referenceDuplicateR) return null;
  const before = r(channels[ch]), after = r(clean[ch]);
  if (!Number.isFinite(before) || !Number.isFinite(after) || Math.abs(before) >= policy.referenceDuplicateR) return null;
  const support = kind === "EOG" ? Math.abs(before) : before;
  return { metric: "correlation", index, name: record.names[index], first: left, end: right, before, after,
    improved: support >= policy.spatialR && Math.abs(after) < Math.abs(before) };
}

export async function autoClean(record, scan, progress, yieldPage, branch = policy.id, profile, emgRegression = false, emgOnly = false) {
  if (branch !== policy.id && branch !== "NC-auto-2.4") throw Error("未知的智能清洗分支。");
  const weights = branch === "NC-auto-Mix" ? mix : real;
  const started = performance.now();
  const { fs, channels, types, qc } = record;
  const seconds = channels[0].length / fs;
  const clean = channels.map((x) => x.slice());
  const log = {
    policy: { ...policy, id: branch, denoiser: weights.version + " CNN-F", epoch: weights.models.F.epoch },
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
    outsideMaskChanged: 0,
  };
  const byLead = scan.byLead.map((list, ch) => {
    if (types[ch] !== "EEG") return [];
    const flags = [];
    if (!qc[ch].localQC && qc[ch].flags.some(f => /平直|削顶|量程|振幅偏大/.test(f)))
      flags.push("旧记录缺少分段质检，请重新导入");
    const blocked = qc[ch].localQC?.filter(q => q.level > 1) ?? [];
    if (blocked.reduce((s, q) => s + q.end - q.start, 0) >= seconds - 1e-8)
      flags.push("全程局部质检未通过 · " + [...new Set(blocked.map(q => q.reason))].join("、"));
    if (fs < 125 || seconds < 8) flags.push("需至少 125 Hz、8 秒");
    const persistent = scan.warnings.some(w => w.channel === ch);
    if (!flags.length) return list.map(e => ({...e, persistent}));
    log.skipped.push({ ch, flags });
    return [];
  });
  reviewSpatial(record,byLead,[]);
  if (weights === mix) {
    if (emgRegression && !profile)
      log.policy.emgRegression = { method:"EMG-HP25-1", highpassHz:25, selection:"minimum-envelope-projection" };
    if (emgOnly) {
      log.policy.emgOnly=true;
      log.policy.id=log.policy.denoiser="EMG-HP25-1";
      log.policy.epoch=null;
      log.policy.selection="minimum-envelope-projection";
      log.policy.fidelity="EMG-HP25-1";
    } else {
      log.policy.fidelity = "EOG-adjusted-1";
      log.policy.selection = "minimum-ocular-projection";
    }
    for (const [ch,list] of byLead.entries()) byLead[ch] = blinkEvents(record,list,ch);
  }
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
      frames.push({ sample });
      if (sample === final) break;
    }
    const recent = [];
    const cores = new Set();
    for (const e of list)
      for (let t = Math.floor(e.start / 4) * 4; t < e.end; t += 4) cores.add(t);
    const firstGroup = log.groups.length;
    for (const t of [...cores].sort((a, b) => a - b)) {
      if (performance.now() - last > 90) {
        progress((i + t / seconds) / eligible.length);
        if (yieldPage) await yieldPage();
        last = performance.now();
      }
      assess(
        record,
        ch,
        byLead,
        t,
        Math.min(t + 4, seconds),
        log,
        clean[ch],
        recent,
        weights, profile,
      );
    }
    const accepted = log.groups
      .slice(firstGroup)
      .flatMap((g) => g.rows.filter((e) => e.reason === "apply"));
    let cursor = 0;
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
      while (
        cursor < accepted.length &&
        Math.round(accepted[cursor].end * fs) <= first
      )
        cursor++;
      const event = accepted[cursor];
      if (
        !event ||
        first < Math.round(event.start * fs) ||
        t > Math.round(event.end * fs)
      )
        throw Error("清洗修改超出授权分段，已中止输出。");
      event.changed = true;
    }
    log.changed += changed;
    if (changed) log.affected++;
    // Final output can include accepted edits from adjacent groups.
    for (const g of log.groups.slice(firstGroup)) {
      if (!g.guard || g.guard.failed.length) continue;
      const p = Math.round(g.start * fs);
      g.outputPower = powers(
        resample(centered(clean[ch].subarray(p, p + Math.round(8 * fs))), fs),
      );
    }
  }
  const rows = log.groups.flatMap(g => g.rows);
  const used = new Set();
  for (const e of rows) {
    const index = e.type === "blink" ? e.ocular?.refIndex : e.emg?.refIndex;
    if (index >= 0) used.add(index);
    if (e.reference) used.add(e.reference.index);
  }
  const outcomes = { unchanged: 0, modifiedUncertain: 0, referenceImproved: 0, riskRollback: 0 };
  for (const { ch, rows } of log.groups) {
    for (const e of rows) {
      if (e.changed) {
        // Measure the final native-grid delta, including both tapered edges.
        const a = Math.round(e.start * fs), b = Math.round(e.end * fs);
        let samples = 0, sum = 0, peakUv = 0;
        for (let i = a; i < b; i++) {
          const delta = clean[ch][i] - channels[ch][i];
          if (delta !== 0) samples++;
          sum += delta * delta;
          peakUv = Math.max(peakUv, Math.abs(delta));
        }
        const method = e.emgFit ? { method:log.policy.emgRegression.method }
          : { weights:log.policy.denoiser, epoch:log.policy.epoch };
        e.modification = { ...method, samples, rmsUv: Math.sqrt(sum / (b - a)), peakUv };
        e.referenceCheck = referenceCheck(record, clean, ch, e, used);
        e.outcome = e.referenceCheck?.improved ? "referenceImproved" : "modifiedUncertain";
      } else if (e.reason === "rollback" && e.attempts.some(a => a.fidelityRisk)) {
        e.outcome = "riskRollback";
      } else e.outcome = "unchanged";
      outcomes[e.outcome]++;
    }
  }
  const tally = keys => {
    const result = {};
    for (const k of keys) result[k] = (result[k] || 0) + 1;
    return result;
  };
  log.funnel = {
    outcomes,
    eeg: types.filter(t => t === "EEG").length,
    skipped: log.skipped.length,
    noMarks: eligible.filter(ch => !byLead[ch].length).length,
    decisions: tally(rows.map(e => e.reason)),
    trials: rows.filter(e => e.attempts).length,
    failedChecks: tally(rows.filter(e => e.reason === "rollback").flatMap(e =>
      [...new Set(e.attempts.flatMap(a => a.failed))])),
    changedFraction: log.changed / (channels[0].length * types.filter(t => t === "EEG").length),
  };
  progress(1);
  const metrics = calculateMetrics(record, clean);
  metrics.seconds = (performance.now() - started) / 1000;
  return { clean, metrics, log };
}

// Read-only scoring primitives shared with the offline research policy.
export { centered, nsr, effect, contextCheck, ocularAxis, background };
