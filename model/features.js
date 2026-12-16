import { zeroPhase } from "../artifacts.js";

// Project out stationary mains tones before measuring burst energy. This
// avoids classifying a notch filter's start/end transients as muscle events.
function subtractTone(input, fs, hz) {
  const angle = (2 * Math.PI * hz) / fs;
  let cc = 0,
    ss = 0,
    cs = 0,
    xc = 0,
    xs = 0;
  const mean = input.reduce((a, b) => a + b, 0) / input.length;
  for (let i = 0; i < input.length; i++) {
    const c = Math.cos(angle * i),
      s = Math.sin(angle * i);
    cc += c * c;
    ss += s * s;
    cs += c * s;
    xc += (input[i] - mean) * c;
    xs += (input[i] - mean) * s;
  }
  const det = cc * ss - cs * cs;
  if (det < 1e-8 * cc * cc) return input;
  const real = (xc * ss - xs * cs) / det,
    imag = (xs * cc - xc * cs) / det;
  return Float64Array.from(
    input,
    (x, i) => x - real * Math.cos(angle * i) - imag * Math.sin(angle * i),
  );
}

// One decision every 125 ms. The slow-wave features include the surrounding
// half-second so a fixed offset or linear trend does not mimic a blink.
export function extractWindows(raw, fs) {
  let filtered = raw;
  for (const line of [50, 60]) {
    if (fs > 2 * line) filtered = subtractTone(filtered, fs, line);
  }
  const slow = zeroPhase(filtered, fs, 5);
  const low = fs >= 80 ? zeroPhase(filtered, fs, 25) : filtered;
  const windows = [];
  const step = Math.round(fs / 8);
  const highBand = new Float32Array(step);
  const radius = Math.round(0.24 * fs);
  for (let first = 0; first < raw.length; first += step) {
    const end = Math.min(first + step, raw.length);
    const center = Math.floor((first + end) / 2);
    const left = Math.max(0, center - radius);
    const right = Math.min(raw.length - 1, center + radius);
    let total = 0,
      power = 0,
      peak = 0,
      deviation = 0;
    for (let i = first; i < end; i++) {
      const high = Math.abs(filtered[i] - low[i]);
      highBand[i - first] = high;
      total += high;
      power += high * high;
      peak = Math.max(peak, high);
      const bridge =
        slow[left] + ((slow[right] - slow[left]) * (i - left)) / (right - left);
      deviation += Math.abs(slow[i] - bridge);
    }
    const size = end - first;
    const contrast = Math.min(
      Math.abs(slow[left] - slow[center]),
      Math.abs(slow[right] - slow[center]),
    );
    windows.push({
      start: first / fs,
      end: end / fs,
      features: [
        Math.log1p(deviation / size),
        Math.log1p(contrast),
        Math.log1p(Math.abs(slow[right] - slow[left])),
        Math.log1p(total / size),
        Math.log1p(Math.sqrt(power / size)),
        Math.log1p(peak),
        // A few large electrode spikes have less effect on a quantile than RMS.
        Math.log1p(highBand.subarray(0, size).sort()[Math.floor(0.65 * size)]),
      ],
    });
  }
  const background = windows.map((w) => w.features[3]).sort((a, b) => a - b);
  const floor = background[Math.floor(0.3 * background.length)];
  for (const { features } of windows) features.push(features[3] - floor);
  return windows;
}

export function score(features, weights) {
  let logit = weights[0];
  for (let i = 0; i < features.length; i++)
    logit += features[i] * weights[i + 1];
  return 1 / (1 + Math.exp(-logit));
}
