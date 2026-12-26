import { detectArtifacts } from "./detector.js";
import { estimateWindows, gate, localGate, diagnostics } from "./selective.js";

const el = (name) => document.getElementById("gate-" + name);
const fmt = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "—");

export function setupSelective({
  raw,
  flags,
  fs,
  start,
  common,
  waves,
  truth,
  inject,
  base,
}) {
  const input = waves[0],
    sourceRate = inject ? 100 : fs;
  const local = inject
    ? detectArtifacts(input, 100).map((e) => ({
        ...e,
        start: e.start + start,
        end: e.end + start,
      }))
    : flags.filter((e) => e.end > start && e.start < start + 8);
  const paper = el("paper");
  let estimates;
  const baseline = diagnostics(input, input, truth);
  const regional = el("regional");
  regional.disabled = inject;
  if (inject) regional.checked = false;
  const warning =
    (inject ? "注入实验仅评估模拟输入，关闭区域条件。" : "") +
    (sourceRate < 125
      ? "已从 " +
        sourceRate +
        " Hz 上采样到 125 Hz，高频信息有限，肌电估计需谨慎。"
      : "");
  const result = {};
  function update() {
    const method = Number(el("method").value);
    const threshold = Number(el("threshold").value);
    const full = waves[method];
    el("threshold-wrap").hidden = el("caution").hidden = !paper.checked;
    el("sampling").textContent = paper.checked
      ? warning
      : inject
        ? "注入实验重新检测模拟信号，关闭区域条件。"
        : "";
    if (paper.checked && !estimates)
      estimates = estimateWindows(
        inject ? input : raw,
        sourceRate,
        start,
        inject ? [] : common,
      );
    const windows = paper.checked ? estimates : null;
    const self = localGate(input, full, local, common, start, regional.checked);
    const external = windows
      ? gate(input, full, windows, threshold, regional.checked)
      : null;
    const duration = (mask, j = 0, n = 800) =>
      mask.subarray(j, j + n).reduce((s, v) => s + v, 0) / 100;
    const seconds = duration(self.active);
    const all = diagnostics(full, input, truth),
      gated = diagnostics(self.output, input, truth);
    const name = method === 2 ? "CNN-T" : "CNN-F";
    result.output = self.output;
    result.active = self.active;
    result.paper = external;
    result.report = {
      model: "NeuroClean · detector-weights.js",
      reconstruction: "NC-TF-2 · lab-weights.js",
      localThreshold: 0.5,
      localEvents: local,
      paper: external
        ? {
            model: "Shaikh et al. (2026) · best_tcn_run9.keras",
            thresholdDb: threshold,
            modelRate: 125,
            sourceRate,
            windows,
            seconds: duration(external.active),
            gated: diagnostics(external.output, input, truth),
          }
        : null,
      sourceRate,

      requireRegional: regional.checked,
      method: name,
      seconds,
      baseline,
      full: all,
      gated,
      reference: base,
      fadeSamples: 5,
      outputRate: 100,
      alphaPeakMinDb: 6,
    };
    el("duration").textContent =
      "自训 " +
      fmt(seconds, 2) +
      " s" +
      (external
        ? " · 论文 " + fmt(result.report.paper.seconds, 2) + " s"
        : "") +
      " / 8 s";
    el("windows").innerHTML = Array.from({ length: 4 }, (_, j) => {
      const from = start + j * 2,
        to = from + 2;
      const events = local.filter((e) => e.start < to && e.end > from);
      const mark = (type) => events.some((e) => e.type === type);
      const labels = [
        mark("blink") ? "眼电" : "",
        mark("muscle") ? "肌电" : "",
      ].filter(Boolean);
      const count = duration(self.active, j * 200, 200);
      const n = windows?.[j].nsr;
      const applied = external && duration(external.active, j * 200, 200);
      const status = (s) => (s ? "处理 " + fmt(s, 2) + " s" : "保留");
      return `<div class="${count || applied ? "selected" : ""}"><b>${fmt(from, 2)}–${fmt(to, 2)} s</b>
       <small>自训 · ${labels.join("、") || "未标记"}</small>
       <b class="decision">${status(count)}</b>
       ${external ? `<small>论文 · ${n ? "眼电 " + fmt(n.eog) + " / 肌电 " + fmt(n.emg) + " dB" : "平直，未估计"}</small><b class="decision">${status(applied)}</b>` : ""}</div>`;
    }).join("");
    const rows = [
      ["输入", baseline],
      ["全窗 " + name, all],
      ["自训检测 + " + name, gated],
    ];
    if (external) rows.push(["论文 TCN + " + name, result.report.paper.gated]);
    el("metrics").innerHTML =
      `<table><thead><tr><th>处理方式</th><th>改动比例 C</th>${truth ? "<th>RRMSE ↓</th>" : ""}<th>Alpha 功率 (μV²)</th><th>Alpha 局部峰</th></tr></thead><tbody>` +
      rows
        .map(
          ([label, d]) =>
            `<tr><th scope="row">${label}</th><td>${fmt(d.change, 3)}</td>${truth ? "<td>" + fmt(d.rrmse, 3) + "</td>" : ""}<td>${fmt(d.alpha, 3)}</td><td>${d.peak ? fmt(d.peak.hz, 2) + " Hz" : "未检出"}</td></tr>`,
        )
        .join("") +
      "</tbody></table>";
    const flagged = rows
      .slice(1)
      .filter(([, d]) => !baseline.peak && d.peak)
      .map(([l]) => l);
    el("note").textContent =
      (flagged.length
        ? flagged.join("、") +
          " 出现输入未达阈值的 Alpha 峰，请复核频谱。这也可能来自噪声减弱。"
        : "") +
      (truth
        ? "RRMSE 相对" + base + "计算。"
        : "没有独立参考，改动较小不代表更准确。") +
      " 门控结果仅供对照，CSV 单列保存，原始数据与人工审核不变。";
  }
  paper.onchange =
    el("method").onchange =
    el("threshold").onchange =
    regional.onchange =
      update;
  update();
  return result;
}
