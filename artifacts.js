// Each correction estimates a different contaminant. Strength is applied once,
// after all selected corrections, so combining targets keeps the same mix scale.
export const artifactTypes = [
  {
    id: "blink",
    label: "眨眼",
    detail: "Eye blink",
    hint: "在孤立的大幅慢波附近减去平滑脉冲。建议查看额前通道并复核慢波。",
  },
  {
    id: "muscle",
    label: "肌电",
    detail: "EMG",
    hint: "依据高频能量突增定位肌电爆发，局部衰减约 25 Hz 以上成分。",
  },
  {
    id: "mains",
    label: "工频干扰",
    detail: "Power line",
    hint: "对选定的电网基频施加窄带陷波。",
  },
  {
    id: "drift",
    label: "基线漂移",
    detail: "Drift",
    hint: "估计并减去约 0.5 Hz 以下的缓慢基线。研究慢电位时请复核。",
  },
  {
    id: "spike",
    label: "电极尖峰",
    detail: "Impulse",
    hint: "对短时突然跳变且随即回落的离群采样点进行局部插值。",
  },
  {
    id: "ecg",
    label: "心电串扰",
    detail: "ECG",
    hint: "从 EEG 中回归同步心电参考的投影。所选心电参考通道原样保留。",
  },
];

export function targetProblem(config, record) {
  const { targets, mainsHz, ecgChannel } = config;
  const scope = config.scope;
  if (scope && (record.types?.[scope.channel] !== "EEG" ||
      !(scope.start >= 0 && scope.end > scope.start && scope.end <= record.channels[0].length / record.fs) ||
      Math.ceil(scope.end * record.fs) - Math.ceil(scope.start * record.fs) < 3))
    return "请选择有效的 EEG 标注片段（至少 3 个采样点）。";
  if (!targets?.length) return "请至少选择一种伪迹。";
  if (targets.some((id) => !artifactTypes.some((type) => type.id === id)))
    return "伪迹类型无效，请重新选择。";
  if (targets.includes("ecg") && record.cardiac?.changed)
    return "导入时已校正心电。请取消心电选项，或重新导入原始数据。";
  if (targets.includes("mains")) {
    if (![50, 60].includes(mainsHz)) return "请选择 50 或 60 Hz 的工频。";
    if (record.fs / 2 <= mainsHz)
      return `处理 ${mainsHz} Hz 工频需要高于 ${2 * mainsHz} Hz 的采样率。`;
  }
  if (targets.includes("muscle") && scope?.type !== "muscle")
    return "请先选择手动标注的肌电片段。";
  if (targets.includes("muscle") && record.fs < 80)
    return "肌电处理需要至少 80 Hz 的采样率。";
  if (targets.includes("drift") && record.channels[0].length < 3 * record.fs)
    return "估计慢漂移至少需要 3 秒记录。";
  if (
    targets.includes("ecg") &&
    (record.names.length < 2 ||
      !record.names.includes(ecgChannel) ||
      (record.types &&
        record.types[record.names.indexOf(ecgChannel)] !== "ECG"))
  )
    return "心电回归需要 EEG 和独立的同步 ECG 通道，请指定参考导联。";
  return "";
}

function bounded(x) {
  return Math.max(0, Math.min(1, x));
}
function medianAbsolute(values) {
  const sorted = Float32Array.from(values, Math.abs).sort();
  return sorted[Math.floor(sorted.length / 2)];
}

// Reflected edges and forward/backward filtering avoid a group delay between
// each estimated component and the original trace.
export function zeroPhase(input, fs, hz, notch = false, highpass = false) {
  const angle = (2 * Math.PI * hz) / fs;
  const cosine = Math.cos(angle);
  const q = notch ? 35 : Math.SQRT1_2;
  const alpha = Math.sin(angle) / (2 * q);
  const a1 = (-2 * cosine) / (1 + alpha);
  const a2 = (1 - alpha) / (1 + alpha);
  const b0 = (notch ? 1 : highpass ? (1 + cosine) / 2 : (1 - cosine) / 2) / (1 + alpha);
  const b1 = notch ? a1 : (highpass ? -2 : 2) * b0;
  const last = input.length - 1;
  const pad = Math.min(last, Math.ceil(fs * (notch ? 1 : 1 / hz)));
  const data = new Float64Array(input.length + 2 * pad);
  data.set(input, pad);
  for (let i = 1; i <= pad; i++) {
    data[pad - i] = 2 * input[0] - input[i];
    data[pad + last + i] = 2 * input[last] - input[last - i];
  }
  for (const direction of [1, -1]) {
    const start = direction === 1 ? 0 : data.length - 1;
    let x1 = data[start],
      x2 = x1,
      y1 = highpass ? 0 : x1,
      y2 = y1;
    for (let i = start; i >= 0 && i < data.length; i += direction) {
      const x = data[i];
      data[i] = b0 * (x + x2) + b1 * x1 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = data[i];
    }
  }
  return data.subarray(pad, pad + input.length);
}

function removeSpikes(input, fs) {
  const changes = Float32Array.from(input, (x, i) =>
    i ? x - input[i - 1] : 0,
  );
  const threshold = Math.max(15, 8 * medianAbsolute(changes));
  const maxWidth = Math.max(1, Math.round(fs * 0.012));
  const output = input.slice();
  for (let i = 1; i < input.length - 1; i++) {
    const jump = changes[i];
    if (Math.abs(jump) <= threshold) continue;
    const left = input[i - 1];
    for (let j = i + 1; j <= Math.min(input.length - 1, i + maxWidth); j++) {
      if (changes[j] * Math.sign(jump) > -0.6 * Math.abs(jump)) continue;
      if (Math.abs(input[j] - left) > 0.4 * Math.abs(jump)) break;
      for (let k = i; k < j; k++)
        output[k] = left + ((input[j] - left) * (k - i + 1)) / (j - i + 1);
      i = j;
      break;
    }
  }
  return output;
}

function removeBlinks(input, fs) {
  const slow = zeroPhase(input, fs, 5);
  const baseline = zeroPhase(slow, fs, 0.65);
  const pulse = Float32Array.from(slow, (v, i) => v - baseline[i]);
  const threshold = Math.max(12, 4 * medianAbsolute(pulse));
  const output = input.slice();
  for (let i = 0; i < pulse.length; ) {
    if (Math.abs(pulse[i]) < threshold) {
      i++;
      continue;
    }
    const start = i,
      sign = Math.sign(pulse[i]);
    let peak = 0;
    while (i < pulse.length && sign * pulse[i] >= threshold)
      peak = Math.max(peak, sign * pulse[i++]);
    const width = (i - start) / fs;
    if (peak < Math.max(24, 1.5 * threshold) || width < 0.045 || width > 0.5)
      continue;
    let left = start,
      right = i - 1;
    while (left > 0 && sign * pulse[left] > 0 && start - left < fs * 0.18)
      left--;
    while (
      right + 1 < pulse.length &&
      sign * pulse[right] > 0 &&
      right - i < fs * 0.18
    )
      right++;
    if (left === 0 || right === pulse.length - 1) continue;
    for (let j = left + 1; j < right; j++) {
      const bridge =
        slow[left] + ((slow[right] - slow[left]) * (j - left)) / (right - left);
      output[j] -= slow[j] - bridge;
    }
    i = right + 1;
  }
  return output;
}

function removeMuscleBursts(input, fs) {
  const low = zeroPhase(input, fs, 25);
  const energy = new Float64Array(input.length + 1);
  for (let i = 0; i < input.length; i++)
    energy[i + 1] = energy[i] + (input[i] - low[i]) ** 2;
  const radius = Math.max(1, Math.round(fs * 0.04));
  const rms = Float32Array.from(input, (_, i) => {
    const left = Math.max(0, i - radius),
      right = Math.min(input.length, i + radius + 1);
    return Math.sqrt((energy[right] - energy[left]) / (right - left));
  });
  const floor = rms.slice().sort()[Math.floor(rms.length * 0.3)];
  const onset = Math.max(2.5, 2.5 * floor);
  return input.map(
    (x, i) => x - 0.96 * bounded((rms[i] - onset) / onset) * (x - low[i]),
  );
}

export function centerForECG(x, fs) {
  const baseline = zeroPhase(x, fs, 0.7);
  let mean = 0;
  for (let i = 0; i < x.length; i++) {
    baseline[i] = x[i] - baseline[i];
    mean += baseline[i];
  }
  mean /= x.length;
  for (let i = 0; i < x.length; i++) baseline[i] -= mean;
  return baseline;
}

export function makeArtifactProcessor(record, config) {
  const problem = targetProblem(config, record);
  if (problem) throw Error(problem);
  const selected = new Set(config.targets);
  const fs = record.fs;
  const refIndex = selected.has("ecg")
    ? record.names.indexOf(config.ecgChannel)
    : -1;
  let reference,
    referenceEnergy = 0;
  if (refIndex >= 0 && config.strength > 0) {
    const lead = record.channels[refIndex];
    reference = centerForECG(lead, fs);
    referenceEnergy = reference.reduce((sum, v) => sum + v * v, 0);
    if (referenceEnergy / lead.length < 1e-10)
      throw Error("所选 ECG 参考近似恒定，请选择有效的同步心电导联。");
  }
  return (raw, index) => {
    if (
      (record.types && record.types[index] !== "EEG") ||
      config.strength === 0 ||
      (config.scope && config.scope.channel !== index) ||
      index === refIndex
    )
      return raw.slice();
    let x = selected.has("spike") ? removeSpikes(raw, fs) : raw;
    if (reference) {
      const gain =
        x.reduce((sum, v, i) => sum + v * reference[i], 0) / referenceEnergy;
      x = x.map((v, i) => v - gain * reference[i]);
    }
    if (selected.has("mains")) x = zeroPhase(x, fs, config.mainsHz, true);
    if (selected.has("drift")) {
      const baseline = zeroPhase(x, fs, 0.5);
      x = x.map((v, i) => v - baseline[i]);
    }
    if (selected.has("blink")) x = removeBlinks(x, fs);
    if (selected.has("muscle")) x = removeMuscleBursts(x, fs);
    // Estimate with full context. Write only the selected half-open interval.
    if (config.scope) {
      const out = raw.slice();
      const first = Math.ceil(config.scope.start * fs);
      const last = Math.min(raw.length, Math.ceil(config.scope.end * fs)) - 1;
      const ramp = Math.min(Math.max(1, Math.round(fs * 0.02)), Math.floor((last - first) / 2));
      for (let i = first + 1; i < last; i++) {
        const t = Math.min(i - first, last - i, ramp) / ramp;
        const weight = 0.5 - 0.5 * Math.cos(Math.PI * t);
        out[i] += (x[i] - raw[i]) * weight * config.strength / 100;
      }
      return out;
    }
    return Float32Array.from(
      raw,
      (v, i) => v + ((x[i] - v) * config.strength) / 100,
    );
  };
}
