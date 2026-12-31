import { allocate, addEvent, limits, inferType } from "./quality.js";
import { companion } from "./biomedical.js";

// MAT level 5. Numeric arrays are views until the selected signal is copied.
// Limit decompression before materializing a miCOMPRESSED element.
async function inflate(bytes, budget) {
  if (typeof DecompressionStream === "undefined")
    throw Error("请用新版浏览器打开压缩 MAT 文件。");
  const stream = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream("deflate"));
  const parts = [];
  let n = 0;
  for await (const part of stream) {
    n += part.byteLength;
    if (n > budget) throw Error("MAT 解压后超过 256 MiB，请分段。");
    parts.push(part);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}
const utf = new TextDecoder();
const formats = {
  1: [1, "getInt8"],
  2: [1, "getUint8"],
  3: [2, "getInt16"],
  4: [2, "getUint16"],
  5: [4, "getInt32"],
  6: [4, "getUint32"],
  7: [4, "getFloat32"],
  9: [8, "getFloat64"],
  12: [8, "getBigInt64"],
  13: [8, "getBigUint64"],
};
function reader(bytes, le) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  return {
    more: () => pos + 8 <= v.byteLength,
    next() {
      const first = v.getUint32(pos, le),
        small = first > 65535;
      const type = small ? v.getUint16(pos, le) : first;
      const n = small ? v.getUint16(pos + 2, le) : v.getUint32(pos + 4, le);
      const start = pos + (small ? 4 : 8);
      if (start + n > bytes.length || (small && n > 4))
        throw Error("MAT 数据块截断。");
      pos = small
        ? pos + 8
        : type === 15
          ? start + n
          : start + Math.ceil(n / 8) * 8;
      const data = bytes.subarray(start, start + n);
      return {
        type,
        data,
        value(i = 0) {
          const spec = formats[type];
          if (!spec || i < 0 || (i + 1) * spec[0] > n)
            throw Error("MAT 数值类型或长度不匹配。");
          return Number(v[spec[1]](start + i * spec[0], le));
        },
      };
    },
  };
}
function matrix(tag, le, depth = 0) {
  if (depth > 14 || tag.type !== 14) throw Error("不支持的 MAT 嵌套结构。");
  const r = reader(tag.data, le);
  if (!r.more()) return { name: "", value: null };
  const flags = r.next().value(),
    cls = flags & 255,
    dim = r.next();
  const dims = Array.from({ length: dim.data.length / 4 }, (_, i) =>
    dim.value(i),
  );
  const count = dims.reduce((a, b) => a * b, 1);
  const name = utf.decode(r.next().data);
  let value = null;
  if (!Number.isSafeInteger(count) || count < 0 || count > limits.values)
    throw Error("MAT 变量过大或维度无效。");
  if (!count || flags & 0x800) return { name, value };
  if (cls === 1 || cls === 2) {
    if (count > limits.events) throw Error("MAT 结构体过大。");
    if (cls === 1) {
      value = Array.from(
        { length: count },
        () => matrix(r.next(), le, depth + 1).value,
      );
    } else {
      const step = r.next().value(),
        keys = r.next().data;
      if (step < 1 || keys.length % step || keys.length / step > 2048)
        throw Error("MAT 字段表无效。");
      const fields = [];
      for (let i = 0; i < keys.length; i += step)
        fields.push(utf.decode(keys.subarray(i, i + step)).split("\0")[0]);
      value = Array.from({ length: count }, () => {
        const item = Object.create(null);
        for (const key of fields) {
          const child = r.next();
          if (
            [
              "EEG",
              "data",
              "srate",
              "fs",
              "Fs",
              "nbchan",
              "pnts",
              "trials",
              "chanlocs",
              "labels",
              "event",
              "latency",
              "type",
              "duration",
              "units",
              "unit",
              "ch_names",
              "ref",
            ].includes(key)
          )
            item[key] = matrix(child, le, depth + 1).value;
        }
        return item;
      });
    }
    if (count === 1) value = value[0];
  } else if (cls === 4) {
    const text = r.next();
    value = new TextDecoder(
      [3, 4, 17].includes(text.type) ? (le ? "utf-16le" : "utf-16be") : "utf-8",
    )
      .decode(text.data)
      .replace(/\0/g, "")
      .trim();
  } else if (cls >= 6 && cls <= 15) {
    const data = r.next();
    if (formats[data.type]?.[0] * count !== data.data.length)
      throw Error("MAT 矩阵长度错误。");
    value = count === 1 ? data.value() : { dims, get: data.value };
  }
  return { name, value };
}

export async function readMAT(file, files) {
  const raw = new Uint8Array(await file.arrayBuffer());
  if (utf.decode(raw.slice(0, 40)).includes("7.3"))
    throw Error("MAT v7.3 / HDF5 暂不支持，请另存为 MATLAB -v7 或连续 EDF+。");
  const endian = utf.decode(raw.subarray(126, 128));
  if (!["IM", "MI"].includes(endian))
    throw Error("请选择 MAT v5–v7.2 格式的连续记录。");
  const le = endian === "IM",
    r = reader(raw.subarray(128), le),
    root = Object.create(null);
  let budget = limits.bytes;
  while (r.more()) {
    let tag = r.next();
    if (tag.type === 15) {
      const data = await inflate(tag.data, budget);
      budget -= data.length;
      tag = reader(data, le).next();
    }
    const { name, value } = matrix(tag, le);
    root[name] = value;
  }
  const e = root.EEG?.data !== undefined ? root.EEG : root;
  const eeglab = /\.set$/i.test(file.name) || (!!e.chanlocs && !!e.pnts);
  const fs = Number(e.srate ?? e.fs ?? e.Fs),
    data = e.data ?? e.EEG;
  const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
  const loc = arr(e.chanlocs),
    labels = arr(e.ch_names ?? e.labels);
  if (!data || !fs)
    throw Error("MAT 需要 data（通道 × 采样点）和 srate 或 fs。");
  if ((e.trials ?? 1) !== 1 || data.dims?.slice(2).some((n) => n !== 1))
    throw Error("仅支持连续数据，请先拆分分段试次。");
  const size = Number(e.nbchan ?? data.dims?.[0]),
    n = Number(e.pnts ?? data.dims?.[1]);
  if (
    (data.dims && (data.dims[0] !== size || data.dims[1] !== n)) ||
    (loc.length && loc.length !== size) ||
    (labels.length && labels.length !== size)
  )
    throw Error("MAT 维度与通道信息不一致。");
  const channels = allocate(size, n, fs),
    events = [],
    names = [],
    units = [],
    types = [];
  const notes = [];
  if (eeglab) notes.push("使用 EEGLAB 连续记录约定，未注明的电压按 μV 读取。");
  if (typeof e.ref === "string") notes.push("原参考 " + e.ref + "，未重参考。");
  for (let i = 0; i < size; i++) {
    names.push(String(loc[i]?.labels ?? labels[i] ?? "Ch" + (i + 1)));
    const kind = String(loc[i]?.type || "").toUpperCase();
    types.push(
      ["EOG", "ECG", "EMG", "RESP", "STIM", "AUX"].includes(kind) ? kind : null,
    );
    units.push(
      loc[i]?.units ||
        loc[i]?.unit ||
        (Array.isArray(e.units) ? e.units[i] : e.units) ||
        e.unit ||
        (eeglab && (types[i] || inferType(names[i])) !== "RESP" ? "μV" : ""),
    );
  }
  if (typeof data === "string") {
    const f = companion(files, data);
    if (!/\.fdt$/i.test(f.name) || f.size !== n * size * 4)
      throw Error("请检查 .fdt 文件名和采样点总数。");
    const chunk = Math.ceil(1048576 / size);
    for (let first = 0; first < n; first += chunk) {
      const view = new DataView(
        await f
          .slice(first * size * 4, (first + chunk) * size * 4)
          .arrayBuffer(),
      );
      for (let j = 0; j < view.byteLength / 4; j++)
        channels[j % size][first + Math.floor(j / size)] = view.getFloat32(
          j * 4,
          true,
        );
    }
  } else {
    if (!data.get) throw Error("MAT 数据必须是实数矩阵。");
    for (let i = 0; i < size; i++)
      for (let j = 0; j < n; j++) channels[i][j] = data.get(j * size + i);
  }
  for (const mark of arr(e.event)) {
    if (String(mark.type).toLowerCase() === "boundary")
      throw Error("EEGLAB 存在断点，请按连续片段导入。");
    addEvent(
      events,
      (Number(mark.latency) - 1) / fs,
      mark.type ?? "Event",
      "MAT",
      Number(mark.duration ?? 0) / fs,
    );
  }
  return {
    fs,
    channels,
    events,
    types,
    units,
    names,
    notes,
    format: eeglab ? "EEGLAB" : "MAT",
  };
}
