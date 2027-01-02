// One working representation for continuous synchronous signals. Time is in
// seconds relative to the first sample. Voltage channels are always in µV.
export const limits = {
  bytes: 256 * 1024 ** 2,
  channels: 256,
  values: 32000000,
  wholeRecordingValues: 64000000,
  samples: 4000000,
  events: 100000,
};
export const kinds = ["EEG", "EOG", "ECG", "EMG", "RESP", "STIM", "AUX"];
export function inferType(label) {
  const n = label
    .trim()
    .toUpperCase()
    .replace(/^EEG[\s:_-]+/, "");
  if (
    /^(STATUS|TRIG(GER)?|STI(M(ULUS)?)?|MARK(ER)?|EVENT|ANNOTATION|事件|标记)(?:$|[\s_\d:-])/.test(
      n,
    )
  )
    return "STIM";
  if (/EOG|^EYE/.test(n)) return "EOG";
  if (/^(?:RES(?=$|[ _0-9:-])|RESP(?:IRATION|IRATORY)?|BREATH(?:ING)?)(?![A-Z])|^呼吸/.test(n)) return "RESP";
  if (/PPG|PULSE|BPM|HEART[ _-]*(?:RATE|BEAT)|^HEART$|(?:^|[ _-])HR(?:$|[ _0-9-])|心率|脉搏|心跳/.test(n)) return "AUX";
  if (/ECG|EKG|心电/.test(n)) return "ECG";
  if (/EMG|肌[电電]/.test(n)) return "EMG";
  if (
    /^(AUX|EXG|ACC|GYRO|GSR|TEMP|SPO2|BIP|MISC|SYNC|PHOTO|DC\d|EDA|IBI|BATTERY|SAMPLE INDEX|COUNTER|REF|GND)/.test(
      n,
    )
  )
    return "AUX";
  return "EEG";
}
export function unitName(text) {
  const s = String(text ?? "")
    .trim()
    .toLowerCase()
    .replace(/[µμ]/g, "u");
  return (
    {
      __proto__: null,
      v: "V",
      mv: "mV",
      uv: "μV",
      microvolts: "μV",
      microvolt: "μV",
      millivolts: "mV",
      volts: "V",
    }[s] || ""
  );
}
export function validSize(count, n, fs, whole = false) {
  if (!Number.isInteger(count) || count < 1 || count > limits.channels)
    throw Error("支持 1–256 个同步通道。");
  if (!Number.isFinite(fs) || fs < 32 || fs > 2048)
    throw Error(
      "支持 32–2048 Hz。请检查采样率与时间单位，必要时先在采集软件中重采样。",
    );
  if (!Number.isSafeInteger(n) || n < fs * 0.5 - 1e-6)
    throw Error("连续记录须至少 0.5 秒。");
  if (n > limits.samples || n * count > (whole ? limits.wholeRecordingValues : limits.values))
    throw Error(
      whole ? "整条记录超过容量，请选择单个片段。" : "超出浏览器处理容量。请分段，每通道最多 400 万点，总计最多 3200 万个采样值。",
    );
}
// Round internal boundaries to whole seconds for integer sampling rates.
// The segment picker and reader must use identical sample boundaries.
export function segmentBoundary({ total, count }, i, fs) {
  if (i === count) return total;
  const sample = (i / count) * total;
  return Number.isInteger(fs)
    ? Math.round(sample / fs) * fs
    : Math.round(sample);
}
export function allocate(count, n, fs, whole = false) {
  validSize(count, n, fs, whole);
  return Array.from({ length: count }, () => new Float32Array(n));
}
export function addEvent(events, onset, label, source, duration = 0) {
  if (!Number.isFinite(onset) || !Number.isFinite(duration) || duration < 0)
    throw Error("事件时间或时长无效。");
  if (events.length >= limits.events)
    throw Error("事件超过 10 万条，请分段或检查触发通道。");
  events.push({ onset, duration, label: String(label), source });
}
export const localPolicy = {
  hopSec: 0.25, flatUv: 0.1, largeUv: 500, extremeUv: 1000, plateauSec: 0.02,
};
export const qcLabels = ["", "局部大振幅", "局部振幅过大", "疑似削顶", "疑似平直", "触及量程"];

// Half-overlapping windows. Keep the higher risk in the overlap and
// preserve original risk flags if ECG regression has changed the signal.
function localQuality(x, fs, railBlocks, original) {
  const p = localPolicy, hop = Math.round(fs * p.hopSec);
  const bins = new Uint8Array(Math.ceil(x.length / hop));
  for (const { start, end, level } of original ?? [])
    bins.fill(level, Math.round(start * fs / hop), Math.round(end * fs / hop));
  for (let i = 0; i < bins.length - 1; i++) {
    const end = Math.min(x.length, (i + 2) * hop);
    const first = i * hop;
    let min = Infinity, max = -Infinity, run = 0, low = 0, high = 0;
    for (let k = first; k < end; k++) {
      const v = x[k];
      run = k > first && v === x[k - 1] ? run + 1 : 1;
      if (v <= min) {
        low = v < min ? 1 : Math.max(low, run);
        min = v;
      }
      if (v >= max) {
        high = v > max ? 1 : Math.max(high, run);
        max = v;
      }
    }
    const range = max - min;
    const level = railBlocks?.has(i) || railBlocks?.has(i + 1) ? 5
      : range < p.flatUv ? 4
      : Math.max(low, high) >= Math.max(4, fs * p.plateauSec) ? 3
      : range > p.extremeUv ? 2 : range > p.largeUv ? 1 : 0;
    bins[i] = Math.max(bins[i], level);
    bins[i + 1] = Math.max(bins[i + 1], level);
  }
  const spans = [];
  for (let i = 0; i < bins.length;) {
    const start = i * hop / fs, level = bins[i++];
    while (bins[i] === level) i++;
    if (level) spans.push({ start, end: Math.min(x.length, i * hop) / fs, level, reason: qcLabels[level] });
  }
  return spans;
}

export function qualityAt(q, start, end) {
  const spans = q?.localQC;
  if (!spans) return q?.flags.find(f => /平直|削顶|量程/.test(f)) ? 3 : 0;
  let lo = 0, hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid].end <= start) lo = mid + 1;
    else hi = mid;
  }
  let level = 0;
  for (; lo < spans.length && spans[lo].start < end; lo++)
    level = Math.max(level, spans[lo].level);
  return level;
}

function quality(x, fs, rail, railBlocks, original) {
  // Measure repeated narrow-band power in up to 16 one-second windows.
  let min = Infinity,
    max = -Infinity,
    sum = 0, meanSum = 0,
    run = 0,
    longest = 0;
  for (let i = 0; i < x.length; i++) {
    const a = x[i];
    if (!Number.isFinite(a) || Math.abs(a) > 1e12)
      throw Error("第 " + (i + 1) + " 个样本含无效数值或超出量程。");
    min = Math.min(a, min);
    max = Math.max(a, max);
    sum += a * a;
    meanSum += a;
    run = a === x[i - 1] ? run + 1 : 1;
    longest = Math.max(longest, run);
  }
  const flags = [],
    lines = [];
  if (max - min < 0.1 || longest >= fs) flags.push("疑似平直");
  if (max - min > 500 || Math.max(Math.abs(min), Math.abs(max)) > 1000)
    flags.push("振幅偏大");
  if (rail > 0) flags.push("触及量程 " + rail + " 点");
  else if (max > min) {
    let streak = 0;
    for (let i = 0; i < x.length; i++) {
      streak =
        x[i] === max || x[i] === min ? (x[i] === x[i - 1] ? streak + 1 : 1) : 0;
      if (streak >= Math.max(4, fs * 0.02)) {
        flags.push("疑似削顶");
        break;
      }
    }
  }
  const size = Math.round(fs),
    windows = Math.min(16, Math.floor(x.length / size));
  for (const hz of [50, 60]) {
    if (fs <= 2 * hz || !windows) continue;
    const k = 2 * Math.cos((2 * Math.PI * hz) / fs);
    let tone = 0,
      total = 0;
    for (let w = 0; w < windows; w++) {
      const first =
        windows === 1 ? 0 : Math.round(((x.length - size) * w) / (windows - 1));
      let mean = 0;
      for (let j = first; j < first + size; j++) mean += x[j] / size;
      let b = 0,
        c = 0;
      for (let j = first; j < first + size; j++) {
        const v = x[j] - mean;
        total += v * v;
        const a = v + k * b - c;
        c = b;
        b = a;
      }
      tone += (2 * (b * b + c * c - k * b * c)) / size;
    }
    if (tone > 0.12 * total && tone / (windows * size) > 1) lines.push(hz);
  }
  const localQC = localQuality(x, fs, railBlocks, original);
  return { min, max, mean: meanSum / x.length, rms: Math.sqrt(sum / x.length), flags, lines, localQC };
}
// Port of PyLossless _threshold_volt_std (MIT, model/PyLossless-LICENSE.txt).
// Keep per-window flags, not the pipeline's channel-level rejection policy.
export function highVarianceWindows(x, fs) {
  const width = Math.round(2 * fs), starts = [];
  for (let i = 0; i + width <= x.length; i += width) {
    let avg = 0, sum = 0;
    for (let j = 0; j < width; j++) {
      const delta = x[i + j] - avg;
      avg += delta / (j + 1);
      sum += delta * (x[i + j] - avg);
    }
    if (sum / width > 50 ** 2) starts.push(i / fs);
  }
  return starts;
}
export function eegQuality(x, fs, rail, railBlocks, original) {
  const q = quality(x, fs, rail, railBlocks, original);
  q.highSdStartsSec = highVarianceWindows(x, fs);
  if (q.highSdStartsSec.length)
    q.flags.push("标准差 >50 μV  " + q.highSdStartsSec.length + " 窗");
  return q;
}
export function inspect(d, options = {}) {
  const { names, channels, fs } = d;
  const n = channels[0]?.length;
  validSize(names.length, n, fs, !!d.wholeRecording);
  if (channels.length !== names.length || channels.some((x) => x.length !== n))
    throw Error("各通道长度不同，请先对齐采样。");
  if (
    new Set(names.map((s) => s.toLowerCase())).size !== names.length ||
    names.some((s) => !s || s.length > 96 || /[\x00-\x1f]/.test(s))
  )
    throw Error("通道名须非空、唯一且不超过 96 个字符。");
  const types = names.map(
    (s, i) => options.types?.[i] || d.types?.[i] || inferType(s),
  );
  if (types.some((t) => !kinds.includes(t))) throw Error("未知通道类型。");
  const notes = [...(d.notes || [])],
    events = [...(d.events || [])],
    rawUnits = d.units || [],
    units = [],
    sourceUnits = [],
    missingUnits = [];
  const blockers = [];
  const qc = channels.map((x, i) => {
    const type = types[i],
      raw = rawUnits[i] ?? "";
    const requiresVoltage = !["STIM", "AUX", "RESP"].includes(type);
    let u = unitName(raw);
    if (!u && !raw && requiresVoltage)
      u = unitName(options.unit);
    if (type === "STIM") u = "";
    if (d.labels?.[i] && type !== "STIM")
      blockers.push(names[i] + " 含文本事件，须保留为 STIM。");
    if (!u && requiresVoltage) {
      if (raw)
        blockers.push(
          names[i] +
            " 的单位 " +
            raw +
            " 无法换算为电压，请标记为 AUX 或先转换单位。",
        );
      else missingUnits.push(names[i]);
    }
    sourceUnits.push(u || raw || "未标注");
    units.push(u ? "μV" : type === "STIM" ? "编码" : raw || "原值");
    const gain = u === "V" ? 1e6 : u === "mV" ? 1000 : 1;
    if (gain !== 1) for (let k = 0; k < n; k++) x[k] *= gain;
    if (type === "STIM") {
      const code = (v) => (d.format.startsWith("BDF") ? v & 65535 : v);
      let last = 0,
        from = 0;
      for (let j = 0; j <= n; j++) {
        const v = j === n ? 0 : code(x[j]);
        if (v !== last) {
          if (last !== 0) {
            addEvent(
              events,
              from / fs,
              d.labels?.[i]?.[last] ?? last,
              names[i],
              (j - from) / fs,
            );
            events.at(-1).trigger = true;
            events.at(-1).triggerCode = d.labels?.[i]?.[last] == null ? last : null;
          }
          last = v;
          from = j;
        }
      }
    }
    try {
      if (type === "EEG" && u) return eegQuality(x, fs, d.rails?.[i], d.railBlocks?.[i]);
      const q = quality(x, fs, d.rails?.[i], d.railBlocks?.[i]);
      if (!requiresVoltage) delete q.localQC;
      q.flags = [];
      q.lines = [];
      return q;
    } catch (e) {
      throw Error(names[i] + "  " + e.message);
    }
  });
  events.sort((a, b) => a.onset - b.onset);
  if (events.some((e) => e.onset < 0 || e.onset > n / fs + 1e-6))
    notes.push("部分事件在信号范围外，原时间已保留。");
  if (!types.includes("EEG")) blockers.push("请指定至少一个 EEG 通道。");
  if (missingUnits.length)
    blockers.push("请确认未标注通道的电压单位，再载入数据。");
  return {
    name: d.name,
    format: d.format,
    pairingWarning: d.pairingWarning,
    fs,
    channels,
    names,
    types,
    units,
    sourceUnits,
    triggerLabels: d.labels,
    events,
    notes,
    qc,
    blockers,
    origin: d.origin ?? 0,
    segment: d.segment,
    wholeRecording: d.wholeRecording,
    requiresUnit: missingUnits.length > 0 || !!options.unit,
    manualRate: d.manualRate,
    timeSelectable: d.timeSelectable,
  };
}
export function compatibility(d) {
  const eeg = d.types.filter((t) => t === "EEG").length;
  const ecg = d.types.some((t, i) => t === "ECG" && d.qc[i].max > d.qc[i].min);
  const list = ["通用去噪与眨眼检测可用"];
  list.push(d.fs >= 80 ? "肌电检测可用" : "肌电需 ≥ 80 Hz");
  list.push(
    d.fs > 120
      ? "可处理 50 / 60 Hz"
      : d.fs > 100
        ? "仅可处理 50 Hz"
        : "无法处理 50 / 60 Hz",
  );
  if (d.channels[0].length < d.fs * 3) list.push("漂移校正需 ≥ 3 秒");
  list.push(ecg ? "有同步心电参考" : "心电回归需有效 ECG");
  return d.blockers.length ? ["待确认输入参数"] : [eeg + " 路 EEG", ...list];
}
