import { allocate, addEvent, limits, inferType } from "./quality.js";
const utf = new TextDecoder();
function text(v, pos, n) {
  return utf
    .decode(new Uint8Array(v.buffer, pos, n))
    .split("\0")[0]
    .trim();
}

// Sequential, single-file, continuous FIFF raw. Tags and samples are big-endian.
export async function readFIF(file) {
  const v = new DataView(await file.arrayBuffer());
  if (v.getInt32(0) !== 100) throw Error("不是未压缩的 FIFF 文件。");
  const names = [],
    types = [],
    units = [],
    gains = [],
    buffers = [],
    stack = [],
    events = [];
  let fs,
    count,
    first = 0,
    total = 0,
    p = 0,
    raw = 0,
    onsets = [],
    ends = [],
    labels = [];
  while (p < v.byteLength) {
    const kind = v.getInt32(p),
      type = v.getInt32(p + 4),
      len = v.getInt32(p + 8),
      next = v.getInt32(p + 12);
    p += 16;
    const block = stack.at(-1);
    if (len < 0 || p + len > v.byteLength) throw Error("FIFF 数据块截断。");
    if (kind === 104) {
      const id = v.getInt32(p);
      stack.push(id);
      if (id === 102 || id === 112) raw++;
      if (id === 118) throw Error("暂不支持拆分的 FIF 文件。");
    } else if (kind === 105) {
      if (stack.pop() !== v.getInt32(p)) throw Error("FIFF 块结构不完整。");
    } else if (block === 101) {
      if (kind === 200) count = v.getInt32(p);
      if (kind === 201) fs = type === 5 ? v.getFloat64(p) : v.getFloat32(p);
      if (kind === 203) {
        if (len !== 96) throw Error("不支持的 FIFF 通道结构。");
        const name = text(v, p + 80, 16),
          k = v.getInt32(p + 8);
        const role = {
          2: "EEG",
          3: "STIM",
          202: "EOG",
          302: "EMG",
          402: "ECG",
          502: "AUX",
        }[k];
        if (!role)
          throw Error(
            "仅支持电生理 FIF，含 MEG 或非电生理通道时请先导出 EEG。",
          );
        const gain = v.getFloat32(p + 12) * v.getFloat32(p + 16);
        if (!gain || !Number.isFinite(gain)) throw Error("FIFF 校准系数无效。");
        gains.push(gain);
        names.push(name);
        types.push(role);
        units.push(v.getInt32(p + 72) === 107 ? "V" : "");
      }
    } else if (block === 102 || block === 112) {
      if (kind === 208) first = v.getInt32(p);
      if (kind === 301 || kind === 303)
        throw Error("FIF 含采样空隙，请先分段。");
      if (kind === 300) {
        const [bytes, method] =
          {
            2: [2, "getInt16"],
            16: [2, "getInt16"],
            3: [4, "getInt32"],
            4: [4, "getFloat32"],
            5: [8, "getFloat64"],
          }[type] || [];
        if (!bytes || !count || !len || len % (bytes * count))
          throw Error("不支持的 FIFF 缓冲区。");
        buffers.push({ p, method, bytes, len });
        total += len / bytes / count;
      }
    } else if (block === 3810) {
      if (kind === 206)
        labels = text(v, p, len)
          .split(":")
          .map((s) => s.replaceAll("{COLON}", ":"));
      if (kind === 3568 || kind === 3569) {
        const values = Array.from({ length: len / 4 }, (_, j) =>
          v.getFloat32(p + j * 4),
        );
        if (kind === 3568) onsets = values;
        else ends = values;
      }
    }
    p += len;
    if (next === -1) break;
    if (next !== 0) {
      if (next < p || next >= v.byteLength) throw Error("无效的 FIFF 指针。");
      p = next;
    }
  }
  if (raw !== 1 || names.length !== count || !total || stack.length)
    throw Error("需要完整的单文件连续 Raw FIF。");
  const channels = allocate(count, total, fs);
  let j = 0;
  for (const b of buffers)
    for (let i = b.p; i < b.p + b.len; i += b.bytes * count, j++) {
      for (let ch = 0; ch < count; ch++)
        channels[ch][j] = v[b.method](i + ch * b.bytes) * gains[ch];
    }
  onsets.forEach((t, i) =>
    addEvent(
      events,
      t - first / fs,
      labels[i] || "Annotation",
      "FIF",
      (ends[i] ?? t) - t,
    ),
  );
  return {
    fs,
    names,
    types,
    units,
    channels,
    events,
    format: "FIF",
    origin: first / fs,
  };
}

export async function readCNT(file) {
  const v = new DataView(await file.arrayBuffer());
  if (!/^Version/i.test(text(v, 0, 12)))
    throw Error("仅支持 Neuroscan 连续 CNT，其他厂商请导出 EDF+。");
  const count = v.getUint16(370, true),
    fs = v.getUint16(376, true),
    n = v.getUint32(864, true),
    end = v.getUint32(886, true);
  const start = 900 + 75 * count,
    bytes = (end - start) / count / n,
    offset = v.getInt32(894, true);
  const block = offset > 1 ? offset / bytes : 1;
  if (
    ![2, 4].includes(bytes) ||
    !Number.isInteger(block) ||
    n % block ||
    end + 9 > v.byteLength
  )
    throw Error("CNT 样本数、事件偏移或通道块长度无效。");
  const channels = allocate(count, n, fs),
    names = [],
    events = [];
  for (let ch = 0; ch < count; ch++) {
    const h = 900 + 75 * ch,
      baseline = v.getInt16(h + 47, true);
    const gain =
      (v.getFloat32(h + 59, true) * v.getFloat32(h + 71, true)) / 204.8;
    if (!gain || !Number.isFinite(gain))
      throw Error("CNT 缺少有效的通道标定。");
    names.push(text(v, h, 10));
    for (let i = 0; i < n; i++) {
      const p =
        start +
        ((Math.floor(i / block) * count + ch) * block + (i % block)) * bytes;
      channels[ch][i] =
        ((bytes === 2 ? v.getInt16(p, true) : v.getInt32(p, true)) - baseline) *
        gain;
    }
  }
  const kind = v.getUint8(end),
    length = v.getUint32(end + 1, true),
    stride = kind === 1 ? 8 : 19;
  if (
    ![1, 2, 3].includes(kind) ||
    length % stride ||
    end + 9 + length > v.byteLength
  )
    throw Error("CNT 事件表损坏。");
  for (let p = end + 9; p < end + 9 + length; p += stride) {
    const at = v.getUint32(p + 4, true) * (kind === 3 ? count * bytes : 1);
    addEvent(
      events,
      (at - start) / bytes / count / fs,
      v.getUint16(p, true),
      "CNT",
    );
  }
  return {
    names,
    fs,
    channels,
    events,
    units: names.map(() => "μV"),
    format: "Neuroscan CNT",
  };
}

// XDF streams are interleaved. Index the chunks first to bound allocation.
// Do not merge asynchronous streams into EEG channels or silently dejitter them.
export async function readXDF(file) {
  const v = new DataView(await file.arrayBuffer());
  if (text(v, 0, 4) !== "XDF:") throw Error("XDF 文件头无效。");
  const streams = new Map();
  let p = 4;
  function length() {
    const bytes = v.getUint8(p++);
    if (![1, 4, 8].includes(bytes)) throw Error("无效的 XDF 长度。");
    const n =
      bytes === 1
        ? v.getUint8(p)
        : bytes === 4
          ? v.getUint32(p, true)
          : Number(v.getBigUint64(p, true));
    p += bytes;
    if (!Number.isSafeInteger(n)) throw Error("XDF 数据块过大。");
    return n;
  }
  function field(xml, key) {
    return (
      xml.match(new RegExp("<" + key + ">([^<]*)</" + key + ">", "i"))?.[1] ||
      ""
    )
      .trim()
      .replaceAll("&amp;", "&");
  }
  while (p < v.byteLength) {
    const size = length(),
      end = p + size,
      tag = v.getUint16(p, true);
    p += 2;
    if (size < 2 || end > v.byteLength) throw Error("XDF 数据块截断。");
    if ([2, 3, 4].includes(tag)) {
      const id = v.getUint32(p, true);
      p += 4;
      if (tag === 2) {
        const xml = text(v, p, end - p),
          count = Number(field(xml, "channel_count"));
        if (
          streams.has(id) ||
          !Number.isInteger(count) ||
          count < 1 ||
          count > limits.channels
        )
          throw Error("XDF 流定义无效。");
        streams.set(id, {
          count,
          xml,
          fs: Number(field(xml, "nominal_srate")),
          type: field(xml, "type"),
          fmt: field(xml, "channel_format"),
          blocks: [],
          offsets: [],
          n: 0,
        });
      } else {
        const s = streams.get(id);
        if (!s) throw Error("缺少 XDF 流头。");
        if (tag === 3) {
          const n = length();
          s.n += n;
          s.blocks.push({ n, p, end });
        } else s.offsets.push(v.getFloat64(p + 8, true));
      }
    }
    if (p > end) throw Error("XDF 记录越界。");
    p = end;
  }
  const all = [...streams.values()],
    signals = all.filter((s) => /^eeg$/i.test(s.type));
  if (signals.length !== 1) throw Error("请选择仅含一个 EEG 流的 XDF。");
  const eeg = signals[0],
    { fs, count, n } = eeg;
  const channels = allocate(count, n, fs),
    names = [],
    units = [],
    types = [],
    events = [];
  const descriptors = [
    ...eeg.xml.matchAll(/<channel>([\s\S]*?)<\/channel>/gi),
  ].map((m) => m[1]);
  for (let i = 0; i < count; i++) {
    const d = descriptors[i] || "",
      name = field(d, "label") || "Ch" + (i + 1);
    names.push(name);
    units.push(field(d, "unit"));
    types.push(
      inferType(field(d, "type") || name) === "EEG"
        ? inferType(name)
        : inferType(field(d, "type")),
    );
  }
  const notes = [
    "按标称频率读取，不做时钟漂移拟合。标记按各流时钟偏移中位数对齐，请核对同步。",
  ];
  let origin;
  for (const s of [eeg, ...all.filter((a) => a !== eeg)]) {
    if (s !== eeg && !/^(markers?|events?|triggers?)$/i.test(s.type)) {
      notes.push("已忽略独立的 " + s.type + " 流。");
      continue;
    }
    const [bytes, method] =
      {
        float32: [4, "getFloat32"],
        double64: [8, "getFloat64"],
        int8: [1, "getInt8"],
        int16: [2, "getInt16"],
        int32: [4, "getInt32"],
        int64: [8, "getBigInt64"],
      }[s.fmt] || [];
    if (!bytes && (s === eeg || s.fmt !== "string"))
      throw Error("不支持此 XDF 流的编码。");
    const offsets = s.offsets.sort((a, b) => a - b);
    if (offsets.length && offsets.at(-1) - offsets[0] > 0.01)
      throw Error("XDF 时钟不稳定，请先同步时钟。");
    const delta = offsets[Math.floor(offsets.length / 2)] ?? 0;
    let time,
      j = 0;
    for (const block of s.blocks) {
      p = block.p;
      for (let i = 0; i < block.n; i++, j++) {
        const stamp = v.getUint8(p++);
        if (stamp === 8) {
          time = v.getFloat64(p, true) + delta;
          p += 8;
        } else if (stamp === 0 && time != null && s.fs > 0) time += 1 / s.fs;
        else throw Error("XDF 缺少有效时间戳。");
        if (!Number.isFinite(time)) throw Error("XDF 时间无效。");
        if (s === eeg) {
          origin ??= time;
          if (Math.abs((time - origin) * fs - j) > 0.25)
            throw Error("XDF 时间抖动或缺帧超过 ¼ 采样间隔，请先校正。");
        }
        for (let ch = 0; ch < s.count; ch++) {
          let value;
          if (bytes) {
            value = Number(v[method](p, true));
            p += bytes;
          } else {
            const len = length();
            value = text(v, p, len);
            p += len;
          }
          if (s === eeg) channels[ch][j] = value;
          else addEvent(events, time - origin, value, s.type);
        }
      }
      if (p !== block.end) throw Error("XDF 样本和块长度不匹配。");
    }
  }
  return {
    fs,
    names,
    units,
    types,
    channels,
    events,
    origin,
    notes,
    format: "XDF",
  };
}
