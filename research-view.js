import { sleepAudit } from "./model/protection-study.js";
import { pilot } from "./model/gate-study.js";
import { referenceList, ris } from "./references.js";
const el = (key) => document.getElementById("study-" + key);
const names = {
  F: "CNN-F",
  T: "CNN-T",
  mlp: "MLP",
  cnn: "1D-CNN",
  unet: "U-Net",
  bandpass: "带通",
  neural: "旧版 MLP",
  syn_F: "CNN-F",
  syn_T: "CNN-T",
  syn_mlp: "MLP",
};
const fmt = (v) => (Number.isFinite(v) ? v.toFixed(3) : "—");

export function setupResearch(study, download) {
  el("sources").innerHTML = referenceList();
  el("ris").onclick = () => download(new Blob([ris()], {type:"application/x-research-info-systems;charset=utf-8"}), "NeuroClean-References.ris");
  findings(study);
  setupPilot();
  for (const key of Object.keys(study.models.F.metrics)) {
    const label =
      key === "clean"
        ? "无注入"
        : key.replace("EOG", "眼电").replace("EMG", "肌电") + " dB";
    el("condition").add(new Option(label, key));
  }
  el("condition").value = "EOG 0";
  function compare() {
    const sleep = el("view").value === "sleep",
      bands = el("view").value === "bands";
    const condition = el("condition").value;
    el("condition").hidden = sleep;
    el("note").textContent = sleep
      ? "Sleep-EDF · 10 人，9,913 个片段，按受试者五折验证。表中为宏平均 F1，越高越好。"
      : "EEGdenoiseNet · 每种条件 " +
        study.n +
        " 个 2 秒测试片段，100 Hz，满强度。卷积模型与新 MLP 按工作台方式重叠拼接。";
    const cols = sleep
      ? ["固定分期器 ↑", "重训分期器 ↑"]
      : bands
        ? ["Delta", "Theta", "Alpha", "Sigma", "Beta"]
        : ["RRMSE ↓", "CC ↑", "ΔSNR ↑", "PSD 误差 ↓"];
    const row = (label, source, values) =>
      `<tr><th scope="row">${label}</th><td>${source}</td>${values.map((v) => `<td>${fmt(v)}</td>`).join("")}</tr>`;
    const rows = Object.entries(names).map(([key, name]) => {
      const m = study.models[key],
        v = m.metrics[condition];
      const values = sleep
        ? [m.fixed, m.matched]
        : bands
          ? cols.map((c) => v[c + "_abs_dB"])
          : [v.RRMSE, v.CC, v.deltaSNR, v.PSD_RRMSE];
      return row(
        name,
        key === "bandpass"
          ? "无需训练"
          : key.startsWith("syn_") || key === "neural"
            ? "纯合成"
            : "半合成",
        values,
      );
    });
    if (sleep) rows.unshift(row("原始输入", "基线", [study.raw, study.raw]));
    el("table").innerHTML =
      `<table><thead><tr>${["方法", "训练数据", ...cols].map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
    el("read").textContent = sleep
      ? "固定分期器沿用原始脑电训练的模型。重训分期器在同一折使用相应处理后的数据训练。该试验无法判断具体损失了哪些神经活动。"
      : bands
        ? "各频带相对干净参考的功率绝对误差（dB），越小越好。功率接近不能证明波形或事件完整。"
        : "RRMSE 和 PSD 误差分别衡量波形、功率谱的相对误差。CC 为相关系数，ΔSNR 单位为 dB。无注入时不计算 ΔSNR。";
  }
  el("view").onchange = el("condition").onchange = compare;
  compare();
  el("default").textContent =
    "在五种半合成模型中，按验证集眼电和肌电各三档信噪比的波形与频谱相对误差等权平均，取最低者 " +
    names[study.default] +
    "。" +
    Object.entries(study.validation)
      .map(([k, v]) => names[k] + " " + fmt(v))
      .join("，") +
    "。此选择不保证睡眠分期表现最优。";
  el("detectors").innerHTML = Object.entries(study.detection)
    .map(
      ([k, d]) =>
        `<p><strong>${k === "blink" ? "眼电" : "肌电"} · F1 ${fmt(d.f1)}</strong><br>精确率 ${fmt(d.precision)} · 召回率 ${fmt(d.recall)}</p>`,
    )
    .join("");
  function curves() {
    const k = el("curve").value,
      series = [study.curves[k], study.curves["syn_" + k]];
    const max = Math.ceil(Math.max(...series.flat()) * 10) / 10;
    const paths = series.map(
      (ys, i) =>
        `<polyline fill="none" stroke="${i ? "#b46231" : "#6150a4"}" stroke-width="2" points="${ys.map((v, j) => `${34 + (372 * j) / (ys.length - 1)},${125 - (v / max) * 110}`).join(" ")}"/>`,
    );
    el("lines").innerHTML =
      `<svg viewBox="0 0 424 150" role="img" aria-label="${names[k]} 两组验证损失，末轮半合成 ${fmt(series[0].at(-1))}，纯合成 ${fmt(series[1].at(-1))}" fill="#66657e" font-size="11">
    <path d="M34 15V125H406M34 70H406M34 15H406" fill="none" stroke="#deddeb"/>
    <text x="4" y="19">${max}</text><text x="16" y="125">0</text>
    <text x="31" y="141">1</text><text x="197" y="141">训练轮次</text><text x="394" y="141">45</text>${paths.join("")}</svg>`;
  }
  el("curve").onchange = curves;
  curves();
}

// BLINK and BREAD are fixed offline comparisons, separate from the current record.
function findings(study) {
  const link = (url, text) => `<a target="_blank" rel="noreferrer" href="${url}">${text} ↗</a>`;
  const methods = ["bandpass", "T", "F"];
  const chart = (title, rows, format = fmt) =>
    `<div><strong>${title}</strong>${rows.map(([label, value]) =>
      `<div class="study-bar">${label}<span><i style="width:${100 * value / Math.max(1,...rows.map(r=>r[1]))}%"></i></span><b>${format(value)}</b></div>`
    ).join("")}</div>`;
  const raw = study.raw;
  const modes = ["输入","全窗","本路","参考","保护"];
  const rows = Object.entries(sleepAudit).flatMap(([stage,trials])=>trials.map(({means,paired},i)=>
    `<tr><th>${stage} · ${i?"注入":"无注入"}</th>${means.map(v=>"<td>"+fmt(v)+"</td>").join("")}<td>${paired[0].toFixed(5)} (${paired[1].toFixed(5)}, ${paired[2].toFixed(5)})</td></tr>`));
  el("guard-table").innerHTML="<table><thead><tr><th>相对误差</th>"+modes.map(m=>"<th>"+m+"</th>").join("")+"<th>保护 − 参考 (95% CI)</th></tr></thead><tbody>"+rows.join("")+"</tbody></table>";
  const experiments = {
    guard: {
      question:"减少对睡眠脑电的改动，会留下更多眼电吗？",
      charts:["N3 无注入 · 相对改动 C","N3 模拟眼电 · 重建误差 RRMSE"].map((title,i)=>
        chart(title,modes.map((name,j)=>[name,sleepAudit.N3[i].means[j]]))),
      note:"Sleep-EDF · 10 人，固定 CNN-F。依次比较输入、全窗重建、本路门控、再要求参考支持、再保护候选节律。N3 加入保护后无注入改动下降，但模拟眼电下重建误差增大。改动小不能单独证明保留了神经活动。此项未测试分期。",
    },
    control: {
      question: "没有额外注入伪迹时，模型改动了多少？",
      charts: [
        chart("无注入 · 波形相对误差 ↓", methods.map(k => [names[k], study.models[k].metrics.clean.RRMSE])),
        chart("无注入 · 频谱相对误差 ↓", methods.map(k => [names[k], study.models[k].metrics.clean.PSD_RRMSE])),
      ],
      note: "EEGdenoiseNet 的 " + study.n + " 个测试片段直接作为输入和参考。这里评价全窗处理对原波形的改变，未测试新增门控。无注入不保证天然无伪迹。睡眠分期来自另一组数据，两项指标需分开解读 [9, 10]。",
    },
    sleep: {
      question: "波形误差更小，睡眠分期也更准吗？",
      charts: [
        chart("眼电 0 dB · 波形误差 RRMSE ↓", methods.map(k => [names[k], study.models[k].metrics["EOG 0"].RRMSE])),
        chart("重训分期器 · Macro-F1 ↑", methods.map(k => [names[k], study.models[k].matched])),
      ],
      note: `与带通相比，两种 CNN 的波形误差更低，但分期得分均低于原始 EEG（${fmt(raw)}）。波形测试用 EEGdenoiseNet 的 ${study.n} 个测试片段，分期用 Sleep-EDF 的 10 人、9,913 个片段。两组数据不同，不能由此推断因果。`,
    },
    blink: {
      question: "两路同时命中，减少了多少误报？",
      charts: [
        chart("报警中有多少匹配人工标记 · 精确率", [["Fp1",1871/2815],["Fp2",1777/2962],["共同",1758/2448],["联合",1732/2403]], percent),
        chart("人工标记中有多少被找到 · 召回率", [["Fp1",1871/2025],["Fp2",1777/2025],["共同",1758/2025],["联合",1732/2025]], percent),
      ],
      note: `${link("https://gnan.ece.gatech.edu/eeg-eyeblinks/", "BLINK")} 的 46 段记录含 2,025 次视频人工标记。按中心时刻 ±250 ms 一对一匹配，共同检测命中 1,758 次、误报 690 次、漏报 267 次。与 Fp1 相比减少 254 次误报，也多漏掉 113 次。联合规则额外要求两路 5 Hz 低通波形 r ≥ 0.65。命中 1,732、误报 671、漏报 293，误报从每分钟 5.94 降至 5.78，F1 从 0.786 降至 0.782。统计范围为有效 116.17 分钟。仅评估眨眼检测，未评估节律保护。`,
    },
    muscle: {
      question: "识别共同参考后，静息报警减少了吗？",
      charts: [
        chart("下颌动作 · 报警片段", [["旧分组",1],["按电极分区",1]], count),
        chart("睁眼静息 · 报警片段", [["旧分组",74/140],["按电极分区",59/140]], count),
      ],
      note: `${link("https://doi.org/10.12751/g-node.44jhbz", "BREAD")} 的 7 人、24 路 EEG，每段取中央 4 秒。识别共同参考 Cz 后，静息报警减少 15 段。数据按实验动作标记，静息时也可能有肌肉活动，无法据此计算逐事件误报率。`,
    },
  };
  function percent(v) { return (100 * v).toFixed(1) + "%"; }
  function count(v) { return Math.round(v * 140) + "/140"; }
  const buttons = document.querySelectorAll("[data-study]");
  function show(key) {
    const { question, charts, note } = experiments[key];
    el("guard").hidden = key !== "guard";
    el("question").textContent = question;
    el("charts").innerHTML = charts.join("");
    el("conclusion").innerHTML = note;
    for (const b of buttons) b.setAttribute("aria-pressed", b.dataset.study === key);
  }
  for (const b of buttons) b.onclick = () => show(b.dataset.study);
  show("sleep");
}

function setupPilot() {
  const threshold = el("threshold"), model = el("denoiser");
  for (const v of new Set(pilot.map(row => row[3]))) threshold.add(new Option("阈值 " + v + " dB", v));
  threshold.value = "0";
  function draw() {
    const data = pilot.filter(r => r[2] === model.value && r[3] === Number(threshold.value));
    el("gating").innerHTML =
      "<table><thead><tr><th>输入条件</th><th>触发窗数</th><th>全窗 RRMSE ↓</th><th>选择性 RRMSE ↓</th></tr></thead><tbody>" +
      data.map(([condition,n,,,active,full,gated]) => {
        const label = condition === "clean" ? "无注入" : condition.replace("EOG","眼电").replace("EMG","肌电")+" dB";
        return `<tr><th scope="row">${label}</th><td>${active} / ${n}</td><td>${fmt(full)}</td><td>${fmt(gated)}</td></tr>`;
      }).join("") + "</tbody></table>";
    const hits = key => data.find(r => r[0] === key)[4];
    el("gate-note").textContent = "在当前阈值下，0 dB 眼电与肌电分别触发 " + hits("EOG 0") + " 和 " +
      hits("EMG 0") + " 窗，无注入触发 " + hits("clean") + " 窗。触发数统计任一输出达标的窗口，不能作为分类型识别准确率。";
  }
  threshold.onchange = model.onchange = draw;
  draw();
}
