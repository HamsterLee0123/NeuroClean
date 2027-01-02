import { zeroPhase } from "./artifacts.js";
import { eegQuality } from "./quality.js";
import { changes } from "./scale.js";

export const driftModes = {
  off: "保留原始输入（推荐）",
  dc: "去除直流偏移（减均值）",
  linear: "去除线性趋势",
  hp01: "0.1 Hz 高通",
  hp05: "0.5 Hz 高通",
};
const cutoff = { hp01: 0.1, hp05: 0.5 };
const minimumSeconds = (mode) =>
  cutoff[mode] ? 3 / cutoff[mode] : mode === "linear" ? 3 : 0;

// Old reports can display their original high-pass, but new filters live in Frequency filtering.
export function driftOptions(select, seconds, current = "off") {
  select.replaceChildren(
    ...Object.entries(driftModes).filter(([key]) => !cutoff[key] || key === current).map(([key, label]) => {
      const min = minimumSeconds(key);
      const option = new Option(
        label + (seconds < min ? " · 需 ≥" + min + " s" : ""),
        key,
      );
      option.disabled = !!cutoff[key] || seconds < min;
      return option;
    }),
  );
}

// Fit on the full loaded segment, not on the visible window or individual model inputs.
export function trend(x, fs) {
  const mid = (x.length - 1) / 2;
  let sum = 0,
    moment = 0;
  for (let i = 0; i < x.length; i++) {
    sum += x[i];
    moment += (i - mid) * (x[i] - x[0]);
  }
  const slope =
    x.length > 1 ? (12 * moment * fs) / (x.length * (x.length ** 2 - 1)) : 0;
  return { meanUv: sum / x.length, slopeUvPerSec: slope };
}

function originalInput(record) {
  if (!record.beforeDrift) return record;
  const { beforeDrift, drift, ...rest } = record;
  return { ...rest, ...beforeDrift };
}

// Bridge hardware faults only for estimating the baseline. Never fill output samples.
function baselineInput(x, spans, fs) {
  const y = Float64Array.from(x);
  let start = -1,
    end;
  function bridge() {
    if (start === 0 && end === x.length) return false;
    const a = start ? x[start - 1] : x[end];
    const b = end < x.length ? x[end] : a;
    for (let i = start; i < end; i++)
      y[i] = a + ((b - a) * (i - start + 1)) / (end - start + 1);
    return true;
  }
  for (const span of spans ?? []) {
    if (span.level < 3) continue;
    const i = Math.round(span.start * fs);
    if (start < 0 || i > end) {
      if (start >= 0 && !bridge()) return null;
      start = i;
    }
    end = Math.min(x.length, Math.round(span.end * fs));
  }
  return start < 0 || bridge() ? y : null;
}

export async function correctDrift(record, mode, progress) {
  const source = originalInput(record);
  if (mode === "off") return source;
  if (!Object.hasOwn(driftModes, mode)) throw Error("未知基线校正方式。");
  const { channels, types, units, fs, qc, names } = source;
  const hz = cutoff[mode];
  const seconds = channels[0].length / fs;
  if (seconds < minimumSeconds(mode))
    throw Error("当前记录过短，请使用仅去 DC 或保留输入。");
  const next = channels.slice(),
    quality = qc.slice();
  const drift = {
    mode,
    label: driftModes[mode],
    source: source.beforeECG ? "afterECG" : "imported",
    hz: hz ?? null,
    seconds,
    origin: source.origin ?? 0,
    method: hz
      ? "input minus forward-backward Butterworth lowpass, order 2 per pass, odd reflection"
      : mode === "linear"
        ? "least-squares line with intercept"
        : "constant mean",
    edgeSeconds: hz ? Math.ceil(fs / hz) / fs : 0,
    leads: [],
    skipped: [],
  };
  for (let i = 0; i < channels.length; i++) {
    if (types[i] !== "EEG") continue;
    if (progress) await progress(i, channels.length);
    if (units[i] !== "μV") throw Error("请先确认 EEG 电压单位。");
    const x = channels[i],
      spans = qc[i].localQC;
    const base = baselineInput(x, spans, fs);
    if (!base) {
      drift.skipped.push({
        name: names[i],
        reason: "全段平直、疑似削顶或触及量程",
      });
      continue;
    }
    const fit = trend(base, fs);
    const slope = mode === "linear" ? fit.slopeUvPerSec / fs : 0;
    const mid = (x.length - 1) / 2;
    for (let j = 0; j < base.length; j++) base[j] -= fit.meanUv;
    const slow = hz ? zeroPhase(base, fs, hz) : null;
    const y = x.map(
      (v, j) => v - fit.meanUv - (slow ? slow[j] : slope * (j - mid)),
    );
    next[i] = y;
    quality[i] = eegQuality(y, fs, 0, null, spans);
    drift.leads.push({
      name: names[i],
      before: trend(x, fs),
      after: trend(y, fs),
      fitMeanUv: fit.meanUv,
      fitSlopeUvPerSec: slope * fs,
      bridgedForFit: !!spans?.some((s) => s.level >= 3),
      removedRmsUv: changes(x, y).rms,
    });
  }
  if (!drift.leads.length) throw Error("没有可校正的 EEG，请复核坏道和量程。");
  return {
    ...source,
    channels: next,
    qc: quality,
    beforeDrift: { channels, qc },
    drift,
  };
}
