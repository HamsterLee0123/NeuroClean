import { stft, rhythms, protect } from "./rhythm.js";
import { showGuard } from "./guard-view.js";
import { waveScale } from "./scale.js";
import { detectArtifacts } from "./detector.js";
import { estimateWindows, gate, localGate, diagnostics } from "./selective.js";

const el = (name) => document.getElementById("gate-" + name);
const fmt = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "—");

// One SVG unit per 100 Hz sample. Keep the same DC center and gain across
// detector toggles: each blended output lies between input and full correction.
function comparison(input, full, self, external, start, name, inject) {
  const {
    centers: [center],
    radius,
  } = waveScale([[...input, ...full]]);
  const rows = [
    [inject ? "模拟污染" : "原始输入", "#444362", { output: input }],
    ["自训检测", "#6552b0", self],
  ];
  if (external) rows.push(["论文 TCN", "#00766b", external]);
  const height = rows.length * 56;
  const path = (signal) =>
    Array.from(
      signal,
      (v, i) => i + "," + (((center - v) * 23) / radius).toFixed(2),
    ).join(" ");
  const original = path(input);
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 938 ${height + 26}"
    role="img" aria-label="${name} 选择性去噪。对照${rows.map((r) => r[0]).join("、")}，色带为各行实际处理区间。"
    font-family="sans-serif" font-size="13" fill="#625e7a">`;
  for (let i = 0; i <= 8; i++) {
    const x = 90 + 100 * i;
    svg += `<path d="M${x} 0v${height}" stroke="${i % 2 ? "#eeeef6" : "#dbd7ea"}"/>
      <text x="${x}" y="${height + 17}" text-anchor="middle">${Number((start + i).toFixed(3))}</text>`;
  }
  for (const [j, [label, color, { output, active }]] of rows.entries()) {
    svg += `<g transform="translate(90 ${j * 56 + 28})">
      <text x="-85" y="5" fill="${color}" font-weight="600">${label}</text>
      <path d="M0 0H800" stroke="#e3e0ef"/>`;
    if (active) {
      for (let i = 0; i < active.length;) {
        if (!active[i]) {
          i++;
          continue;
        }
        const first = i;
        while (active[i]) i++;
        svg += `<rect x="${first}" y="-25" width="${i - first}" height="50" fill="${color}" fill-opacity=".10"/>
          <path d="M${first} -25h${i - first}" stroke="${color}" stroke-width="2"/>`;
      }
      svg += `<polyline points="${original}" fill="none" stroke="#9292ac" stroke-dasharray="3 3"/>`;
    }
    svg += `<polyline points="${active ? path(output) : original}" fill="none" stroke="${color}" stroke-width="1.3"/></g>`;
  }
  return (
    svg +
    `<text x="5" y="${height + 17}">时间 (s)</text></svg>
    <small>${name}  各行共用标尺 ${Number(center.toFixed(3))} ± ${Number(radius.toFixed(3))} μV。色带为实际处理区间，灰色虚线为输入。</small>`
  );
}

export function setupSelective({
  raw,
  flags,
  fs,
  start,
  evidence,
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
  const common = evidence.filter(e=>e.others.length);
  const frames = inject ? [] : stft(input);
  const candidates = inject ? [] : rhythms(input, frames);
  const guardTab = document.querySelector('[data-lab-tab="guard-panel"]');
  if (guardTab) {
    guardTab.hidden = inject;
    if (inject && guardTab.getAttribute("aria-selected") === "true") {
      document.querySelector('[data-lab-tab="review-section"]')?.click();
    }
  }
  const paper = el("paper");
  let estimates;
  const baseline = diagnostics(input, input, truth);
  const regional = el("regional");
  regional.disabled = inject;
  if (inject) regional.checked = false;
  const warning =
    (inject ? "注入实验仅评估模拟输入，关闭区域条件和节律保护。" : "") +
    (sourceRate < 125
      ? "已从 " +
        sourceRate +
        " Hz 上采样到 125 Hz，高频信息有限，肌电估计需谨慎。"
      : "");
  const result = {};
  const fullScores = new Map();
  function update() {
    const method = Number(el("method").value);
    const threshold = Number(el("threshold").value);
    const full = waves[method];
    el("threshold-wrap").hidden = el("caution").hidden = !paper.checked;
    el("sampling").textContent = paper.checked
      ? warning
      : inject
        ? "注入实验重新检测模拟信号，关闭区域条件和节律保护。"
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
    if (!fullScores.has(method))
      fullScores.set(method, diagnostics(full, input, truth));
    const all = fullScores.get(method),
      gated = diagnostics(self.output, input, truth);
    const name = method === 2 ? "CNN-T" : "CNN-F";
    el("traces").innerHTML = comparison(
      input,
      full,
      self,
      external,
      start,
      name,
      inject,
    );
    result.output = self.output;
    result.active = self.active;
    result.paper = external;
    result.report = {
      model: "NC-Real-1  real-detector.js",
      reconstruction: "NC-Real-1  real.js",
      localThreshold: 0.5,
      localEvents: local,
      paper: external
        ? {
            model: "Shaikh et al. (2026)  best_tcn_run9.keras",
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
    if (!inject) {
      result.guard = protect(input,full,start,evidence,candidates);
      const g = result.guard;
      result.report.protection = {
        version:"NC-guard-1", evidence, candidates, start, sampleRate:100,
        intervalUnits:"a,b are relative sample offsets [a,b); evidence uses recording seconds",
        activeSeconds:duration(g.active), conflictSeconds:duration(g.conflict),
        reviewSeconds:duration(g.review), gated:diagnostics(g.output,input,truth),
      };
      showGuard(result,input,full,local,evidence,candidates,frames,start,name);
    }
    el("duration").textContent =
      "自训 " +
      fmt(seconds, 2) +
      " s" +
      (external
        ? "  论文 " + fmt(result.report.paper.seconds, 2) + " s"
        : "") +
      " / 8 s";
    el("windows").innerHTML = Array.from({ length: 4 }, (_, j) => {
      const from = start + j * 2,
        to = from + 2;
      const events = local.filter((e) => e.start < to && e.end > from);
      const labels = [...new Set(events.map(e => e.label || (e.type === "blink" ? "眼电初筛" : "高频初筛")))];
      const count = duration(self.active, j * 200, 200);
      const n = windows?.[j].nsr;
      const applied = external && duration(external.active, j * 200, 200);
      const status = (s) => (s ? "处理 " + fmt(s, 2) + " s" : "保留");
      return `<div class="${count || applied ? "selected" : ""}"><b>${fmt(from, 2)}–${fmt(to, 2)} s</b>
       <small>自训  ${labels.join("、") || "未标记"}</small>
       <b class="decision">${status(count)}</b>
       ${external ? `<small>论文  ${n ? "眼电 " + fmt(n.eog) + " / 肌电 " + fmt(n.emg) + " dB" : "平直，未估计"}</small><b class="decision">${status(applied)}</b>` : ""}</div>`;
    }).join("");
    const rows = [
      ["输入", baseline],
      ["全窗 " + name, all],
      ["自训检测 + " + name, gated],
    ];
    if (result.guard) rows.push(["节律保护 + " + name, result.report.protection.gated]);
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
        : "") +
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
