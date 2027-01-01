import { zeroPhase } from "./artifacts.js";
import { eegQuality } from "./quality.js";

// Cutoffs are single-pass Butterworth frequencies. Two passes give -6 dB
// at an isolated corner. Never mix the original back into a filtered trace.
export function filterProblem({highpassHz: high, lowpassHz: low, notchHz: notch}, record) {
  const {fs, channels} = record;
  if (high == null && low == null && notch == null) return "请设置截止频率或选择工频陷波。";
  if (notch != null && ![50, 60].includes(notch)) return "请选择 50 或 60 Hz 的工频。";
  for (const hz of [high, low, notch]) {
    if (hz == null) continue;
    if (!(hz > 0 && hz < fs / 2)) return "频率须大于零且低于采样率的一半。";
    if (channels[0].length < 3 * fs / hz) return "记录太短，至少需要三个周期。";
  }
  if (high != null && low != null && high >= low) return "高通频率须低于低通频率。";
  if (record.types.some((t,i) => t === "EEG" && record.units[i] !== "μV"))
    return "请先确认 EEG 电压单位。";
  return "";
}

export function makeFilter(record, config) {
  const problem = filterProblem(config, record);
  if (problem) throw Error(problem);
  const { highpassHz, lowpassHz, notchHz } = config;
  return raw => {
    let x = raw;
    if (highpassHz) x = zeroPhase(x, record.fs, highpassHz, false, true);
    if (lowpassHz) x = zeroPhase(x, record.fs, lowpassHz);
    if (notchHz) x = zeroPhase(x, record.fs, notchHz, true);
    return raw.constructor.from(x);
  };
}

// Preserve hardware flags even when a filter masks a clipped plateau.
export function nextInput(record, channels) {
  const qc = record.qc.map((q,i) => record.types[i] === "EEG"
    ? eegQuality(channels[i], record.fs, 0, null, q.localQC) : q);
  return { ...record, channels, qc };
}
