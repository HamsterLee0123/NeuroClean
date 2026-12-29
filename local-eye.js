import { eye } from "./model/eye.js";
import { predict, resample } from "./preservation.js";
import { stft } from "./rhythm.js";
import { localChanges } from "./auto-clean.js";
import { qualityAt } from "./quality.js";
import { correlation, referenceLead, trace } from "./joint.js";
import { electrodeLayout } from "./detector.js";

export const localPolicy = {
  version: eye.version,
  binSeconds: 0.25,
  thresholds: eye.detector.thresholds,
  minR: 0.65,
  maxDb: 3,
  taperSeconds: 0.05,
};

const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const sd = (a) => {
  const m = mean(a);
  return Math.sqrt(mean(a.map((v) => (v - m) ** 2)));
};
const diff = (a) => a.slice(1).map((v, i) => v - a[i]);
function stats(x) {
  const d = diff(x);
  return [
    sd(x),
    Math.max(...x.map(Math.abs)),
    sd(d),
    sd(diff(d)),
    Math.max(...x) - Math.min(...x),
  ];
}

// Training order must match train_local.features. One score pair per 250 ms.
export function detectLocal(x) {
  const scale = sd(x),
    m = mean(x),
    net = eye.detector;
  const z = Float64Array.from(x, (v) => (v - m) / Math.max(scale, 1e-8));
  const global = stats(z);
  return Array.from({ length: 8 }, (_, i) => {
    const b = z.subarray(i * 25, i * 25 + 25);
    let a = [
      ...stats(b),
      Math.abs(mean(b)),
      Math.abs(b.at(-1) - b[0]),
      ...global,
    ].map((v, j) => (Math.log1p(v) - net.mean[j]) / net.sd[j]);
    for (const [k, { w, b }] of net.layers.entries()) {
      a = b.map((v, j) => a.reduce((s, t, h) => s + t * w[h][j], v));
      if (k === 0) a = a.map((v) => Math.max(v, 0));
    }
    const max = Math.max(...a),
      p = a.map((v) => Math.exp(v - max)),
      sum = p[0] + p[1] + p[2];
    return { eog: p[1] / sum, emg: p[2] / sum };
  });
}

const front = (id) => /^(FP|AF)[Z0-9]/.test(id);
const temple = (id) => /^(F|FT|T)[78]$/.test(id);
function evidence(r, ch, at, until, x) {
  const ids = electrodeLayout(r).map((p) => p?.id),
    id = ids[ch];
  const ok = (i) => qualityAt(r.qc?.[i], at, until) < 2;
  function source(i, type, ref) {
    const a = r.channels[i].subarray(
      Math.round(at * r.fs),
      Math.round(until * r.fs),
    );
    return { i, ref, signal: trace(resample(a, r.fs, 200), 100, type) };
  }
  return ["EOG", "EMG"].map((kind, k) => {
    const type = k ? "muscle" : "blink",
      signal = trace(x, 100, type);
    const ref = referenceLead(r, kind, at, until);
    const peers = ids.flatMap((s, i) => {
      if (ch === i || !ok(i)) return [];
      const near = k
        ? temple(id) && temple(s) && id.at(-1) === s.at(-1)
        : front(id) && front(s);
      return near ? [source(i, type, false)] : [];
    });
    if (ref >= 0) peers.unshift(source(ref, type, true));
    return Array.from({ length: 8 }, (_, j) => {
      for (const peer of peers) {
        const v = correlation(signal, peer.signal, j * 25, j * 25 + 25);
        if (v !== null && (peer.ref ? Math.abs(v) : v) >= localPolicy.minR)
          return { lead: r.names[peer.i], r: v, reference: peer.ref };
      }
      return null;
    });
  });
}

// Map only the estimated residual to native samples; never interpolate the mask.
function apply(raw, noise, bins) {
  const y = raw.slice(),
    n = y.length;
  for (let j = 0; j < 8;) {
    if (!bins[j]) {
      j++;
      continue;
    }
    const a = Math.round((j * n) / 8);
    while (j < 8 && bins[j]) j++;
    const b = Math.round((j * n) / 8);
    for (let i = a; i < b; i++) {
      const phase = Math.min(
        1,
        Math.min(i - a, b - 1 - i) / ((n * localPolicy.taperSeconds) / 2),
      );
      const u = Math.min(199, (i * 200) / n),
        p = Math.floor(u);
      y[i] -=
        ((1 - Math.cos(Math.PI * phase)) / 2) *
        (noise[p] + (u - p) * (noise[Math.ceil(u)] - noise[p]));
    }
  }
  return y;
}

// A single model call supplies every arm. The guard can only reject that candidate.
export function eyeBlock(raw, fs, { record, ch, start = 0, oracle } = {}) {
  const x = resample(raw, fs, 200);
  const scores = detectLocal(x),
    [te, tm] = localPolicy.thresholds;
  const [eyes, muscles] = record
    ? evidence(record, ch, start, start + 2, x)
    : [[], []];
  const bad = record && qualityAt(record.qc?.[ch], start, start + 2) >= 2;
  const bins = scores.map(({ eog, emg }, j) => {
    const eyeRef = eyes[j],
      muscleRef = muscles[j];
    const reason = bad
      ? "quality"
      : eog < te
        ? "below"
        : emg >= tm || muscleRef
          ? "conflict"
          : record && !eyeRef
            ? "unsupported"
            : "try";
    return { start: start + j / 4, eog, emg, eyeRef, muscleRef, reason };
  });
  const noise = predict(x, "F", [], eye.models).map((v, i) => x[i] - v);
  const full = apply(
    raw,
    noise,
    bins.map(() => true),
  );
  const predicted = apply(
    raw,
    noise,
    bins.map((b) => b.reason === "try"),
  );
  const changes = bins.some((b) => b.reason === "try")
    ? localChanges(stft(x), stft(resample(predicted, fs, 200)))
    : {};
  const failed = Object.keys(changes).filter(
    (k) => Math.max(-changes[k].min, changes[k].max) > localPolicy.maxDb,
  );
  return {
    full,
    oracle: oracle && apply(raw, noise, oracle),
    predicted,
    guarded: failed.length ? raw : predicted,
    log: { bins, changes, failed },
  };
}
