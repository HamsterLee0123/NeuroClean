// Browser port of Shaikh et al., scripts/infer.py + best_tcn_run9.keras.
// MIT, see model/TCN-LICENSE.txt and REFERENCES.md [7]. Output is NSR, not probability.
import { encoded } from "./model/tcn-weights.js";

const weights = new Float32Array(
  Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)).buffer,
);

// GELU using the A&S 7.1.26 approximation of erf.
function gelu(x) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) * Math.SQRT1_2);
  const tail =
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) *
      t +
      0.254829592) *
    t *
    Math.exp((-x * x) / 2);
  return x * (x < 0 ? tail / 2 : 1 - tail / 2);
}

export function noiseEstimate(samples) {
  if (samples.length !== 250) throw Error("TCN 需要 2 秒、125 Hz 的输入。");
  const mu = samples.reduce((s, v) => s + v, 0) / 250;
  const sd = Math.sqrt(samples.reduce((s, v) => s + (v - mu) ** 2, 0) / 250);
  if (!(sd > 1e-6)) return null;
  const x = Float64Array.from(samples, (v) => (v - mu) / (sd + 1e-6));
  let pos = 0;
  function take(n) {
    pos += n;
    return weights.subarray(pos - n, pos);
  }
  // Keras Conv1D with SAME padding. Dense layers are width-one convolutions.
  function conv(input, width, channels, outputs, dilation = 1) {
    const w = take(width * channels * outputs),
      b = take(outputs);
    const steps = input.length / channels,
      out = new Float64Array(steps * outputs);
    for (let i = 0; i < steps; i++) {
      const at = i * outputs;
      out.set(b, at);
      for (let k = 0; k < width; k++) {
        const t = i + (k - (width >> 1)) * dilation;
        if (t < 0 || t >= steps) continue;
        for (let c = 0; c < channels; c++) {
          const v = input[t * channels + c],
            off = (k * channels + c) * outputs;
          for (let j = 0; j < outputs; j++) out[at + j] += v * w[off + j];
        }
      }
    }
    return out;
  }
  const state = conv(x, 5, 1, 32).map(gelu);
  for (const d of [1, 2, 4, 8, 16, 32]) {
    const y = conv(state, 5, 32, 32, d),
      gamma = take(32),
      beta = take(32);
    for (let i = 0; i < y.length; i += 32) {
      const row = y.subarray(i, i + 32);
      const m = row.reduce((s, v) => s + v, 0) / 32;
      const scale = Math.sqrt(
        row.reduce((s, v) => s + (v - m) ** 2, 0) / 32 + 0.001,
      );
      for (let j = 0; j < 32; j++)
        state[i + j] += gelu(((row[j] - m) / scale) * gamma[j] + beta[j]);
    }
  }
  const y = conv(state, 3, 32, 64),
    pooled = new Float64Array(64);
  for (let i = 0; i < y.length; i++) pooled[i % 64] += gelu(y[i]) / 250;
  const h = conv(pooled, 1, 64, 96).map(gelu);
  return { eog: conv(h, 1, 96, 1)[0], emg: conv(h, 1, 96, 1)[0] };
}
