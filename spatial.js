import { qualityAt } from "./quality.js";
import { muscleLane } from "./muscle.js";
import { noiseEstimate } from "./noise-tcn.js";
import { positions } from "./electrodes.js";
import { electrodeLayout, firstEndingAfter } from "./detector.js";
import { trace, correlation, referenceLead } from "./joint.js";
import { zeroPhase } from "./artifacts.js";
import { checkECG } from "./cardiac.js";
import { resample, spectrum, bandPeak, bands } from "./preservation.js";

const frontal = /^(FP|AF)[Z0-9]/;
const posterior = /^(C|P|PO|O)[Z0-9]/;
const median = (a) => {
  a.sort((a, b) => a - b);
  return a.length ? (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2 : null;
};
const range = (x) =>
  x.reduce((m, v) => Math.max(m, v), -Infinity) -
  x.reduce((m, v) => Math.min(m, v), Infinity);
const corr = (x, y) => correlation(x, y, 0, x.length);
const usable = (r, i, a, b) => qualityAt(r.qc?.[i], a / r.fs, b / r.fs) < 2;
export const laneOf = (e) =>
  e.type === "muscle"
    ? (e.emg?.lane ?? "high")
    : e.type === "blink" && !e.ocular?.supported
      ? "uncertain"
      : e.type;
export const labelOf = (e) =>
  ({
    blink: "疑似眼电",
    uncertain: "低频待查",
    muscle: "疑似肌电",
    high: "高频待查",
    protect: "节律保护",
  })[laneOf(e)];

function reviewMuscle(record, layout, byLead, events) {
  const { channels, fs, types } = record;

  const local = byLead.map((list) => list.filter((e) => e.type === "muscle"));
  local.forEach((list, i) => {
    const edge = /^(FP[12]|AF[78]|F[78]|FT[78]|T[78])$/.test(layout[i]?.id);
    for (const e of list) {
      const m = { ...e.emg, edge, r: null };
      const center = (e.start + e.end) / 2;
      const a = Math.max(0, Math.round((center - 0.5) * fs)),
        b = Math.round((center + 0.5) * fs);
      const ref = referenceLead(record, "EMG", a/fs, b/fs);
      m.refIndex = ref;
      if (ref >= 0) {
        const envelope = (j) => trace(channels[j].subarray(a, b), fs, "muscle");
        m.r = corr(envelope(i), envelope(ref));
      }
      m.lane = usable(record, i, a, b) ? muscleLane(m) : "high";
      e.emg = m;
      e.label = labelOf(e);
    }
  });
  for (const e of events) {
    if (e.type !== "muscle") continue;
    const hits = local.flatMap((list, i) => {
      const h = list[firstEndingAfter(list, e.peak)];
      return layout[i] && h && h.start <= e.peak ? [{ i, ...h.emg }] : [];
    });
    const purple = hits.filter((h) => h.lane === "muscle");
    const supported = purple.filter((h) =>
      purple.some((k) => k.i !== h.i && layout[k.i].area === layout[h.i].area),
    );
    const example =
      supported[0] ||
      hits.find((h) => h.lane === "protect") ||
      hits.find((h) => h.lane === "high") ||
      hits[0];
    e.emg = {
      ...example,
      lane: supported.length
        ? "muscle"
        : example?.lane === "protect"
          ? "protect"
          : "high",
      support: supported.length,
    };
    e.label = labelOf(e);
  }
}

export function muscleText(m) {
  const threshold =
    m.threshold == null
      ? "不足 8 秒，基线不可用"
      : "高频 RMS " +
        fmt(m.level, 2) +
        " µV · 本路背景 " +
        fmt(m.base, 1) +
        " µV · 爆发阈值 " +
        fmt(m.threshold, 2) +
        " µV";
  return [
    threshold,
    m.edge ? "额颞边缘导联" : "无边缘位置支持",
    m.burst ? "短时增强" : m.sustained ? "连续宽频增强" : "未满足爆发条件",
    m.broad ? "宽频分布" : "宽频证据不足",
    m.r == null ? "无有效 EMG 参考" : "EMG 包络 r " + fmt(m.r),
    m.peak ? "稳定峰约 " + m.peak + " Hz，优先保留" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

// On demand only. NSR is contextual evidence, never a probability or a time mask.
export function muscleEstimate(x, fs, center) {
  const size = Math.round(2 * fs);
  if (fs < 125 || x.length < size) return "需至少 125 Hz 和 2 秒记录";
  const a = Math.max(
    0,
    Math.min(x.length - size, Math.round((center - 1) * fs)),
  );
  const db = noiseEstimate(
    resample(x.subarray(a, a + size), fs, 250, 125),
  )?.emg;
  return Number.isFinite(db)
    ? fmt(db, 1) +
        " dB · " +
        fmt(a / fs) +
        "–" +
        fmt((a + size) / fs) +
        " s · 噪信比估计，非概率"
    : "无法估计";
}
// Retain the original classifier output and time boundaries. Resolve coincident
// candidates together so signals are filtered once per shared time interval.
export function reviewSpatial(record, byLead, events) {
  const { channels, fs, types } = record;
  const layout = electrodeLayout(record);

  const local = byLead.map((list) => list.filter((e) => e.type === "blink"));
  const batches = new Map();
  function add(e, i) {
    const key = e.start + ":" + e.end;
    if (!batches.has(key)) batches.set(key, []);
    batches.get(key).push([e, i]);
  }
  local.forEach((list, i) => list.forEach((e) => add(e, i)));
  for (const e of events) if (e.type === "blink") add(e, -1);
  for (const batch of batches.values()) {
    const { start, end } = batch[0][0];
    const a = Math.max(0, Math.round((start - 0.25) * fs)),
      b = Math.round((end + 0.25) * fs);
    const cache = new Map();
    function get(i) {
      if (!cache.has(i))
        cache.set(i, trace(channels[i].subarray(a, b), fs, "blink"));
      return cache.get(i);
    }
    function amplitude(re) {
      const values = layout
        .flatMap((s, i) =>
          s && re.test(s.id) && usable(record, i, a, b) ? [range(get(i))] : [],
        )
        .filter((v) => v >= 0.1);
      return values.length >= 2 ? median(values) : null;
    }
    const front = amplitude(frontal),
      back = amplitude(posterior);
    const fdi =
      front != null && back != null ? (front - back) / (front + back) : null;
    for (const [e, ch] of batch) {
      const t = e.peak ?? (start + end) / 2;
      const hits = local.flatMap((list, i) => {
        const h = list[firstEndingAfter(list, t)];
        return h && h.start <= t && usable(record, i, a, b) ? [i] : [];
      });
      const fp = hits.filter((i) => frontal.test(layout[i]?.id));
      const frontalPeers = fp.filter(i =>
        fp.some(j => i !== j && corr(get(i), get(j)) >= 0.65),
      );
      const paired = frontalPeers.length > 0;
      const targets = ch < 0 ? hits : [ch];
      const ref = referenceLead(record, "EOG", a/fs, b/fs);
      const refs =
        ref < 0
          ? []
          : targets
              .map((i) => corr(get(i), get(ref)))
              .filter(Number.isFinite)
              .map(Math.abs);
      const refR = median(refs);
      const regional =
        ch < 0
          ? paired
          : !!layout[ch] &&
            median(
              hits
                .filter((i) => i !== ch && layout[i]?.area === layout[ch].area)
                .map((i) => corr(get(ch), get(i)))
                .filter(Number.isFinite),
            ) >= 0.65;
      const limited =
        layout.filter(Boolean).length === 2 &&
        fp.length === 2 &&
        types.filter((t) => t === "EEG").length === 2;
      const supported =
        refR >= 0.65 ||
        (regional &&
          paired &&
          (fdi > 0 || limited) &&
          (refR == null || refR >= 0.25));
      e.ocular = {
        refIndex: ref,
        front,
        back,
        fdi,
        frontalHits: fp.length, frontalPeers,
        paired,
        regional,
        refR,
        limited,
        supported,
      };
      e.label = labelOf(e);
    }
  }
  reviewMuscle(record, layout, byLead, events);
  return events;
}

const fmt = (v, n = 2) => (Number.isFinite(v) ? v.toFixed(n) : "—");
export function ocularText(o) {
  return (
    (o.limited
      ? "仅双额导联，无法比较后部"
      : "额前 / 中央后部 " +
        fmt(o.front, 1) +
        " / " +
        fmt(o.back, 1) +
        " µV · FDI " +
        fmt(o.fdi)) +
    " · 额前命中 " +
    o.frontalHits +
    " 路" +
    (o.paired ? "，同向同步" : "，缺少成对同步") +
    (o.refR == null ? " · 无有效 EOG" : " · EOG |r| " + fmt(o.refR))
  );
}

// Read-only review of the original recording. No inference of muscle source,
// impedance or sleep stage from a frequency peak alone.
export function showEvidence(root, record, ch, event, time) {
  const { fs, channels, names, types } = record;
  const layout = electrodeLayout(record);
  const center = event ? (event.peak ?? (event.start + event.end) / 2) : time;
  const n = channels[0].length;
  const a = Math.max(0, Math.round((center - 0.5) * fs)),
    b = Math.min(n, Math.round((center + 0.5) * fs));
  const win = (i) => channels[i].subarray(a, b);
  const start = Math.max(
    0,
    Math.min(n - Math.round(8 * fs), Math.round((center - 4) * fs)),
  );
  const long = (i) => channels[i].subarray(start, start + Math.round(8 * fs));
  const ids = (re) =>
    layout.flatMap((s, i) =>
      s && re.test(s.id) && usable(record, i, a, b) ? [i] : [],
    );
  const pairs = [];
  for (const [l, r] of [
    ["F7", "F8"],
    ["AF7", "AF8"],
  ]) {
    const [x, y] = [l, r].map((name) =>
      layout.findIndex((s) => s?.id === name),
    );
    if (x < 0 || y < 0 || !usable(record, x, a, b) || !usable(record, y, a, b)) continue;
    const v = corr(trace(win(x), fs, "blink"), trace(win(y), fs, "blink"));
    pairs.push(l + "/" + r + " r " + fmt(v) + (v < 0 ? "（反向）" : ""));
  }
  function high(re) {
    if (fs < 80) return "采样率不足";
    const leads = ids(re);
    if (!leads.length) return "无匹配导联";
    const values = leads.map((i) => {
      const x = win(i),
        low = zeroPhase(x, fs, 25);
      return Math.sqrt(
        x.reduce((s, v, j) => s + (v - low[j]) ** 2, 0) / x.length,
      );
    });
    return (
      names[leads[values.indexOf(Math.max(...values))]] +
      " 最高 · " +
      fmt(Math.max(...values), 1) +
      " µV RMS"
    );
  }
  const ecg = types.indexOf("ECG");
  let heart = "无独立 ECG 参考";
  if (ecg >= 0) {
    const q = checkECG(long(ecg), fs);
    heart =
      q.reason ??
      "最近 QRS 样峰距中心 " +
        fmt(
          Math.min(...q.peaks.map((i) => Math.abs((start + i) / fs - center))) *
            1000,
          0,
        ) +
        " ms";
  }
  // Schematic row neighbours are a visual comparison only.
  const pos = positions.get(layout[ch]?.id);
  const row = ids(/./)
    .filter((i) => pos && positions.get(layout[i].id)?.[1] === pos[1])
    .sort(
      (i, j) => positions.get(layout[i].id)[0] - positions.get(layout[j].id)[0],
    );
  const peers = row.filter(
    (i, k) => row.includes(ch) && Math.abs(k - row.indexOf(ch)) === 1,
  );
  const typical = median(peers.map((i) => range(win(i))));
  const ratio = typical > 0 ? range(win(ch)) / typical : null;
  const alpha = ids(/^(PO|O)[Z0-9]/);
  let rhythm = "缺少枕区导联或 8 秒数据";
  if (alpha.length && n >= 8 * fs && fs >= 80) {
    const peaks = alpha
      .map((i) => bandPeak(spectrum(resample(long(i), fs)), bands.Alpha)?.hz)
      .filter(Number.isFinite);
    rhythm = peaks.length
      ? fmt(median(peaks)) +
        " Hz · " +
        peaks.length +
        "/" +
        alpha.length +
        " 路有峰，优先复核保留"
      : "未见突出 Alpha 峰";
  }
  const rows = [
    [
      "眨眼 · Fp / AF",
      event?.ocular
        ? ocularText(event.ocular)
        : "选择低频或眼电候选查看空间证据",
    ],
    ["水平眼动 · 左右极性", pairs.join("，") || "缺少 F7/F8 或 AF7/AF8 配对"],
    ["咬牙线索 · 颞侧", high(/^(FT|T)[78]$/)],
    ["额肌线索 · 额区边缘", high(/^(FP|AF|F)[1278]$/)],
    ["心搏同步 · ECG", heart],
    [
      "接触排查 · " + names[ch],
      ratio == null
        ? "缺少有效同行对照"
        : "峰峰值为同行相邻 " +
          peers.map((i) => names[i]).join(" / ") +
          " 中位数的 " +
          fmt(ratio) +
          " 倍",
    ],
    ["Alpha · PO / O", rhythm],
  ];
  if (event?.emg) {
    const i = event.emg.i ?? ch;
    rows.unshift(
      ["高频复核 · " + names[i], muscleText(event.emg)],
      ["TCN 肌电 · " + names[i], muscleEstimate(channels[i], fs, center)],
    );
  }
  root.replaceChildren();
  const note = document.createElement("p");
  note.textContent =
    "原始输入 · 中心 " +
    fmt(center, 3) +
    " s · 左右相关、25 Hz 以上残差和接触对照取前后各 0.5 s，心搏与 Alpha 取 8 s。仅供复核，不能确认来源或测量阻抗。";
  root.append(note);
  for (const [key, value] of rows) {
    const row = document.createElement("div"),
      label = document.createElement("b");
    label.textContent = key;
    row.append(label, value);
    root.append(row);
  }
}
