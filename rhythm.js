import { filter, bandPeak, bands, spectrum } from "./preservation.js";
import { blend } from "./selective.js";

// 8 s at 100 Hz. One-sided density in µV²/Hz, periodic Hann, 1 s frames.
const hann = Float64Array.from(
  { length: 100 },
  (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 100),
);
const basis = Array.from({ length: 45 }, (_, k) => {
  const angle = (i) => (2 * Math.PI * (k + 1) * i) / 100;
  return [
    hann.map((w, i) => w * Math.cos(angle(i))),
    hann.map((w, i) => w * Math.sin(angle(i))),
  ];
});
export function stft(x) {
  const frames = [];
  for (let i = 0; i + 100 <= x.length; i += 10) {
    const avg = x.subarray(i, i + 100).reduce((s, v) => s + v, 0) / 100;
    frames.push(
      basis.map(([c, s]) => {
        let re = 0,
          im = 0;
        for (let j = 0; j < 100; j++) {
          const v = x[i + j] - avg;
          re += v * c[j];
          im += v * s[j];
        }
        return (2 * (re * re + im * im)) / (100 * 37.5);
      }),
    );
  }
  return frames;
}

function runs(mask, callback) {
  for (let i = 0; i < mask.length;) {
    if (!mask[i]) {
      i++;
      continue;
    }
    const a = i;
    while (mask[i]) i++;
    callback(a, i);
  }
}

// Exploratory morphology rules. No staging labels or model outputs enter here.
export function rhythms(x, frames = stft(x)) {
  const events = [];
  const peak = bandPeak(spectrum(x), bands.Alpha);
  if (peak) {
    const mask = frames.map((p) => {
      const total = p.slice(3, 30).reduce((a, b) => a + b, 0);
      const power = p.slice(7, 13);
      const hz = 8 + power.indexOf(Math.max(...power));
      return (
        Math.abs(hz - peak.hz) <= 1 &&
        power.reduce((a, b) => a + b, 0) > 0.45 * total
      );
    });
    runs(mask, (a, b) => {
      if (b - a >= 6)
        events.push({
          type: "alpha",
          a: a * 10 + 45,
          b: b * 10 + 45,
          hz: peak.hz,
        });
    });
  }

  // Require a full negative-positive cycle, not just a large deflection.
  const slow = filter(x, 0.3, 2);
  let last;
  for (let i = 1; i < x.length; i++) {
    if (slow[i] >= 0 || slow[i - 1] < 0) continue;
    if (i - last >= 80 && i - last <= 200) {
      const cycle = slow.subarray(last, i);
      const hi = Math.max(...cycle),
        lo = Math.min(...cycle);
      if (hi - lo >= 75 && hi >= 20 && lo <= -20)
        events.push({
          type: "slow",
          a: last,
          b: i,
          hz: 100 / (i - last),
          p2p: hi - lo,
        });
    }
    last = i;
  }

  const sigma = filter(x, 11, 16);
  const env = sigma.map((_, i) => {
    const w = sigma.subarray(Math.max(0, i - 10), i + 10);
    return Math.sqrt(w.reduce((s, v) => s + v * v, 0) / w.length);
  });
  const threshold = Math.max(3, 2 * env.slice().sort()[400]);
  runs(
    env.map((v) => v > threshold),
    (a, b) => {
      if (a === 0 || b === x.length || b - a < 50 || b - a > 200) return;
      const heights = env.subarray(a, b);
      const top = Math.max(...heights);
      const position = heights.indexOf(top) / (b - a);
      if (top < 1.5 * threshold || position < 0.15 || position > 0.85) return;
      const crossings = [];
      for (let j = a + 1; j < b; j++)
        if (sigma[j - 1] <= 0 && sigma[j] > 0) crossings.push(j);
      if (crossings.length < 5) return;
      const hz =
        (100 * (crossings.length - 1)) / (crossings.at(-1) - crossings[0]);
      if (hz >= 11 && hz <= 16)
        events.push({ type: "spindle", a, b, hz, rms: top });
    },
  );
  return events.sort((a, b) => a.a - b.a);
}

// Independent from the baseline gate and paper TCN. A conflict always wins,
// including when both artifact types are active at the same sample.
export function protect(input, full, start, evidence, candidates) {
  const support = new Uint8Array(input.length),
    rhythm = new Uint8Array(input.length);
  for (const { start: from, end: to, supported, emg } of evidence) {
    const a = Math.max(0, Math.round((from - start) * 100)),
      b = Math.round((to - start) * 100);
    if (emg?.lane === "protect") rhythm.fill(1, a, b);
    for (let j = a; j < Math.min(b, input.length); j++)
      support[j] |= supported ? 1 : 2;
  }
  for (const { a, b } of candidates) rhythm.fill(1, a, b);
  const conflict = support.map((v, i) => Number(v > 0 && rhythm[i]));
  const active = support.map((v, i) => Number(v === 1 && !rhythm[i]));
  const review = support.map((v, i) => Number(v > 0 && !active[i]));
  return { ...blend(input, full, active), conflict, review, rhythm };
}
