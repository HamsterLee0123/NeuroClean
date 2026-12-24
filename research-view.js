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

export function setupResearch(study) {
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
