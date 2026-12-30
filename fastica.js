import { spectrum } from "./signal.js";
import { zeroPhase } from "./artifacts.js";

function dot(x, y) {
  let sum = 0;
  for (let t = 0; t < x.length; t++) sum += x[t] * y[t];
  return sum;
}

function addScaled(out, x, scale) {
  for (let t = 0; t < x.length; t++) out[t] += scale * x[t];
}

function project(rows, weights) {
  const y = new Float64Array(rows[0].length);
  rows.forEach((row, i) => addScaled(y, row, weights[i]));
  return y;
}

function center(x) {
  const mean = x.reduce((a, b) => a + b, 0) / x.length;
  for (let i = 0; i < x.length; i++) x[i] -= mean;
  return mean;
}

// Cyclic Jacobi rotations of the symmetric EEG covariance. Each row of V
// accumulates an eigenvector, so no matrix inverse is needed for reconstruction.
function principalAxes(x) {
  const n = x.length;
  const a = x.map(() => new Float64Array(n));
  const v = x.map(() => new Float64Array(n));
  let largest = 0;
  for (let i = 0; i < n; i++) {
    v[i][i] = 1;
    for (let j = 0; j <= i; j++)
      a[i][j] = a[j][i] = dot(x[i], x[j]) / x[i].length;
    if (!(a[i][i] >= 1e-6))
      throw Error(
        "第 " + (i + 1) + " 路 EEG 近似平直，请检查通道类型或更换时间段。",
      );
    largest = Math.max(largest, a[i][i]);
  }
  for (let pass = 0; pass < 50; pass++) {
    let changed = false;
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++) {
        const ij = a[i][j];
        if (Math.abs(ij) <= largest * 1e-12) continue;
        changed = true;
        const tau = (a[j][j] - a[i][i]) / (2 * ij);
        const t = (tau < 0 ? -1 : 1) / (Math.abs(tau) + Math.hypot(1, tau));
        const c = 1 / Math.sqrt(1 + t * t),
          s = c * t;
        a[i][i] -= t * ij;
        a[j][j] += t * ij;
        a[i][j] = a[j][i] = 0;
        for (let k = 0; k < n; k++) {
          const p = v[i][k],
            q = v[j][k];
          v[i][k] = c * p - s * q;
          v[j][k] = s * p + c * q;
          if (k === i || k === j) continue;
          const u = a[i][k],
            w = a[j][k];
          a[k][i] = a[i][k] = c * u - s * w;
          a[k][j] = a[j][k] = s * u + c * w;
        }
      }
    if (!changed) {
      const axes = v
        .map((row, i) => ({ row, variance: a[i][i] }))
        .sort((a, b) => b.variance - a.variance);
      return axes.filter((axis) => axis.variance > axes[0].variance * 1e-6);
    }
  }
  throw Error("协方差分解未收敛，请检查导联。");
}

// Deflation FastICA, logcosh contrast. Orthogonalize each update against
// converged components and use sign-invariant convergence.
function separate(z, progress) {
  const directions = [],
    n = z[0].length;
  let seed = 97;
  function normalize(w) {
    for (const u of directions) addScaled(w, u, -dot(w, u));
    const norm = Math.sqrt(dot(w, w));
    if (norm < 1e-12) return false;
    for (let i = 0; i < w.length; i++) w[i] /= norm;
    return true;
  }
  for (let k = 0; k < z.length; k++) {
    let w = Float64Array.from(
      z,
      () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5,
    );
    normalize(w);
    for (let step = 0; step < 600; step++) {
      const g = project(z, w);
      let derivative = 0;
      for (let i = 0; i < n; i++) {
        g[i] = Math.tanh(g[i]);
        derivative += 1 - g[i] * g[i];
      }
      const next = w.map((value, i) => (dot(z[i], g) - derivative * value) / n);
      if (!normalize(next)) break;
      if (1 - Math.abs(dot(next, w)) < 1e-4) {
        directions.push(next);
        break;
      }
      // Damp oscillating updates, but check convergence on the undamped step.
      if (step >= 10) {
        addScaled(next, w, dot(w, next) < 0 ? -1 : 1);
        normalize(next);
      }
      w = next;
    }
    if (directions.length !== k + 1)
      throw Error("ICA 未收敛。请检查坏道、更换拟合时段或尝试快速模式。");
    progress((k + 1) / z.length);
  }
  return directions;
}

function correlations(sources, ref, fs, low, high) {
  function band(x) {
    const y = zeroPhase(x, fs, Math.min(high, fs * 0.45));
    addScaled(y, zeroPhase(y, fs, low), -1);
    center(y);
    return y;
  }
  const y = band(ref),
    power = dot(y, y);
  if (power < y.length * 1e-6) return null;
  return sources.map((x) => {
    const b = band(x);
    const denom = Math.sqrt(dot(b, b) * power);
    return denom ? dot(b, y) / denom : null;
  });
}

export function fitICA({ eeg, fs, eog, ecg, fullRank }, progress = () => {}) {
  const means = new Float64Array(eeg.length);
  const filtered = eeg.map((raw, i) => {
    const x = Float64Array.from(raw);
    means[i] = center(x);
    addScaled(x, zeroPhase(x, fs, 1), -1);
    center(x);
    return x;
  });
  const axes = principalAxes(filtered);
  if (axes.length < 2)
    throw Error("有效秩不足 2，请检查重复或线性相关的 EEG 导联。");
  const top = fullRank ? axes : axes.slice(0, 12);
  const whitening = top.map(({ row, variance }) =>
    row.map((v) => v / Math.sqrt(variance)),
  );
  const inverse = top.map(({ row, variance }) =>
    row.map((v) => v * Math.sqrt(variance)),
  );
  const directions = separate(
    whitening.map((w) => project(filtered, w)),
    progress,
  );
  const unmix = directions.map((w) => project(whitening, w));
  const columns = directions.map((w) => project(inverse, w));
  const mixing = eeg.map((_, i) => columns.map((col) => col[i]));
  const scores = {};
  // Review the signal to which removal will be applied, not the high-pass copy.
  let total = 0;
  const centered = eeg.map((x, j) => {
    const y = Float64Array.from(x, v => v - means[j]);
    total += dot(y, y);
    return y;
  });
  const sources = unmix.map(w => project(centered, w));
  if (eog) scores.eog = correlations(sources, eog, fs, 1, 10);
  if (ecg) scores.ecg = correlations(sources, ecg, fs, 8, 16);
  if (!scores.eog) delete scores.eog;
  if (!scores.ecg) delete scores.ecg;
  // 1 - ||X - a s||² / ||X||², summed over all good EEG channels.
  const variance = sources.map((s, k) => {
    const power = dot(s, s);
    return centered.reduce((sum, x, j) => {
      const a = mixing[j][k];
      return sum + 2 * a * dot(x, s) - a * a * power;
    }, 0) / total;
  });
  return {
    unmix,
    mixing,
    bias: unmix.map((w) => -dot(w, means)),
    scores,
    variance,
    psd: sources.map(x => spectrum(x, fs, 0, x.length / fs)),
    rank: axes.length,
  };
}
