import {laneOf,labelOf} from "./spatial.js";
import { rhythms, stft } from "./rhythm.js";
import { bandPeak, bands, powers, spectrum } from "./preservation.js";

const color = [
  "#1c1944",
  "#51418f",
  "#316ca2",
  "#208e96",
  "#72c7ab",
  "#f5db82",
  "#ff966a",
];
const fmt = (v) => (Number.isFinite(v) ? v.toFixed(2) : "—");
const seconds = (mask) => mask.reduce((a, b) => a + b, 0) / 100;
const label = {
  alpha: "Alpha",
  slow: "慢周期",
  spindle: "纺锤样",
  blink: "疑似眼电",
  muscle: "疑似肌电",
  uncertain: "低频待查", high: "高频待查", protect: "节律保护",
};

// Rasterize only the heat cells. Axes, times and decision marks remain SVG.
function heat(frames, ceiling) {
  const canvas = document.createElement("canvas");
  canvas.width = frames.length;
  canvas.height = 45;
  const ctx = canvas.getContext("2d");
  frames.forEach((p, j) =>
    p.forEach((v, k) => {
      const db = 10 * Math.log10(v / ceiling);
      ctx.fillStyle =
        color[Math.min(6, Math.max(0, Math.floor((7 * (db + 50)) / 50)))];
      ctx.fillRect(j, 44 - k, 1, 1);
    }),
  );
  return canvas.toDataURL();
}

function plot(input, output, frames, candidates, local, decision, start) {
  const ceiling = Math.max(1e-12, ...frames.flat());
  const maps = [frames, stft(output), stft(input.map((v, i) => v - output[i]))];
  const rows = [
    ["blink", "#d16a2d"],
    ["muscle", "#8053bc"],
    ["uncertain", "#426792"], ["high", "#d69a0b"], ["protect", "#15825e"],
    ["alpha", "#2877b7"],
    ["slow", "#0b8076"],
    ["spindle", "#328552"],
  ];
  let svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 944 615" font-family="sans-serif" font-size="13" fill="#474568" role="img" aria-label="同一时间轴上的伪迹、候选节律和三幅时频图">';
  const track = (title, y) =>
    `<text x="2" y="${y + 12}">${title}</text><rect x="108" y="${y}" width="800" height="14" rx="3" fill="#f1eff8"/>`;
  const block = (x, y, w, c) =>
    `<rect x="${108 + x}" y="${y}" width="${w}" height="14" fill="${c}" rx="2"/>`;
  for (const [i, [type, c]] of rows.entries()) {
    const y = i * 21 + 4;
    svg += track(label[type], y);
    for (const e of local.filter((e) => laneOf(e) === type)) {
      const a = Math.max(0, (e.start - start) * 100),
        b = Math.min(800, (e.end - start) * 100);
      svg += block(a, y, b - a, c);
    }
    for (const e of candidates.filter((e) => e.type === type))
      svg += block(e.a, y, e.b - e.a, c);
  }
  svg += track("保护决策", 172);
  for (let i = 0; i < 800;) {
    const state = (j) =>
      decision.conflict[j]
        ? "#c23d62"
        : decision.review[j]
          ? "#d78b20"
          : decision.active[j]
            ? "#13766c"
            : "";
    const c = state(i),
      a = i++;
    while (i < 800 && state(i) === c) i++;
    if (c) svg += block(a, 172, i - a, c);
  }
  svg += '<g transform="translate(0 63)">';
  for (let j = 0; j < 3; j++) {
    const y = 157 + j * 116;
    svg += `<text x="2" y="${y + 50}" font-weight="600">${["输入", "输出", "移除分量"][j]}</text>
      <image x="153" y="${y}" width="710" height="96" href="${heat(maps[j], ceiling)}" preserveAspectRatio="none" style="image-rendering:pixelated"/>`;
    for (const hz of [45, 30, 15, 1])
      svg += `<text x="101" y="${y + 5 + ((45 - hz) * 96) / 45}" text-anchor="end">${hz}</text>`;
  }
  for (let i = 0; i <= 8; i++) {
    const x = 108 + i * 100;
    svg += `<path d="M${x} -63v187M${x} 157v328" stroke="#9189af" opacity=".3"/>
      <text x="${x}" y="143" text-anchor="middle">${Number((start + i).toFixed(3))}</text>`;
  }
  svg += '<text x="2" y="143">时间 (s)</text><text x="2" y="167">Hz</text>';
  color.forEach((c, i) => (svg += block(180 + i * 50, 511, 50, c)));
  svg += `<text x="278" y="523" text-anchor="end">≤ −50 dB</text><text x="650" y="523">0 dB · 输入峰值 ${ceiling.toPrecision(3)} μV²/Hz</text></g></svg>`;
  return { svg, maps };
}

export function showGuard(
  result,
  input,
  full,
  local,
  evidence,
  candidates,
  frames,
  start,
  method,
) {
  const el = (id) => document.getElementById("guard-" + id);
  const guard = result.guard;
  const conflict = seconds(guard.conflict),
    review = seconds(guard.review);
  const missing =
    evidence.length &&
    evidence.every((e) => !e.others.length && e.reference?.r == null);
  el("summary").textContent =
    `冲突 ${fmt(conflict)} s · 待复核共 ${fmt(review)} s · 保护分支处理 ${fmt(seconds(guard.active))} s`;
  el("warning").textContent =
    missing && !conflict
      ? "本路缺少同区命中与可用的对应生理参考。保护分支不会自动修改标记区间，请人工复核。"
      : conflict
        ? "伪迹与候选节律同时出现。保护分支保留重叠样本，请结合移除分量和参考导联复核。"
        : "此窗未发现规则定义的节律冲突。证据不足的伪迹仍保留待复核，未命中不代表没有神经活动。";
  el("warning").classList.toggle("conflict", !!conflict);
  const evidenceTable = el("evidence");
  evidenceTable.innerHTML =
    "<table><thead><tr><th>本路区间 (s)</th><th>类型</th><th>事件最高分</th><th>同区命中</th><th>同区 r 中位数</th><th>参考 r</th><th>保护决策</th></tr></thead><tbody></tbody></table>";
  for (const e of evidence) {
    const a = Math.round((e.start - start) * 100),
      b = Math.round((e.end - start) * 100);
    const clash = guard.conflict.subarray(a, b).some(Boolean);
    const applied = guard.active.subarray(a, b).some(Boolean);
    const row = evidenceTable.querySelector("tbody").insertRow();
    for (const v of [
      fmt(e.start) + "–" + fmt(e.end),
      labelOf(e),
      fmt(e.eventMax),
      e.others.length,
      fmt(e.spatial),
      e.reference ? e.reference.name + " " + fmt(e.reference.r) : "未提供",
      (applied ? "处理" : "保留") +
        (clash
          ? " · 冲突复核"
          : guard.review.subarray(a, b).some(Boolean)
            ? " · 证据不足"
            : ""),
    ])
      row.insertCell().textContent = v;
  }
  if (!evidence.length)
    evidenceTable.textContent = "本路无疑似眼电或肌电事件，保护分支保留输入。";
  el("events").textContent =
    candidates
      .map(
        (e) =>
          label[e.type] +
          " " +
          fmt(start + e.a / 100) +
          "–" +
          fmt(start + e.b / 100) +
          " s · " +
          fmt(e.hz) +
          " Hz",
      )
      .join("　/　") || "未检出候选节律";
  const choices = {
    guard: ["节律保护", guard.output],
    full: ["全窗", full],
    local: ["自训门控", result.output],
  };
  if (result.paper) choices.paper = ["论文门控", result.paper.output];
  const selector = el("source"),
    last = selector.value;
  selector.replaceChildren(
    ...Object.entries(choices).map(
      ([k, [name]]) => new Option(name + " · " + method, k),
    ),
  );
  selector.value = choices[last] ? last : "guard";
  function draw() {
    const [title, signal] = choices[selector.value];
    const { svg, maps } = plot(
      input,
      signal,
      frames,
      candidates,
      local,
      guard,
      start,
    );
    el("figure").innerHTML = svg;
    const after = rhythms(signal, maps[1]);
    const summary = (x, es) => ({
      alphaHz: bandPeak(spectrum(x), bands.Alpha)?.hz ?? null,
      alphaPower: powers(x).Alpha,
      slow: es.filter((e) => e.type === "slow").length,
      spindle: es.filter((e) => e.type === "spindle").length,
    });
    const before = summary(input, candidates),
      next = summary(signal, after);
    const changes = [
      ["Alpha 峰频 (Hz)", "alphaHz"],
      ["Alpha 功率 (μV²)", "alphaPower"],
      ["慢周期候选", "slow"],
      ["纺锤样候选", "spindle"],
    ];
    el("changes").innerHTML =
      "<table><thead><tr><th>指标</th><th>输入</th><th>" +
      title +
      " · " +
      method +
      "</th><th>差值</th></tr></thead><tbody>" +
      changes
        .map(([name, k]) => {
          const a = before[k],
            b = next[k],
            f = k.startsWith("alpha") ? fmt : String;
          return `<tr><th>${name}</th><td>${f(a)}</td><td>${f(b)}</td><td>${a == null || b == null ? "—" : f(b - a)}</td></tr>`;
        })
        .join("") +
      "</tbody></table>";
    result.report.protection.comparison = {
      output: selector.value,
      before,
      after: next,
      afterCandidates: after,
    };
    el("title").textContent = "时频对照 · " + title + " · " + method;
  }
  selector.onchange = draw;
  draw();
}
