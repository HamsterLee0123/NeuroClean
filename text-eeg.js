import { limits, inferType, unitName } from "./quality.js";

async function* lines(file) {
  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
  let tail = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const rows = (tail + value).split(/\r?\n/);
      tail = rows.pop();
      if (tail.length > 1048576)
        throw Error("无法识别文本行，请检查编码和分隔符。");
      yield* rows;
    }
    if (tail) yield tail;
  } finally {
    await reader.cancel();
  }
}
export function split(row, sep) {
  if (!row.includes('"')) return row.split(sep).map((v) => v.trim());
  const out = [];
  let cell = "",
    quote = false;
  for (let i = 0; i < row.length; i++) {
    const c = row[i];
    if (c === '"') {
      if (quote && row[i + 1] === '"') {
        cell += c;
        i++;
      } else quote = !quote;
    } else if (!quote && c === sep) {
      out.push(cell.trim());
      cell = "";
    } else cell += c;
  }
  if (quote) throw Error("引号不匹配。");
  return [...out, cell.trim()];
}

export async function readText(file, options) {
  let row = 0,
    n = 0,
    headers,
    sep,
    indices,
    names,
    types,
    units,
    timed = false,
    first = 0,
    prev,
    step,
    scale = 1;
  let rate = 0,
    open = false,
    manualRate = false,
    missing = 0,
    badRow,
    sampleIndex = -1,
    prevIndex;
  const blocks = [],
    labels = [],
    notes = [];
  const block = 8192;
  let textEvents = 0;
  for await (let line of lines(file)) {
    row++;
    if (!line.trim()) continue;
    if (!line.includes("\t")) line = line.trim();
    if (!headers) {
      if (/^[%#]/.test(line)) {
        if (/openbci/i.test(line)) open = true;
        const r = line.match(
          /(?:sample rate|sampling rate|srate|fs)\s*[:=]\s*([\d.]+)/i,
        );
        if (r) rate = Number(r[1]);
        continue;
      }
      sep = line.includes("\t")
        ? "\t"
        : line.includes(";")
          ? ";"
          : line.includes(",")
            ? ","
            : /\s+/;
      if (sep instanceof RegExp && /^\S+\s+[\[(][µμum]?v[\])]$/i.test(line))
        sep = ",";
      headers = split(line, sep);
      if (headers.every((h) => Number.isFinite(Number(h))))
        throw Error("首行需要通道名，例如 time_s,Fp1,Fp2。");
      open =
        open ||
        (/^sample index$/i.test(headers[0]) &&
          headers.some((h) => /^exg channel/i.test(h)));
      timed =
        /^(time(stamp)?|seconds?|t|时间)([ _(\[]*(m?s|秒|毫秒)[)\]]?)?$/i.test(
          headers[0],
        );
      if (timed)
        scale =
          options.time === "ms" ||
          (!options.time && /ms|毫秒/i.test(headers[0]))
            ? 0.001
            : 1;
      if (open) {
        sampleIndex = headers.findIndex((h) => /^sample index$/i.test(h));
        notes.push(
          "OpenBCI EXG 按 μV 读取。按设备采样率排列，时间戳和样本序号不作为信号。",
        );
      }
      indices = headers
        .map((_, i) => i)
        .filter(
          (i) =>
            !(timed && i === 0) &&
            !(open && /^(sample index|timestamp)/i.test(headers[i])),
        );
      if (!indices.length || indices.length > limits.channels)
        throw Error("请选择 1–256 个有效通道。");
      names = [];
      units = [];
      types = [];
      for (const i of indices) {
        const label = headers[i],
          m = label.match(/\s*(?:[\[(]|\s|_)([μµum]?V)[\])]?\s*$/i);
        const name = m ? label.slice(0, m.index).trim() : label;
        const exg = open && /^exg channel/i.test(name);
        const type = exg ? "EEG" : inferType(name);
        names.push(name);
        types.push(open && !exg && type === "EEG" ? "AUX" : type);
        const respUnit = type === "RESP" && label.match(/\[([^\]]+)\]$/);
        units.push(m ? unitName(m[1]) : exg ? "μV" : respUnit ? respUnit[1].trim() : "");
      }
      manualRate = !timed && !rate;
      if (manualRate && !Number(options.fs))
        throw Error("没有时间列，请填写设备采样率。");
      continue;
    }
    const cells = split(line, sep);
    if (cells.length !== headers.length)
      throw Error(
        "第 " + row + " 行列数不一致，应为 " + headers.length + " 列。",
      );
    if (n >= limits.samples || (n + 1) * indices.length > limits.values)
      throw Error("超过 3200 万个采样值或单通道 400 万点，请分段。");
    if (timed) {
      const time = cells[0] ? Number(cells[0]) * scale : NaN;
      if (!Number.isFinite(time)) throw Error("第 " + row + " 行时间无效。");
      if (n === 0) first = time;
      else {
        const delta = time - prev;
        if (n === 1) step = delta;
        if (delta <= 0 || Math.abs(delta - step) > Math.max(1e-7, 0.025 * step))
          throw Error(
            "第 " + row + " 行时间不连续或采样间隔不均匀，请先核对缺帧。",
          );
      }
      prev = time;
    }
    if (sampleIndex >= 0) {
      const x = Number(cells[sampleIndex]);
      if (
        !cells[sampleIndex] ||
        !Number.isInteger(x) ||
        (n && x !== prevIndex + 1 && !(prevIndex === 255 && x === 0))
      )
        throw Error("第 " + row + " 行 OpenBCI 样本序号不连续，请检查丢包。");
      prevIndex = x;
    }
    if (!(n % block)) blocks.push(indices.map(() => new Float32Array(block)));
    const data = blocks.at(-1);
    for (let j = 0; j < indices.length; j++) {
      const s = cells[indices[j]];
      let v = Number(s);
      if (types[j] === "STIM" && !Number.isFinite(v)) {
        if (++textEvents > limits.events)
          throw Error("文本触发标记过多，请分段。");
        // Keep text triggers in a per-channel dictionary, encoded as negative
        // values outside ordinary positive trigger codes.
        labels[j] ??= {};
        v = -n - 1;
        labels[j][v] = s;
      } else if ((!s && types[j] !== "STIM") || !Number.isFinite(v)) {
        missing++;
        badRow ??= row;
      }
      if (
        types[j] === "STIM" &&
        (Math.fround(v) !== v || (v < 0 && s !== labels[j]?.[v]))
      )
        throw Error("触发码须为可精确表示的非负编码或文本。");
      data[j][n % block] = v;
    }
    n++;
  }
  if (!headers || n < 2) throw Error("文件至少需要一行通道名和两行采样数据。");
  if (missing)
    throw Error(
      "第 " +
        badRow +
        " 行起发现 " +
        missing +
        " 个缺失或无效值（" +
        ((100 * missing) / (indices.length * n)).toFixed(3) +
        "%）。请修复后载入，未自动插值。",
    );
  if (timed) {
    rate = (n - 1) / (prev - first);
    if (Math.abs(rate - Math.round(rate)) < 1e-4) rate = Math.round(rate);
    notes.push(
      "时间列按" +
        (scale === 1 ? "秒" : "毫秒") +
        "解析，起点 " +
        first +
        " s。",
    );
  }
  if (manualRate) {
    rate = Number(options.fs);

    notes.push("使用手动填写的采样率。");
  }
  const channels = names.map((_, i) => {
    const out = new Float32Array(n);
    blocks.forEach((b, k) =>
      out.set(b[i].subarray(0, Math.min(block, n - k * block)), k * block),
    );
    return out;
  });
  return {
    format: open
      ? "OpenBCI TXT"
      : sep === "\t"
        ? "TSV"
        : sep === ","
          ? "CSV"
          : "TXT",
    fs: rate,
    channels,
    names,
    types,
    units,
    notes,
    labels,
    manualRate,
    timeSelectable: timed && !/(_[m]?s|毫秒|秒)$/i.test(headers[0]),
    origin: first,
  };
}
