import { fft } from "./signal.js";
import { real } from "./model/real.js";
import { detectArtifacts } from "./detector.js";

export const version = real.version;
export const spectralWeight = 0.05;
export const bands = {
  Delta: [1, 4],
  Theta: [4, 8],
  Alpha: [8, 13],
  Sigma: [11, 16],
  Beta: [13, 30],
};
export const methods = ["原始输入", "带通", "CNN-T", "CNN-F"];
const mean = (x) => x.reduce((s, v) => s + v, 0) / x.length;
const norm = (x) => Math.sqrt(x.reduce((s, v) => s + v * v, 0));
const ratio = (a, b) => (b > 1e-10 ? a / b : null);
const diff = (a, b) => a.map((v, i) => v - b[i]);
const hann = (i, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
function reflect(i, n) {
  return i < 0 ? -i : i >= n ? 2 * n - 2 - i : i;
}

// Windowed sinc lowpass with reflected endpoints. CNNs use 100 Hz, TCN uses 125 Hz.
export function resample(x, fs, length = 800, target = 100) {
  if (fs === target) return Float64Array.from(x);
  const radius = Math.ceil(fs * 0.12);
  const out = new Float64Array(length);
  // Reuse filters only for exactly matching offsets. Bound the number of
  // retained kernels even when the recording has a non-integer sample rate.
  const phases = new Map();
  const cutoff = Math.PI * (0.9 * Math.min(target, fs));
  for (let i = 0; i < length; i++) {
    const pos = (i * fs) / target;
    const first = Math.ceil(pos - radius),
      last = Math.floor(pos + radius);
    const phase = pos - Math.floor(pos);
    const kernel = phases.get(phase);
    let num = 0;
    if (kernel && kernel.taps.length === last - first + 1) {
      for (let k = first; k <= last; k++)
        num += x[reflect(k, x.length)] * kernel.taps[k - first];
      out[i] = num / kernel.den;
      continue;
    }
    // Once capacity is reached, evaluate unseen phases without allocating.
    const taps = phases.size < 256 ? new Float64Array(last - first + 1) : null;
    let den = 0;
    for (let k = first; k <= last; k++) {
      const d = k - pos,
        p = (cutoff * d) / fs;
      const w = (p === 0 ? 1 : Math.sin(p) / p) * hann(d + radius, 2 * radius);
      num += x[reflect(k, x.length)] * w;
      den += w;
      if (taps) taps[k - first] = w;
    }
    if (taps) phases.set(phase, { taps, den });
    out[i] = num / den;
  }
  return out;
}

// Two independent 2nd-order Butterworth sections. Odd extension and
// steady-state initialization match scipy.signal.sosfiltfilt (padlen 15).
export function filter(x, lo, hi) {
  let y = Float64Array.from({ length: x.length + 30 }, (_, k) => {
    const j = k - 15;
    if (j < 0) return 2 * x[0] - x[-j];
    if (j >= x.length) return 2 * x.at(-1) - x[reflect(j, x.length)];
    return x[j];
  });
  for (let pass = 0; pass < 2; pass++) {
    for (const [f, high] of [
      [lo, true],
      [hi, false],
    ]) {
      const k = Math.tan((Math.PI * f) / 100),
        scale = 1 / (1 + Math.SQRT2 * k + k * k);
      const b = (high ? 1 : k * k) * scale,
        c = (high ? -2 : 2) * b,
        a = 2 * (k * k - 1) * scale,
        d = (1 - Math.SQRT2 * k + k * k) * scale;
      let x1 = y[0],
        x2 = x1,
        y1 = high ? 0 : x1,
        y2 = y1;
      for (let i = 0; i < y.length; i++) {
        const v = y[i];
        y[i] = b * (v + x2) + c * x1 - a * y1 - d * y2;
        x2 = x1;
        x1 = v;
        y2 = y1;
        y1 = y[i];
      }
    }
    y.reverse();
  }
  return y.slice(15, -15);
}

// Same zero-padded 200-sample spectrum and 129 real gains as upgrade.Mask.
function maskBlock(block, mask) {
  const re = new Float64Array(256),
    im = new Float64Array(256);
  re.set(block);
  fft(re, im);
  let input = Float64Array.from({ length: 129 }, (_, i) =>
    Math.log1p(Math.hypot(re[i], im[i])),
  );
  for (const [layer, { w, b }] of mask.entries()) {
    let j = 0;
    input = Float64Array.from(b, (bias) => {
      let v = bias;
      for (const value of input) v += w[j++] * value;
      return layer === mask.length - 1
        ? 1 / (1 + Math.exp(-v))
        : Math.max(0, v);
    });
  }
  for (let i = 0; i < 256; i++) {
    const gain = input[Math.min(i, 256 - i)];
    re[i] *= gain;
    im[i] *= gain;
  }
  fft(re, im, true);
  return re;
}

// Conv1d cross-correlation with the exact channel and kernel layout of PyTorch.
export function predict(x, kind, cache = [], models = real.models) {
  const avg = mean(x),
    scale = norm(x.map((v) => v - avg)) / Math.sqrt(x.length);
  if (scale < 1e-9) return x.slice();
  let input = [x.map((v) => (v - avg) / scale)];
  const layers = models[kind].layers;
  if (kind === "mlp") {
    const y = maskBlock(input[0], layers);
    return x.map((_, i) => avg + y[i] * scale);
  }
  const skips = [];
  for (const [layer, { w, b, d }] of layers.entries()) {
    if (kind === "unet" && (layer === 1 || layer === 2)) {
      skips.push(input);
      input = input.map((a) =>
        Float64Array.from(
          { length: a.length / 2 },
          (_, i) => (a[2 * i] + a[2 * i + 1]) / 2,
        ),
      );
    }
    if (kind === "unet" && layer >= 3) {
      input = input
        .map((a) =>
          Float64Array.from({ length: a.length * 2 }, (_, i) => a[i >> 1]),
        )
        .concat(skips.pop());
    }
    const n = input[0].length;
    // Reuse one output per layer across consecutive 2 s windows.
    // Each kernel reads the same zero-padded channel for all output filters.
    const { out, z } = (cache[layer] ??= {
      out: b.map(() => new Float64Array(n)),
      z: new Float64Array(n + 8 * d),
    });
    for (let i = 0; i < b.length; i++) out[i].fill(b[i]);
    for (let c = 0; c < input.length; c++) {
      z.set(input[c], 4 * d);
      for (let f = 0; f < out.length; f++) {
        const y = out[f],
          j = 9 * (f * input.length + c);
        // Accumulate all nine taps in training order, writing each sample once.
        const a0 = w[j],
          a1 = w[j + 1],
          a2 = w[j + 2],
          a3 = w[j + 3],
          a4 = w[j + 4],
          a5 = w[j + 5],
          a6 = w[j + 6],
          a7 = w[j + 7],
          a8 = w[j + 8];
        for (let i = 0; i < n; i++)
          y[i] =
            y[i] +
            a0 * z[i] +
            a1 * z[i + d] +
            a2 * z[i + 2 * d] +
            a3 * z[i + 3 * d] +
            a4 * z[i + 4 * d] +
            a5 * z[i + 5 * d] +
            a6 * z[i + 6 * d] +
            a7 * z[i + 7 * d] +
            a8 * z[i + 8 * d];
      }
    }
    if (b.length > 1)
      for (const y of out)
        for (let i = 0; i < y.length; i++) y[i] = Math.max(0, y[i]);
    input = out;
  }
  return x.map((v, i) => v - input[0][i] * scale);
}
export function cnn(x, kind, models = real.models) {
  const out = new Float64Array(x.length);
  const cache = [],
    block = new Float64Array(200);
  for (let start = -100; start < x.length; start += 100) {
    for (let j = 0; j < block.length; j++)
      block[j] = x[reflect(start + j, x.length)];
    const y = predict(block, kind, cache, models);
    for (let j = 0; j < 200; j++) {
      const i = start + j;
      if (i >= 0 && i < x.length) out[i] += y[j] * hann(j, 200);
    }
  }
  return out;
}

// Subtract only the estimated residual. Keep the original time grid and DC.
export function deepDenoise(raw, fs, { mode, strength }, models = real.models) {
  if (fs < 100 || raw.length < fs * 2)
    throw Error("深度模型需要至少 100 Hz、2 秒的记录。");
  const x = resample(raw, fs, Math.round((raw.length * 100) / fs));
  const noise = cnn(x, mode, models);
  for (let i = 0; i < x.length; i++) noise[i] = x[i] - noise[i];
  return subtractResidual(raw, fs, noise, strength, 0);
}

function subtractResidual(raw, fs, noise, strength, offset) {
  return raw.map((v, i) => {
    const t = Math.min(noise.length - 1, ((offset + i) * 100) / fs);
    const j = Math.floor(t);
    return (
      v -
      (strength / 100) * (noise[j] + (t - j) * (noise[Math.ceil(t)] - noise[j]))
    );
  });
}

// Welch, 4 s periodic Hann windows, 50% overlap. Integrate left-closed bins.
export function spectrum(x) {
  const p = new Float64Array(128);
  for (const pos of [0, 200, 400]) {
    const avg = mean(x.subarray(pos, pos + 400));
    const y = x.slice(pos, pos + 400).map((v, i) => (v - avg) * hann(i, 400));
    for (let k = 1; k < p.length; k++) {
      let re = 0,
        im = 0;
      for (let j = 0; j < 400; j++) {
        const t = (2 * Math.PI * k * j) / 400;
        re += y[j] * Math.cos(t);
        im += y[j] * Math.sin(t);
      }
      p[k] += ((re * re + im * im) * 2 * 0.25) / (100 * 150 * 3);
    }
  }
  return p;
}
// Same prominence rule as the original Alpha screen. Near DC, omit
// unavailable bins rather than counting them as zero background.
export function bandPeak(p, [low, high]) {
  let best = null;
  for (let k = low * 4; k < high * 4; k++) {
    if (p[k] <= 1e-12 || p[k] <= p[k - 1] || p[k] < p[k + 1]) continue;
    let sum = 0, count = 0;
    for (let j = 4; j <= 8; j++) {
      sum += p[k + j];
      count++;
      if (k > j) {
        sum += p[k - j];
        count++;
      }
    }
    const db = 10 * Math.log10(p[k] / Math.max(1e-12, sum / count));
    if (db >= 6 && (!best || db > best.db)) best = { hz: k / 4, db };
  }
  return best;
}

export function powers(x) {
  return bandPowers(spectrum(x));
}
export function bandPowers(p) {
  return Object.fromEntries(
    Object.entries(bands).map(([key, [l, h]]) => [
      key,
      p.slice(4 * l, 4 * h).reduce((s, v) => s + v, 0),
    ]),
  );
}
function correlation(a, b) {
  const u = mean(a),
    v = mean(b);
  const x = a.map((t) => t - u),
    y = b.map((t) => t - v);
  return ratio(
    x.reduce((s, t, i) => s + t * y[i], 0),
    norm(x) * norm(y),
  );
}
export function markers(raw, fs, detections = detectArtifacts(raw, fs), start = 0) {
  // Clip whole-record detections on the sample grid without re-estimating the window baseline.
  const first = Math.round(start * fs);
  const events = [];
  for (const e of detections) {
    const a = Math.max(0, Math.round(e.start * fs) - first);
    const b = Math.min(raw.length, Math.round(e.end * fs) - first);
    if (a < b) events.push({
      start: a / fs,
      end: b / fs,
      type: e.type === "blink" ? "疑似眼电" : "疑似肌电",
      score: e.confidence,
      ocular: e.ocular,
      emg: e.emg,
    });
  }
  const width = Math.round(fs * 0.5);
  for (let i = 0; i < raw.length; i += width) {
    const a = raw.slice(i, i + width);
    if (a.length < width * 0.9) break;
    const range = Math.max(...a) - Math.min(...a);
    if (range > 150 || range < 0.1) {
      const type = range > 150 ? "异常振幅" : "疑似平直";
      const last = events.at(-1);
      if (last?.type === type && last.end === i / fs) {
        last.end = (i + a.length) / fs;
        last.windows++;
      } else {
        events.push({start: i / fs, end: (i + a.length) / fs, type, windows: 1, score: null});
      }
    }
  }
  return events
    .sort((a, b) => a.start - b.start)
    .map((e) => {
      const a = raw.slice(Math.round(e.start * fs), Math.round(e.end * fs));
      return { ...e, peak: Math.max(...a) - Math.min(...a) };
    });
}

export function controlledInputs(x) {
  // Controlled signed pulse, local 0 dB over the central two seconds.
  const pulse = x.map((_, i) =>
    i >= 300 && i < 500 ? Math.exp(-0.5 * ((i - 400) / 13) ** 2) : 0,
  );
  const gain = norm(x.slice(300, 500)) / norm(pulse);
  const a = pulse.map((v) => gain * v),
    plus = x.map((v, i) => v + a[i]),
    minus = diff(x, a);
  return [x, plus, minus];
}
export function experiment(x, reference, lo, hi, inject, pythonFilter) {
  const inputs = controlledInputs(x),
    a = diff(inputs[1], x);
  const truth = inject ? x : reference,
    base = truth || x,
    refPower = powers(base);
  const waves = [],
    stats = [];

  for (let m = 0; m < 4; m++) {
    const [clean, pos, neg] = inputs.map((t, i) =>
      m === 0
        ? t
        : m === 1
          ? pythonFilter
            ? Float64Array.from(pythonFilter[i])
            : filter(t, lo, hi)
          : cnn(t, m === 2 ? "T" : "F"),
    );
    const output = inject ? pos : clean,
      bins = spectrum(output),
      p = bandPowers(bins);
    const peaks = {};
    for (const [name, range] of Object.entries(bands)) {
      const peak = bandPeak(bins, range);
      const input = stats[0]?.peaks[name];
      peaks[name] = peak && {
        ...peak,
        shiftHz: input ? peak.hz - input.hz : null,
      };
    }
    waves.push(output);
    const db = Object.fromEntries(
      Object.keys(bands).map((k) => [
        k,
        refPower[k] > 1e-12 && p[k] > 1e-12
          ? 10 * Math.log10(p[k] / refPower[k])
          : null,
      ]),
    );
    stats.push({
      method: methods[m],
      power: p,
      peaks,
      db,
      rrmse: truth ? ratio(norm(diff(output, truth)), norm(truth)) : null,
      correlation: truth ? correlation(output, truth) : null,
      C: ratio(norm(diff(clean, x)), norm(x)),
      R: ratio(norm(diff(pos, neg)), 2 * norm(a)),
    });
  }
  for (const row of stats)
    row.snrGain =
      stats[0].rrmse > 0 && row.rrmse > 0
        ? 20 * Math.log10(stats[0].rrmse / row.rrmse)
        : null;
  return { inputs, waves, stats, refPower, truth };
}

export function review(waves, events, decisions) {
  const out = waves[0].slice();
  for (let j = 0; j < out.length; j++) {
    const active = events.map((e, k) =>
      j >= Math.round(e.start * 100) && j < Math.round(e.end * 100)
        ? decisions[k]
        : undefined,
    );
    if (active.includes(0)) continue;
    const i = active.findIndex((m) => m > 0);
    if (i < 0) continue;
    // Short raised-cosine fades prevent a hard splice at the review boundary.
    const { start, end } = events[i];
    const edge = Math.min(
      j - Math.round(start * 100),
      Math.round(end * 100) - 1 - j,
    );
    const blend = hann(Math.min(4, edge + 1), 8);
    out[j] = (1 - blend) * out[j] + blend * waves[active[i]][j];
  }
  return out;
}

// Only return the confirmed native-grid samples. Never resample the recording.
export function reviewedPatch(raw, fs, waves, event) {
  if (event.score == null) throw Error("仅支持眼电或肌电候选。");
  const from = Math.round(event.start * fs), to = Math.round(event.end * fs);
  const output = review(waves, [event], [3]);
  const residual = diff(waves[0], output);
  return { from, to, samples: subtractResidual(raw.subarray(from, to), fs, residual, 100, from) };
}
