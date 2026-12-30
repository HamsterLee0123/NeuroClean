// Exploratory QRS quality gate for a user-confirmed synchronous ECG voltage lead.
// Candidate peaks are not clinical R times or heart-rate measurements.
import { centerForECG, zeroPhase, targetProblem } from "./artifacts.js";
import { eegQuality } from "./quality.js";

export function checkECG(x, fs) {
  if (fs < 100) return { reason: "采样率低于 100 Hz" };
  if (x.length < 8 * fs) return { reason: "记录短于 8 秒" };
  const reference = centerForECG(zeroPhase(x, fs, 30), fs);
  const band = zeroPhase(x, fs, 25);
  const slow = zeroPhase(band, fs, 5);
  let energy = 0;
  for (let i = 0; i < x.length; i++) {
    band[i] = Math.abs(band[i] - slow[i]);
    energy += band[i] ** 2;
  }
  const threshold = 3 * Math.sqrt(energy / x.length);
  const peaks = [];
  for (let i = 1; i < x.length - 1; i++) {
    if (band[i] <= threshold || band[i] <= band[i - 1] || band[i] < band[i + 1])
      continue;
    const prev = peaks.at(-1);
    if (prev == null || i - prev >= 0.3 * fs) peaks.push(i);
    else if (band[i] > band[prev]) peaks[peaks.length - 1] = i;
  }
  const rr = peaks
    .slice(1)
    .map((p, i) => (p - peaks[i]) / fs)
    .sort((a, b) => a - b);
  const beats = peaks.length;
  // Reject sparse spikes and diffuse broadband noise, even at plausible rates.
  const total = reference.reduce((sum, v) => sum + v * v, 0);
  let near = 0;
  const radius = Math.round(0.08 * fs);
  for (const p of peaks)
    for (
      let i = Math.max(0, p - radius);
      i <= Math.min(x.length - 1, p + radius);
      i++
    )
      near += reference[i] ** 2;
  if (
    threshold < 1e-5 ||
    beats < 6 ||
    near < 0.5 * total ||
    rr.filter((t) => t >= 0.33 && t <= 1.7).reduce((a, b) => a + b, 0) <
      (0.7 * x.length) / fs
  )
    return { reason: "未检出覆盖充分的 QRS 样波群" };
  return {
    reference,
    peaks,
    beats,
    bpm: Math.round(60 / rr[Math.floor(rr.length / 2)]),
  };
}

// Fit with an intercept on each half. Avoid applying a gain supported only
// by a brief coincidence or by a sign change between halves.
function fit(x, y, start, end, lag = 0, step = 1) {
  let sx = 0,
    sy = 0,
    xx = 0,
    yy = 0,
    xy = 0;
  const n = Math.ceil((end - start) / step);
  for (let i = start; i < end; i += step) {
    sx += x[i - lag];
    sy += y[i];
    xx += x[i - lag] ** 2;
    yy += y[i] ** 2;
    xy += x[i - lag] * y[i];
  }
  xx -= sx ** 2 / n;
  yy -= sy ** 2 / n;
  xy -= (sx * sy) / n;
  if (xx <= 0 || yy <= 0) return { gain: 0, r: 0 };
  return { gain: xy / xx, r: xy / Math.sqrt(xx * yy) };
}

// Compare the same EEG samples at every lag. Search on the low-pass
// signals at about 200 Hz, then recheck the chosen lag at full resolution.
function bestLag(ref, y, fs, start, end) {
  const max = Math.floor(0.3 * fs);
  const step = Math.max(1, Math.round(fs / 200));
  let best = { lag: 0, r: 0 };
  for (let lag = 0; lag <= max; lag += step) {
    const { r } = fit(ref, y, start + max, end, lag, step);
    if (Math.abs(r) > Math.abs(best.r)) best = { lag, r };
  }
  return best;
}

function stableFit(a, b) {
  return (
    Math.min(Math.abs(a.r), Math.abs(b.r)) >= 0.15 &&
    a.gain * b.gain > 0 &&
    a.gain / b.gain >= 0.5 &&
    a.gain / b.gain <= 2
  );
}

export function laggedECG(record, config, report) {
  const problem = targetProblem(config, record);
  if (problem) throw Error(problem);
  const { fs, names, channels } = record;
  const refIndex = names.indexOf(config.ecgChannel);
  const { reference: ref, reason } = checkECG(channels[refIndex], fs);
  if (reason) throw Error(reason + "，请核对同步心电参考。");
  const mid = Math.floor(ref.length / 2);
  return (raw, index) => {
    const y = centerForECG(zeroPhase(raw, fs, 30), fs);
    const left = bestLag(ref, y, fs, 0, mid);
    const right = bestLag(ref, y, fs, mid, ref.length);
    const lag = Math.round((left.lag + right.lag) / 2);
    const a = fit(ref, y, lag, mid, lag);
    const b = fit(ref, y, mid + lag, ref.length, lag);
    const stable =
      Math.abs(left.lag - right.lag) <= 0.02 * fs && stableFit(a, b);
    report.push({ name: names[index], ms: stable ? (1000 * lag) / fs : null });
    if (!stable) return raw.slice();
    const gain =
      (fit(ref, y, lag, ref.length, lag).gain * config.strength) / 100;
    return raw.map((v, i) => (i < lag ? v : v - gain * ref[i - lag]));
  };
}

export function prepareECG(d, name, bads = []) {
  if (d.blockers.length || !d.types.includes("ECG")) return d;
  d.cardiacChecks = [];
  let ref, check;
  d.types.forEach((type, i) => {
    if (type !== "ECG") return;
    const { reference, peaks, ...result } = checkECG(d.channels[i], d.fs);
    result.name = d.names[i];
    d.cardiacChecks.push(result);
    if (result.name === name) {
      ref = reference;
      check = result;
    }
  });
  if (!ref) return d;

  const mid = Math.floor(ref.length / 2);
  const leads = [];
  const channels = d.channels.map((raw, i) => {
    if (d.types[i] !== "EEG" || bads.includes(d.names[i])) return raw;
    const y = centerForECG(raw, d.fs);
    const a = fit(ref, y, 0, mid),
      b = fit(ref, y, mid, ref.length);
    const stable = stableFit(a, b);
    const gain = stable ? fit(ref, y, 0, ref.length).gain : 0;
    const lead = { name: d.names[i], halves: [a, b], gain };
    leads.push(lead);
    if (!gain) return raw;
    const out = raw.map((v, j) => v - gain * ref[j]);
    lead.inputQuality = d.qc[i];
    d.qc[i] = eegQuality(out, d.fs, 0, null, lead.inputQuality.localQC);
    return out;
  });
  const changed = leads.filter((l) => l.gain !== 0).length;
  d.cardiac = { ...check, method: "ECG-OLS-v1", leads, changed };
  if (changed) {
    d.beforeECG = d.channels;
    d.channels = channels;
  }
  return d;
}
