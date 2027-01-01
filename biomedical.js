import {
  localPolicy,
  allocate,
  addEvent,
  limits,
  inferType,
  segmentBoundary,
} from "./quality.js";

const utf = new TextDecoder();
function tal(bytes, events, format, start, main) {
  let clock;
  for (const part of utf.decode(bytes).split("\0")) {
    if (!part) continue;
    const [timing, ...labels] = part.split("\x14");
    const [s, duration] = timing.split("\x15");
    if (!/^[+-]\d+(\.\d*)?$/.test(s) || !labels.length)
      throw Error("无效的 " + format + " 时间注释。");
    if (main && clock === undefined) {
      clock = Number(s);
      if (labels[0]) throw Error("缺少连续记录的起始时间注释。");
    }
    for (const label of labels)
      if (label)
        addEvent(
          events,
          Number(s) - (start ?? clock ?? 0),
          label,
          format,
          Number(duration || 0),
        );
  }
  return clock;
}

export async function readEDF(file) {
  const head = await file.slice(0, 256).arrayBuffer();
  const bdf = new Uint8Array(head)[0] === 255;
  const bytes = bdf ? 3 : 2;
  const fixed = new TextDecoder("windows-1252").decode(head);
  if (
    fixed.length !== 256 ||
    !(bdf ? fixed.slice(1, 8) === "BIOSEMI" : fixed.slice(0, 8).trim() === "0")
  )
    throw Error("无效的 EDF / BDF 文件头。");
  const size = Number(fixed.slice(184, 192)),
    tag = fixed.slice(192, 236).trim(),
    seconds = Number(fixed.slice(244, 252)),
    count = Number(fixed.slice(252, 256));
  let rows = Number(fixed.slice(236, 244));
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > limits.channels + 8 ||
    size !== 256 + 256 * count ||
    !(seconds > 0) ||
    size > file.size
  )
    throw Error("EDF / BDF 通道数或头长度不正确。");
  if (/^(EDF|BDF)\+D/.test(tag))
    throw Error("暂不合并非连续 EDF+D / BDF+D，请按连续区段导出。");
  const format = (bdf ? "BDF" : "EDF") + (/^(EDF|BDF)\+C/.test(tag) ? "+" : "");
  const fields = new TextDecoder("windows-1252").decode(
    await file.slice(256, size).arrayBuffer(),
  );
  let pos = 0;
  const col = (width) =>
    Array.from({ length: count }, () => {
      const v = fields.slice(pos, pos + width).trim();
      pos += width;
      return v;
    });
  const labels = col(16);
  col(80);
  const unit = col(8),
    lo = col(8),
    hi = col(8),
    dlo = col(8),
    dhi = col(8);
  col(80);
  const samples = col(8).map(Number);
  const indices = [],
    names = [],
    units = [],
    notes = [],
    events = [],
    ranges = [];
  let stride = 0,
    annotation = -1;
  for (let i = 0; i < count; i++) {
    if (!Number.isSafeInteger(samples[i]) || samples[i] <= 0)
      throw Error("无效的每记录采样点数。");
    stride += samples[i] * bytes;
    if (/^(EDF|BDF) Annotations$/i.test(labels[i])) {
      if (annotation < 0) annotation = i;
      continue;
    }
    const min = Number(dlo[i]),
      max = Number(dhi[i]),
      gain = (Number(hi[i]) - Number(lo[i])) / (max - min);
    if (
      [lo[i], hi[i], dlo[i], dhi[i]].some((v) => !v || !Number.isFinite(+v)) ||
      !(max > min) ||
      !Number.isFinite(gain) ||
      !gain
    )
      throw Error(labels[i] + " 的物理量程或数字标定无效。");
    ranges[i] = {
      min,
      max,
      gain,
      offset: Number(lo[i]) - min * gain,
      trigger: inferType(labels[i]) === "STIM",
    };
    if (indices.length && samples[indices[0]] !== samples[i])
      throw Error(
        "存在不同采样率的信号。请先在设备软件中对齐采样率或只导出同频通道。",
      );
    indices.push(i);
    names.push(labels[i]);
    units.push(unit[i]);
  }
  if (!indices.length || stride > 16 * 1024 ** 2)
    throw Error("无有效信号或单条数据记录过大。");
  if (format.endsWith("+") && annotation < 0)
    throw Error("增强格式缺少事件注释通道。");
  if (rows === -1) rows = (file.size - size) / stride;
  if (
    !Number.isSafeInteger(rows) ||
    rows < 1 ||
    rows * stride !== file.size - size
  )
    throw Error("记录数和文件大小不一致，文件可能已截断。");
  const ns = samples[indices[0]],
    fs = ns / seconds;
  const channels = allocate(indices.length, ns * rows, fs),
    rails = names.map(() => 0),
    railBlocks = names.map(() => new Set()),
    hop = Math.round(fs * localPolicy.hopSec);
  const chunk = Math.max(1, Math.floor((4 * 1024 ** 2) / stride));
  let start;
  for (let r = 0; r < rows; r += chunk) {
    const stop = Math.min(rows, r + chunk);
    const data = new DataView(
      await file.slice(size + r * stride, size + stop * stride).arrayBuffer(),
    );
    let p = 0;
    for (let j = r; j < stop; j++) {
      let ch = 0;
      for (let i = 0; i < count; i++) {
        if (!ranges[i]) {
          const length = samples[i] * bytes;
          const clock = tal(
            new Uint8Array(data.buffer, p, length),
            events,
            format,
            start,
            i === annotation,
          );
          if (i === annotation) {
            start ??= clock;
            if (
              clock === undefined ||
              Math.abs(clock - start - j * seconds) > 1e-5
            )
              throw Error("注释指示采样中断，已停止载入。");
          }
          p += length;
          continue;
        }
        const { min, max, offset, gain, trigger } = ranges[i],
          out = channels[ch];
        for (let k = 0; k < ns; k++, p += bytes) {
          const v = bdf
            ? data.getUint16(p, true) + (data.getInt8(p + 2) << 16)
            : data.getInt16(p, true);
          if (v <= min || v >= max) {
            rails[ch]++;
            railBlocks[ch].add(Math.floor((j * ns + k) / hop));
          }
          out[j * ns + k] = trigger ? v : v * gain + offset;
        }
        ch++;
      }
    }
  }
  if (bdf && names.some((x) => inferType(x) === "STIM"))
    notes.push("BDF Status 原始码保留，事件取低 16 位。");
  return {
    fs,
    names,
    units,
    channels,
    events,
    notes,
    rails,
    railBlocks,
    origin: start ?? 0,
    format,
  };
}

export function companion(files, path) {
  const name = path?.split(/[\\/]/).at(-1)?.toLowerCase();
  const matches = files.filter((f) => f.name.toLowerCase() === name);
  if (!name || matches.length !== 1)
    throw Error(
      "请同时选择唯一的配套文件 " + (name || "（文件名缺失）") + "。",
    );
  return matches[0];
}
async function ini(file) {
  if (file.size > 16 * 1024 * 1024)
    throw Error("头文件或标记文件超过 16 MiB。");
  const data = await file.arrayBuffer();
  let text = utf.decode(data);
  if (text.includes("�")) text = new TextDecoder("windows-1252").decode(data);
  if (!/Brain\s*Vision.*(?:Header|Marker).*File/i.test(text.split("\n")[0]))
    throw Error("无法识别 BrainVision 文件头。");
  const fields = Object.create(null);
  // [Coordinates] reuses Ch1, Ch2, ... for spherical electrode positions.
  // Also support older exports without section headings.
  let relevant = true;
  for (const row of text.split(/\r\n?|\n/)) {
    const section = row.match(/^\s*\[([^\]]+)\]/);
    if (section) {
      relevant = /^(common|binary|channel|marker)\s*infos?$/i.test(
        section[1].trim(),
      );
      continue;
    }
    if (!relevant) continue;
    const m = row.match(/^\s*([^;=\[][^=]*?)\s*=\s*(.*)$/);
    if (!m) continue;
    const key = m[1].trim().toLowerCase();
    if (/^(datafile|markerfile|datapoints|numberofchannels|binaryformat|mk\d+)$/.test(key) && key in fields)
      throw Error("BrainVision 字段重复，请核对 " + key);
    fields[key] = m[2].trim();
  }
  return fields;
}
export async function readBrainVision(file, files, { part = 1 } = {}) {
  const h = await ini(file);
  const size = Number(h.numberofchannels),
    fs = 1e6 / Number(h.samplinginterval);
  // Accept a renamed triplet only when both headers still agree on the original data file.
  const leaf = s => s?.split(/[\\/]/).at(-1).toLowerCase();
  const stem = file.name.slice(0,-5).toLowerCase();
  if (!h.markerfile && files.some(f => /\.vmrk$/i.test(f.name)))
    throw Error("头文件未声明 MarkerFile，无法确定标记文件的归属。");
  if (h.markerfile && (!/\.vmrk$/i.test(h.markerfile) || !/\.eeg$/i.test(h.datafile)))
    throw Error("请核对头文件的 DataFile 和 MarkerFile。");
  const renamed = h.datafile && h.markerfile &&
    !files.some(f => f.name.toLowerCase() === leaf(h.datafile)) &&
    files.some(f => f.name.toLowerCase() === stem + ".eeg") &&
    files.some(f => f.name.toLowerCase() === stem + ".vmrk");
  const data = companion(files, renamed ? stem + ".eeg" : h.datafile);
  const [Vector, read] =
    {
      INT_16: [Int16Array, "getInt16"],
      UINT_16: [Uint16Array, "getUint16"],
      INT_32: [Int32Array, "getInt32"],
      IEEE_FLOAT_32: [Float32Array, "getFloat32"],
    }[h.binaryformat] || [];
  if (
    h.dataformat !== "BINARY" ||
    !Vector ||
    !["MULTIPLEXED", "VECTORIZED"].includes(h.dataorientation)
  )
    throw Error(
      "仅支持连续二进制 BrainVision INT_16 / UINT_16 / INT_32 / IEEE_FLOAT_32。",
    );
  const bytes = Vector.BYTES_PER_ELEMENT;
  const little = h.usebigendianorder?.toUpperCase() !== "YES";
  const nativeLittle = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  const total = data.size / (size * bytes);
  if (!Number.isSafeInteger(total) || total < 1 ||
      (h.datapoints !== undefined && Number(h.datapoints) !== total))
    throw Error("EEG 文件长度与通道数或采样格式不符，请检查配套文件是否完整。");
  const capacity = Math.min(limits.samples, Math.floor(limits.values / size));
  // Leave memory for the previous segment, the worker copy and clean output.
  const count = total > capacity ? Math.ceil(total / (capacity / 2)) : 1;
  const whole = part === "all";
  if (!whole && (!Number.isInteger(part) || part < 1 || part > count))
    throw Error("所选片段超出记录范围。");
  const segment = !whole && count > 1 ? { number: part, count, total } : undefined;
  const start = segment ? segmentBoundary(segment, part - 1, fs) : 0;
  const end = segment ? segmentBoundary(segment, part, fs) : total;
  const n = end - start;
  const channels = allocate(size, n, fs, whole);
  const names = [],
    units = [],
    gains = [],
    notes = [],
    events = [],
    refs = new Set();
  for (let i = 1; i <= size; i++) {
    const [name, ref, gain, u] =
      h["ch" + i]?.split(",").map((s) => s.trim().replace(/\\1/g, ",")) || [];
    if (!name || !Number.isFinite(Number(gain || 1)) || Number(gain || 1) <= 0)
      throw Error("Ch" + i + " 通道定义或分辨率无效。");
    names.push(name);
    gains.push(Number(gain || 1));
    units.push(u || "");
    if (ref) refs.add(ref);
  }
  if (refs.size)
    notes.push("原参考导联 " + [...refs].join("、") + "，未重参考。");
  let pairingWarning;
  if (h.markerfile) {
    const marker = companion(files, renamed ? stem + ".vmrk" : h.markerfile);
    const markers = await ini(marker);
    const ref = s => s.replace(/\\/g, "/").replace(/^(\.\/)+/, "").toLowerCase();
    if (markers.datafile && ref(markers.datafile) !== ref(h.datafile))
      throw Error("标记文件与头文件引用了不同的 EEG 数据文件，请核对文件名及路径。");
    const oldPair = ref(h.markerfile).slice(0,-5) === ref(h.datafile).slice(0,-4);
    if (!markers.datafile || (renamed && !oldPair)) {
      pairingWarning = (!markers.datafile ? "标记文件缺少 DataFile。" : "原数据与标记文件名不同，无法确定重命名关系。") +
        "请核对 " + file.name + "、" + data.name + "、" + marker.name + " 是否来自同一次采集。";
      notes.push(pairingWarning);
    } else if (renamed) {
      notes.push("同名三件套与原引用一致，按重命名记录读取。请核对受试者与采集编号。");
    }
    let clipped = 0;
    for (const [key, v] of Object.entries(markers)) {
      if (!/^mk\d+$/.test(key)) continue;
      const [kind, text = "", at, length] = v.split(",");
      const type = kind.replace(/\\1/g, ",");
      const description = text.replace(/\\1/g, ",");
      if (type === "New Segment" && Number(at) !== 1)
        throw Error("发现多个 BrainVision 片段，请分别导入。");
      const sample = Number(at) - 1;
      if (!Number.isSafeInteger(sample) || sample < 0)
        throw Error("BrainVision 标记位置无效。");
      const span = Number(length || 0);
      if (!Number.isSafeInteger(span) || span < 0)
        throw Error("BrainVision 标记时长无效。");
      if (sample >= total || span > total - sample)
        throw Error(key + " 标记起点或结束超出 EEG 记录范围（共 " + total + " 个采样点）。");
      // Keep overlapping intervals and assign boundary points to just one segment.
      if (
        segment &&
        (sample >= end || (sample < start && sample + span <= start))
      )
        continue;
      const first = Math.max(sample, start);
      const last = segment ? Math.min(end, sample + span) : sample + span;
      addEvent(
        events,
        (first - start) / fs,
        description,
        type,
        (last - first) / fs,
      );
      // Original zero-based coordinates, even when the displayed interval is cropped.
      Object.assign(events.at(-1), {
        sourceSample: sample,
        sourceSamples: span,
        sourceOnset: sample / fs,
        sourceDuration: span / fs,
        triggerCode: description.match(/^\s*[SRO]?\s*(\d+)\s*$/i)?.[1] ?? null,
      });
      if (first !== sample || last !== sample + span) clipped++;
    }
    if (clipped)
      notes.push(
        clipped + " 个跨段事件仅显示本段内的部分，原始起点和时长见检查报告。",
      );
  } else notes.push("头文件未声明标记文件。");
  const multiplexed = h.dataorientation === "MULTIPLEXED";
  const width = multiplexed ? size : 1;
  const chunk = Math.floor((4 * 1024 ** 2) / (bytes * width)) * width;
  // MULTIPLEXED stores one frame per sample, VECTORIZED one block per channel.
  for (let block = 0; block < (multiplexed ? 1 : size); block++) {
    const base = block * total + start * width;
    for (let first = 0; first < n * width; first += chunk) {
      const stop = Math.min(first + chunk, n * width);
      const slice = data.slice((base + first) * bytes, (base + stop) * bytes);
      const buffer = await slice.arrayBuffer();
      const values = new Vector(buffer);
      if (values.length !== stop - first) throw Error("EEG 文件读取不完整。");
      if (little !== nativeLittle) {
        const view = new DataView(buffer);
        for (let j = 0; j < values.length; j++)
          values[j] = view[read](j * bytes, little);
      }
      for (let ch = 0; ch < width; ch++) {
        const out = channels[block + ch],
          gain = gains[block + ch];
        let row = first / width;
        for (let j = ch; j < values.length; j += width)
          out[row++] = values[j] * gain;
      }
    }
  }
  return {
    fs,
    names,
    units,
    channels,
    notes,
    events,
    pairingWarning,
    format: "BrainVision",
    origin: start / fs,
    wholeRecording: whole && count > 1 ? { total, count } : undefined,
    segment,
  };
}
