import { noiseEstimate } from "./noise-tcn.js";
import { resample, spectrum, powers } from "./preservation.js";

// The trained TCN expects 250 samples, while the lab CNNs operate at 100 Hz.
export function estimateWindows(raw, fs, start, common) {
  const signal = resample(raw, fs, 1000, 125);
  return Array.from({ length: 4 }, (_, j) => {
    const from = start + 2 * j,
      to = from + 2;
    const evidence = common.filter((e) => e.start < to && e.end > from);
    return {
      from,
      to,
      nsr: noiseEstimate(signal.subarray(j * 250, j * 250 + 250)),
      regions: evidence.map(({ type, area, start, end }) => ({
        type,
        area,
        start,
        end,
      })),
    };
  });
}

// Original NeuroClean rule. Requiring a matching regional event restricts
// correction to its actual interval, even if only part of a 2 s bin overlaps.
export function gate(input, estimate, windows, threshold, regional) {
  const active = new Uint8Array(input.length);
  for (const [j, { nsr, regions, from }] of windows.entries()) {
    if (!nsr || Math.max(nsr.eog, nsr.emg) < threshold) continue;
    if (!regional) active.fill(1, j * 200, j * 200 + 200);
    else
      for (const e of regions) {
        if ((e.type === "blink" ? nsr.eog : nsr.emg) < threshold) continue;
        const a = Math.max(0, Math.round((e.start - from) * 100));
        const b = Math.min(200, Math.round((e.end - from) * 100));
        active.fill(1, j * 200 + a, j * 200 + b);
      }
  }
  return blend(input, estimate, active);
}

// Use only the original event intervals. Never convert an NSR into a probability.
export function localGate(input, estimate, events, common, start, regional) {
  const active = new Uint8Array(input.length);
  for (const e of events) {
    if (e.end <= start || e.start >= start + input.length / 100) continue;
    for (const region of regional ? common : [e]) {
      if (region.type !== e.type) continue;
      const a = Math.max(start, e.start, region.start);
      const b = Math.min(e.end, region.end);
      if (a < b)
        active.fill(
          1,
          Math.round((a - start) * 100),
          Math.round((b - start) * 100),
        );
    }
  }
  return blend(input, estimate, active);
}

function blend(input, estimate, active) {
  const output = input.slice();
  for (let i = 0; i < active.length;) {
    if (!active[i]) {
      i++;
      continue;
    }
    const first = i;
    while (active[i]) i++;
    for (let k = first; k < i; k++) {
      const phase = Math.min(5, k - first + 1, i - k);
      const mix = (1 - Math.cos((Math.PI * phase) / 5)) / 2;
      output[k] += mix * (estimate[k] - input[k]);
    }
  }
  return { output, active };
}

// Compare a local maximum with the mean power in flanks 1–2 Hz away.
// This is a screening criterion, not a test of the neural origin of a peak.
export function alphaPeak(x) {
  const p = spectrum(x);
  let best = null;
  for (let k = 32; k < 52; k++) {
    if (p[k] <= 1e-12 || p[k] <= p[k - 1] || p[k] < p[k + 1]) continue;
    let side = 0;
    for (let j = 4; j <= 8; j++) side += (p[k - j] + p[k + j]) / 10;
    const db = 10 * Math.log10(p[k] / Math.max(1e-12, side));
    if (db >= 6 && (!best || db > best.db)) best = { hz: k / 4, db };
  }
  return best;
}

export function diagnostics(signal, input, truth) {
  const energy = input.reduce((s, v) => s + v * v, 0);
  const error = signal.reduce((s, v, i) => s + (v - input[i]) ** 2, 0);
  const norm = truth?.reduce((s, v) => s + v * v, 0);
  return {
    change: energy > 0 ? Math.sqrt(error / energy) : null,
    rrmse:
      norm > 0
        ? Math.sqrt(
            signal.reduce((s, v, i) => s + (v - truth[i]) ** 2, 0) / norm,
          )
        : null,
    alpha: powers(signal).Alpha,
    peak: alphaPeak(signal),
  };
}
