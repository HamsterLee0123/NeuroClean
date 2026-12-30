import { inferType } from "./quality.js";

// A new, de-identified continuous EDF+ file. The header uses export time.
// Never pad a final record, drop events or truncate a channel name.
const enc = new TextEncoder();
const decimal = (x) => Number(x.toFixed(7)).toString();
const stamp = (x) => "+" + decimal(x);
function header(d, labels, scales, records, samples, annotationBytes) {
  const width = labels.length + 1;
  const pad = (str, len) => {
    if (String(str).length > len) throw Error("EDF+ 字段超长，请改用 CSV。");
    return String(str).padEnd(len);
  };
  const col = (values, len) => values.map((v) => pad(v, len)).join("");
  const fixed = (value, len) => pad(value, len).repeat(width);
  const now = new Date(),
    digits = (n) => String(n).padStart(2, "0");
  const date = [now.getDate(), now.getMonth() + 1, now.getFullYear() % 100]
    .map(digits)
    .join(".");
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map(digits)
    .join(".");
  const intro =
    pad(0, 8) +
    pad("X X X X", 80) +
    pad("Startdate X X X NeuroClean", 80) +
    date +
    time +
    pad(256 * (width + 1), 8) +
    pad("EDF+C", 44) +
    pad(records, 8) +
    pad(decimal(samples / d.fs), 8) +
    pad(width, 4);
  const columns =
    col([...labels, "EDF Annotations"], 16) +
    fixed("", 80) +
    col([...d.types.map((t) => (t === "STIM" ? "" : "uV")), ""], 8) +
    col([...scales.map((s) => s.min), -1], 8) +
    col([...scales.map((s) => s.max), 1], 8) +
    fixed(-32768, 8) +
    fixed(32767, 8) +
    fixed("", 80) +
    col([...labels.map(() => samples), annotationBytes / 2], 8) +
    fixed("", 32);
  return enc.encode(intro + columns);
}
export async function exportEDF(d, signals) {
  const n = signals[0].length,
    fs = d.fs;
  if (d.channelProfile) d = {...d, types:d.channelProfile.map(r=>r.type)};
  const labels = d.names.map((name, i) => {
    let label = inferType(name) === d.types[i] ? name : d.types[i] + " " + name;
    if (
      !/^[\x20-\x7e]{1,16}$/.test(label) ||
      inferType(label) !== d.types[i] ||
      /^(EDF|BDF) Annotations$/i.test(label)
    )
      throw Error("EDF+ 通道名及类型须能用 16 个英文字符表示，请改用 CSV。");
    return label;
  });
  if (new Set(labels).size !== labels.length)
    throw Error("EDF+ 通道标签冲突，请改用 CSV。");
  const scales = signals.map((c, i) => {
    if (d.types[i] === "STIM") {
      if (
        d.triggerLabels?.[i] ||
        c.some((x) => !Number.isInteger(x) || x < -32768 || x > 32767)
      )
        throw Error("触发码不适合 16 位 EDF+，请导出 CSV 和事件表。");
      return { min: -32768, max: 32767 };
    }
    if (d.units[i] !== "μV") throw Error("含非电压辅助信号，请改用 CSV。");
    let peak = 1;
    for (const v of c) peak = Math.max(peak, Math.ceil(Math.abs(v) * 1.01));
    return { min: -peak, max: peak };
  });
  let samples = Math.min(n, Math.floor(fs), Math.floor(30300 / labels.length));
  while (
    samples > 0 &&
    (n % samples ||
      decimal(samples / fs).length > 8 ||
      Math.abs(Number(decimal(samples / fs)) * fs - samples) > 1e-8)
  )
    samples--;
  if (!samples || n / samples > 100000)
    throw Error("无法用 EDF+ 精确表示当前采样率或时长，请改用 CSV。");
  const rows = n / samples;
  const annotations = Array.from(
    { length: rows },
    (_, i) => stamp((i * samples) / fs) + "\x14\x14\0",
  );
  for (const e of d.events) {
    // The original status channels already carry trigger runs.
    if (d.types[d.names.indexOf(e.source)] === "STIM" && e.trigger) continue;
    const label = d.format === "BrainVision" && e.source ? e.source + "/" + e.label : e.label;
    if (e.onset < 0 || e.onset >= n / fs || /[\0\x14\x15]/.test(label))
      throw Error("事件超出 EDF+ 时间范围或包含控制符，请另存事件表。");
    const index = Math.floor((e.onset * fs) / samples);
    annotations[index] +=
      stamp(e.onset) +
      (e.duration ? "\x15" + decimal(e.duration) : "") +
      "\x14" +
      label +
      "\x14\0";
  }
  const encoded = annotations.map((s) => enc.encode(s));
  const width =
    2 * Math.ceil(encoded.reduce((m, x) => Math.max(m, x.length), 64) / 2);
  const stride = 2 * samples * labels.length + width;
  if (stride > 61440 || rows * stride > 256 * 1024 ** 2)
    throw Error("EDF+ 单条记录过大，请改用 CSV。");
  const parts = [header(d, labels, scales, rows, samples, width)];
  const step = Math.floor(4194304 / stride);
  for (let base = 0; base < rows; base += step) {
    const last = Math.min(rows, base + step),
      v = new DataView(new ArrayBuffer(stride * (last - base)));
    let pos = 0;
    for (let r = base; r < last; r++) {
      for (let ch = 0; ch < signals.length; ch++) {
        const { min, max } = scales[ch],
          gain = 65535 / (max - min),
          c = signals[ch];
        for (let i = r * samples; i < (r + 1) * samples; i++) {
          v.setInt16(pos, Math.round((c[i] - min) * gain) - 32768, true);
          pos += 2;
        }
      }
      new Uint8Array(v.buffer, pos, width).set(encoded[r]);
      pos += width;
    }
    parts.push(v.buffer);
    await new Promise((r) => setTimeout(r, 0));
  }
  return new Blob(parts, { type: "application/octet-stream" });
}
