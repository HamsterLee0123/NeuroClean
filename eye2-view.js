import { study } from "./model/eye2-study.js";
import { eye2 } from "./model/eye2b.js";
import { propose, decide } from "./eye2.js";
import { resample } from "./preservation.js";
import { qualityAt } from "./quality.js";
import { referenceLead } from "./joint.js";
import { electrodeLayout } from "./detector.js";

const el = (id) => document.getElementById("eye2-" + id);
const methods = {
  ica: ["MNE ICA", "#22579a"],
  regression: ["EOG 回归", "#bc5016"],
  full: ["全窗 CNN-F", "#9253b8"],
  selective: ["选择性 CNN-F", "#b52e63"],
  eye2: ["NC-Eye-2", "#007968"],
};
const pct = (v) => (v * 100).toFixed(2) + "%";
function match(points, target) {
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i - 1],
      [u, v] = points[i];
    if (x > target && u <= target)
      return pct(y + ((v - y) * (x - target)) / (x - u));
  }
  return "未达";
}

function render() {
  const [round, domain] = el("data").value.split("-");
  const human = domain === "human",
    curves = study[round][domain];
  const target = parseFloat(el("target").value) / 100;
  const points = Object.values(curves).flat();
  const maxX = Math.ceil(Math.max(...points.map((p) => p[0])) * 5) / 5;
  const maxY = Math.ceil(Math.max(...points.map((p) => p[1])) * 20) / 20;
  const x = (v) => 54 + (450 * v) / maxX,
    y = (v) => 251 - (207 * v) / maxY;
  let svg =
    '<svg viewBox="0 0 530 312" role="img" aria-label="残留与失真曲线，原输出数据见表" fill="#524e72" font-size="14">';
  svg +=
    '<text x="16" y="24">' +
    (human ? "正交改动" : "脑源投影变化") +
    ' (%)</text><text x="276" y="301" text-anchor="middle">眼电残留 (%)</text>';
  for (let i = 0; i <= 5; i++) {
    const a = (maxX * i) / 5,
      b = (maxY * i) / 5;
    svg +=
      '<path stroke="#dedaeb" d="M54 ' +
      y(b) +
      "h450M" +
      x(a) +
      ' 44v207"/><text x="45" y="' +
      (y(b) + 5) +
      '" text-anchor="end">' +
      Math.round(b * 100) +
      '</text><text x="' +
      x(a) +
      '" y="273" text-anchor="middle">' +
      Math.round(a * 100) +
      "</text>";
  }
  svg +=
    '<path stroke="#6c648b" stroke-dasharray="5 4" d="M' +
    x(target) +
    ' 38v213"/>';
  let rows = "";
  for (const [k, curve] of Object.entries(curves)) {
    const [label, color] = methods[k],
      [r, d] = curve.at(-1);
    const name = label + (k === "eye2" && round === "B" ? "B" : "");
    svg +=
      '<g stroke="' +
      color +
      '" stroke-width="3"><polyline fill="none" points="' +
      curve.map(([a, b]) => x(a) + "," + y(b)).join(" ") +
      '"/><circle fill="white" r="5" cx="' +
      x(r) +
      '" cy="' +
      y(d) +
      '"/></g>';
    rows +=
      '<tr><th><i style="background:' +
      color +
      '"></i>' +
      name +
      "</th><td>" +
      pct(r) +
      "</td><td>" +
      pct(d) +
      "</td><td>" +
      match(curve, target) +
      "</td></tr>";
  }
  let best = Infinity;
  for (const [a, b] of points.sort(([u, v], [s, t]) => u - s || v - t)) {
    if (b >= best) continue;
    best = b;
    svg +=
      '<circle fill="#211f38" r="1.8" cx="' + x(a) + '" cy="' + y(b) + '"/>';
  }
  el("plot").innerHTML =
    svg +
    '</svg><div class="lab-overflow"><table><thead><tr><th>处理方法</th><th>残留</th><th>失真</th><th>' +
    el("target").value +
    " 时失真</th></tr></thead><tbody>" +
    rows +
    "</tbody></table></div>";
  el("readout").textContent = human
    ? "PURSUE 实录叠加眼电，按人等权。失真为偏离注入方向的改动，可能包含原有眼电。" +
      (round === "A"
        ? "A 组注入区召回仅 4.4%，区外报警 1.2%。"
        : "B 组注入区召回仅 6.4%，区外报警 2.2%。") +
      "两组参与者不同，区外也可能有自然眨眼。"
    : "ds004784 · 296 秒，额前代理参考。独立源信号只用于评分。新版仍残留 " +
      pct(curves.eye2.at(-1)[0]) +
      " 的眼源投影，低改动不能证明保真更好。";
}

export function eye2Preview(record, ch, first, inject) {
  el("target").onchange = el("data").onchange = render;
  render();
  const { names, channels, fs } = record,
    start = first / fs;
  const ok = (i) => qualityAt(record.qc?.[i], start, start + 8) < 2;
  const skip = (reason) => {
    el("live").textContent = reason;
    return null;
  };
  if (inject || fs < 100 || record.types[ch] !== "EEG" || !ok(ch))
    return skip("仅试算通过局部质检、采样率至少 100 Hz 的未注入 EEG。");
  const layout = electrodeLayout(record);
  const peer = (ids) =>
    ids
      .map((id) =>
        layout.findIndex((p, i) => i !== ch && id === p?.id && ok(i)),
      )
      .find((i) => i >= 0) ?? -1;
  const indices = [
    ch,
    peer(["F3", "F4", "F7", "F8", "FZ", "FP1", "FP2"]),
    peer(["PZ", "CZ", "P3", "P4", "O1", "O2"]),
    referenceLead(record, "EOG", start, start + 8),
  ];
  const inputs = indices.map((i) =>
    i < 0
      ? new Float64Array(800)
      : resample(channels[i].subarray(first, first + Math.round(fs * 8)), fs),
  );
  const p = propose(inputs, eye2);
  const { logs, residual } = decide(p, eye2.policy);
  const sources = indices.map((i) => names[i] ?? null);
  const hits = p.scores.filter((s) => s >= eye2.limits[0]).length;
  const rms = Math.sqrt(residual.reduce((s, v) => s + v * v, 0) / 800);
  el("live").textContent =
    "目标 / 额区 / 背景 / EOG 为 " +
    sources.map((s) => s ?? "缺失").join(" / ") +
    "。32 格中眼电报警 " +
    hits +
    " 格。" +
    (indices[3] < 0
      ? "缺少可用 EOG，只检测，保留输入。"
      : "四段校正强度依次为 " +
        logs.map((l) => l.strength * 100 + "%").join("、") +
        "，移除 RMS " +
        rms.toFixed(3) +
        " μV。");
  return {
    version: eye2.version,
    start,
    sources,
    thresholds: eye2.limits,
    policy: eye2.policy,
    eog: Array.from(p.scores),
    emg: Array.from(p.muscle),
    logs,
    rms,
  };
}
