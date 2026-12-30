import { eyeBlock, localPolicy } from "./local-eye.js";

import { powers, resample } from "./preservation.js";

const el = (key) => document.getElementById("eye-" + key);
const labels = {
  below: "眼电未达阈值",
  conflict: "肌电证据冲突",
  unsupported: "缺少眼电或额前支持",
  quality: "局部质量异常",
  try: "局部校正",
  rollback: "频带变化过大，回退原样",
};
const arms = {
  full: "全窗 CNN-F",
  predicted: "按预测位置",
  guarded: "预测位置 + 护栏",
};

export function eyePreview(record, ch, first, download) {
  const { fs, names, channels } = record;
  const input = channels[ch].slice(first, first + Math.round(fs * 8));
  const waves = Object.fromEntries(
    Object.keys(arms).map((k) => [k, input.slice()]),
  );
  const logs = [],
    bins = [];
  for (let i = 0; i < 4; i++) {
    const a = Math.round(2 * i * fs),
      b = Math.round(2 * (i + 1) * fs);
    const block = eyeBlock(input.subarray(a, b), fs, {
      record,
      ch,
      start: (first + a) / fs,
    });
    for (const key in arms) waves[key].set(block[key], a);
    logs.push(block.log);
    for (const bin of block.log.bins) {
      bin.decision =
        bin.reason === "try" && block.log.failed.length
          ? "rollback"
          : bin.reason;
      bins.push(bin);
    }
  }
  const stats = {};
  const deltaBefore = powers(resample(input, fs)).Delta;
  for (const [key, y] of Object.entries(waves)) {
    const rms = Math.sqrt(
      y.reduce((s, v, i) => s + (input[i] - v) ** 2, 0) / input.length,
    );
    const deltaAfter = powers(resample(y, fs)).Delta;
    stats[key] = {
      deltaDb:
        deltaBefore > 1e-12 && deltaAfter > 1e-12
          ? 10 * Math.log10(deltaAfter / deltaBefore)
          : null,
      rms,
      changed: y.reduce((s, v, i) => s + Number(input[i] !== v), 0),
    };
  }
  const report = {
    ...localPolicy,
    channel: names[ch],
    fs,
    first,
    seconds: 8,
    experimental: true,
    warning: "不适用于睡眠分期或临床处理。全窗输出不经过门控。",
    unit: "µV",
    blockSeconds: 2,
    montage: record.standard ?? "auto",
    recordOrigin: record.origin,
    segment: record.segment,
    source: record.drift ? "afterDrift" : record.beforeECG ? "afterECG" : "input",
    drift:record.drift?.mode,
    stats,
    blocks: logs,
  };
  el("export").onclick = () =>
    download(
      new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }),
      "NC-Eye-1_QC.json",
    );
  el("csv").onclick = () => {
    const lines = ["time_s,input_uV,full_uV,predicted_uV,guarded_uV"];
    input.forEach((v, i) =>
      lines.push(
        [
          (first + i) / fs,
          v,
          waves.full[i],
          waves.predicted[i],
          waves.guarded[i],
        ].join(","),
      ),
    );
    download(
      new Blob([lines.join("\n")], { type: "text/csv" }),
      "NC-Eye-1_8s.csv",
    );
  };
  el("range").textContent =
    names[ch] +
    " · " +
    (first / fs).toFixed(3) +
    "–" +
    (first / fs + 8).toFixed(3) +
    " s";
  const count = (key) => bins.filter((b) => b.decision === key).length;
  el("summary").textContent =
    "护栏结果 · 32 格中校正候选 " +
    count("try") +
    " 格，回退 " +
    count("rollback") +
    " 格，保留 " +
    (32 - count("try") - count("rollback")) +
    " 格。";
  function draw() {
    const key = el("arm").value;
    const delta = Float64Array.from(input, (v, i) => v - waves[key][i]);
    const scale = Math.max(0.001, ...delta.map(Math.abs));
    const points = Array.from(
      delta,
      (v, j) =>
        ((800 * j) / delta.length).toFixed(2) +
        "," +
        (42 - (38 * v) / scale).toFixed(2),
    ).join(" ");
    el("wave").innerHTML =
      `<svg role="img" aria-label="输入减候选波形" viewBox="0 0 800 84" preserveAspectRatio="none"><path d="M0 42H800" stroke="#d4d1e9"/><polyline fill="none" stroke="#6451b4" stroke-width="1.3" vector-effect="non-scaling-stroke" points="${points}"/></svg>`;
    el("amount").textContent =
      "移除分量 · ±" +
      scale.toFixed(3) +
      " µV · RMS " +
      stats[key].rms.toFixed(3) +
      " µV · " +
      stats[key].changed +
      " 个采样点改变 · ΔDelta " +
      (stats[key].deltaDb?.toFixed(2) ?? "—") +
      " dB";
  }
  el("arm").value = "guarded";
  el("arm").onchange = draw;
  draw();
  const strip = el("strip");
  strip.replaceChildren();
  function select(i) {
    const b = bins[i],
      failed = logs[i >> 3].failed;
    const ref = (x) => (x ? x.lead + " r=" + x.r.toFixed(2) : "无支持");
    const state =
      labels[b.decision] +
      (b.decision === "rollback" ? " (" + failed.join("、") + ")" : "");
    el("detail").textContent =
      `${b.start.toFixed(3)}–${(b.start + 0.25).toFixed(3)} s · ${state} · 眼电 ${b.eog.toFixed(3)}（${ref(b.eyeRef)}） · 肌电 ${b.emg.toFixed(3)}（${ref(b.muscleRef)}）`;
    Array.from(strip.children).forEach((btn, j) =>
      btn.setAttribute("aria-pressed", String(i === j)),
    );
  }
  bins.forEach((b, i) => {
    const btn = document.createElement("button");
    btn.dataset.reason = b.decision;
    btn.title = b.start.toFixed(3) + " s · " + labels[b.decision];
    btn.setAttribute("aria-label", btn.title);
    btn.onclick = () => select(i);
    strip.append(btn);
  });
  select(
    Math.max(
      0,
      bins.findIndex((b) => b.reason === "try" || b.reason === "unsupported"),
    ),
  );
  return report;
}
