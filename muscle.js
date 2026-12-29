// Exploratory review of logistic-regression hits. No change to trained weights.
const median = (values) => {
  values.sort((a, b) => a - b);
  const m = values.length >> 1;
  return values.length % 2 ? values[m] : (values[m - 1] + values[m]) / 2;
};

// Goertzel powers on a 2 Hz grid, with a Hann taper. Exclude mains neighbourhoods.
function shape(x, fs) {
  const mean = x.reduce((a, b) => a + b, 0) / x.length;
  const y = x.map(
    (v, i) => (v - mean) * (1 - Math.cos((2 * Math.PI * i) / x.length)),
  );
  let sum = 0,
    max = 0,
    peak = 0,
    low = 0,
    high = 0;
  for (let f = 14; f <= Math.min(76, 0.45 * fs); f += 2) {
    if (Math.abs(f - 50) <= 2 || Math.abs(f - 60) <= 2) continue;
    const c = 2 * Math.cos((2 * Math.PI * f) / fs);
    let a = 0,
      b = 0;
    for (const v of y) {
      const z = v + c * a - b;
      b = a;
      a = z;
    }
    const p = a * a + b * b - c * a * b;
    sum += p;
    if (p > max) {
      peak = f;
      max = p;
    }
    if (f >= 24 && f < 32) low += p;
    if (f >= 32) high += p;
  }
  return {
    peak: max > 0.35 * sum ? peak : 0,
    broad: max < 0.3 * sum && low > 0.1 * sum && high > 0.15 * sum,
  };
}

// Reuse the detector's mains-corrected log(1 + high-band RMS) on its exact grid.
export function muscleBackground(windows, seconds) {
  const energy = windows.map((w) => Math.expm1(w.features[4]));
  const base = median([...energy]),
    mad = median(energy.map((v) => Math.abs(v - base)));
  const threshold =
    seconds >= 8 ? Math.max(1.5 * base, base + 3 * 1.4826 * mad) : null;
  return { energy, base, threshold };
}

export function measureMuscle(raw, fs, { energy, base, threshold }, hits) {
  const step = Math.round(fs / 8),
    n = Math.round(fs / 2);
  for (const e of hits) {
    const a = Math.round(e.start * fs),
      b = Math.round(e.end * fs);
    const level = median(
      energy.slice(Math.round(a / step), Math.ceil(b / step)),
    );
    const burst =
      threshold != null && level > threshold && e.end - e.start <= 2;
    const mid = Math.round((a + b) / 2);
    let sustained = false, peak = 0,
      broad = false;
    if (raw.length >= 2 * n) {
      const at = (j) => shape(raw.subarray(j, j + n), fs);
      const start = Math.max(0, Math.min(raw.length - 2 * n, mid - n));
      const left = at(start),
        right = at(start + n);
      sustained = level >= 10 && b - a >= 0.95 * fs && left.broad && right.broad;
      if (left.peak && right.peak && Math.abs(left.peak - right.peak) <= 2)
        peak = (left.peak + right.peak) / 2;
      broad = at(Math.max(0, Math.min(raw.length - n, mid - (n >> 1)))).broad;
    }
    e.emg = { base, level, threshold, burst, sustained, broad, peak };
  }
}

export function muscleLane({ peak, burst, sustained, broad, edge, r }) {
  if (peak) return "protect";
  const supported = r >= 0.65 || (edge && (r == null || r >= 0.25));
  return (burst || sustained) && broad && supported ? "muscle" : "high";
}
