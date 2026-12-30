import { kinds, inferType } from "./quality.js";
import { correlation, trace } from "./joint.js";
import { electrodeLayout, scanChannel } from "./detector.js";
import { positions } from "./electrodes.js";
import { checkECG } from "./cardiac.js";

// A location can suggest a type. It cannot establish how an auxiliary jack was wired.
export function suggestions(d) {
  const layout = electrodeLayout({
    names: d.names,
    types: d.names.map(() => "EEG"),
  });
  return d.names.map((name, i) => {
    const id = layout[i]?.id;
    const standard =
      positions.has(id) || /^(IZ|NZ|O9|O10)$/.test(name.toUpperCase());
    const type = d.types[i];
    const ambiguous =
      /^(?:EEG[ _:-]*)?(?:AUX|EXG|BIP|REF|M[12]\b|A[12]\b)/i.test(name);
    const pending = ambiguous || (type === "EEG" && !standard);
    const evidence = pending
      ? "接线待核对"
      : type === "EEG"
        ? "标准电极"
        : inferType(name) === type
          ? "名称匹配"
          : "文件类型";
    return {
      name,
      type: pending ? "" : type,
      bad: false,
      ref: !pending && type === "EEG",
      evidence,
    };
  });
}

export function signalHint(d, i, rows) {
  const x = d.channels[i].subarray(0, Math.round(d.fs * 20));
  if (x.length < 2) return "";
  if (
    x.every(Number.isInteger) &&
    new Set(x).size <= 16 &&
    x.some((v) => v !== x[0])
  )
    return "离散电平，核对触发码";
  if (d.units[i] !== "μV") return "";
  const heart = checkECG(x, d.fs);
  if (!heart.reason) return "周期脉冲约 " + heart.bpm + " 次/分，核对 ECG";
  const front = rows.findIndex(
    (r) => /^FP[12Z]$/i.test(r.name) && r.type === "EEG" && !r.bad,
  );
  if (front >= 0 && x.length >= d.fs * 2) {
    const low = (y) => trace(y.subarray(0, x.length), d.fs, "blink");
    const r = correlation(low(x), low(d.channels[front]), 0, x.length);
    if (Math.abs(r) >= 0.65)
      return (
        "与 " + d.names[front] + " 低频同步 r=" + r.toFixed(2) + "，核对 EOG"
      );
  }
  if (
    d.fs >= 80 &&
    x.length >= d.fs * 8 &&
    scanChannel(x, d.fs).events.some(
      ({ emg: m }) => m?.broad && !m.peak && (m.burst || m.sustained),
    )
  )
    return "宽频高频增强，核对 EMG";
  return "";
}

export function setType(row, type) {
  if (type !== row.type) {
    row.type = type;
    row.evidence = "人工确认";
    row.bad = false;
    row.ref = type === "EEG";
  }
}

export function restoreProfile(text, names) {
  const rows = JSON.parse(text);
  if (
    !Array.isArray(rows) ||
    rows.length !== names.length ||
    rows.some(
      (r, i) =>
        r?.name !== names[i] ||
        !kinds.includes(r.type) ||
        typeof r.bad !== "boolean" ||
        typeof r.ref !== "boolean" ||
        (r.type !== "EEG" && (r.bad || r.ref)) ||
        (r.bad && r.ref),
    )
  )
    throw Error("模板无效或通道名称、顺序不一致，未应用。");
  return rows.map(({ name, type, bad, ref }) => ({
    name,
    type,
    bad,
    ref,
    evidence: "已载入模板",
  }));
}

export function profileReady(rows) {
  return (
    rows.every((r) => kinds.includes(r.type) && (!r.bad || !r.ref)) &&
    rows.some((r) => r.type === "EEG" && !r.bad)
  );
}

// Existing JS processors operate only on eligible EEG. Retain the original
// physiological type separately for reports and MNE, where bads are metadata.
export function confirmProfile(d, rows) {
  if (
    !profileReady(rows) ||
    rows.some((r, i) => d.types[i] !== r.type || r.name !== d.names[i])
  )
    throw Error("请先确认所有通道，并至少保留一路正常 EEG。");
  d.channelProfile = rows.map(({ name, type, bad, ref }) => ({
    name,
    type,
    bad,
    ref,
  }));
  d.types = rows.map((r) => (r.bad ? "BAD" : r.type));
  return d;
}
