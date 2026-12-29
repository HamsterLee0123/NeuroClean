import { sleepAudit } from "./model/protection-study.js";
import { sleepReal } from "./model/real-sleep.js";
import { real } from "./model/real.js";
import { realDetector } from "./model/real-detector.js";
import { referenceList, ris } from "./references.js";
const el = (key) => document.getElementById("study-" + key);
const fmt = (v) => v.toFixed(3);
const names = {
  F: "CNN-F",
  T: "CNN-T",
  mlp: "MLP",
  cnn: "1D-CNN",
  unet: "U-Net",
};

function table(id, headers, rows) {
  el(id).innerHTML =
    "<table><thead><tr><th>" +
    headers.join("</th><th>") +
    "</th></tr></thead><tbody>" +
    rows
      .map(
        ([label, ...values]) =>
          '<tr><th scope="row">' +
          label +
          "</th><td>" +
          values.join("</td><td>") +
          "</td></tr>",
      )
      .join("") +
    "</tbody></table>";
}

export function setupResearch(download) {
  el("sources").innerHTML = referenceList();
  el("ris").onclick = () =>
    download(
      new Blob([ris()], {
        type: "application/x-research-info-systems;charset=utf-8",
      }),
      "NeuroClean-References.ris",
    );
  const detectors = [
    ["眨眼", realDetector.blink],
    ["下颌动作", realDetector.muscle],
  ];
  el("weights").innerHTML = detectors
    .map(
      ([name, d]) =>
        "<code>" +
        name +
        "　b = " +
        fmt(d.weights[0]) +
        "<br>w = [" +
        d.weights.slice(1).map(fmt).join(", ") +
        "]</code>",
    )
    .join("");
  table(
    "detectors",
    ["任务", "测试窗", "正例", "精确率", "召回率", "F1"],
    detectors.map(([name, d]) => [
      name,
      d.windows,
      d.positive,
      fmt(d.precision),
      fmt(d.recall),
      fmt(d.f1),
    ]),
  );
  el("counts").textContent =
    "每段 2 秒，100 Hz，按输入均值与标准差归一化。训练 / 验证 / 测试共 " +
    real.counts.map((c) => c.blink + c.jaw + c.rest).join(" / ") +
    " 个单导联窗口。Adam 学习率 0.002，批量 64，训练 20 轮，按验证 MSE 最低选轮次。";
  table(
    "table",
    ["方法", "选中轮次", "眨眼", "下颌动作", "静息"],
    Object.entries(names).map(([key, name]) => {
      const { epoch, mse } = real.models[key];
      return [
        name,
        epoch,
        ...[mse.blink, mse.jaw, mse.rest].map((v) => v.toFixed(4)),
      ];
    }),
  );

  table("coverage", ["旧留出组", "有改动的窗", "通过 / 试算子段", "改动采样值"], [
    ["BLINK · 眨眼", "9 / 47", "10 / 27", "383 / 188,000"],
    ["BREAD · 咬牙", "7 / 20", "18 / 39", "4,827 / 1,310,720"],
    ["BREAD · 静息", "0 / 20", "未试算", "0 / 1,310,720"],
  ]);
  table("controls", ["已知参考", "原始", "带通", "CNN-T", "CNN-F", "TCN 门控 F"], [
    ["无添加", "0", "0.397", "0.024", "0.025", "0"],
    ["眼电 0 dB", "1", "0.966", "0.989", "0.989", "0.994"],
    ["肌电 0 dB", "1", "0.740", "0.989", "0.987", "1"],
  ]);
  table("external", ["PURSUE", "眼电 |r|", "ERP 改变量 (μV)", "改动占比"], [
    ["原始", "0.435", "0", "0%"],
    ["带通", "0.461", "26.511", "100%"],
    ["MNE ICA", "0.169", "19.531", "100%"],
    ["CNN-T", "0.384", "0.494", "99.90%"],
    ["CNN-F", "0.386", "0.345", "99.91%"],
    ["选择性 CNN-F", "0.435", "0", "0.12%"],
    ["NC-auto-2.4", "0.435", "0", "0.09%"],
    ["移除 EOG 参考", "0.435", "0", "0%"],
  ]);
  const { pooled, matched } = sleepReal;
  const n3 = sleepReal.stages.indexOf("N3");
  const recall = v => (100*v.confusion[n3][n3]/v.confusion[n3].reduce((s,x)=>s+x,0)).toFixed(1)+"%";
  const groups = [
    ["原始输入", pooled.raw],
    ["CNN-T", pooled.real_T, matched.real_T],
    ["CNN-F", pooled.real_F, matched.real_F],
  ];
  el("charts").innerHTML = ["固定分期器", "重训分期器"]
    .map(
      (title, i) =>
        "<div><strong>" +
        title +
        " · Macro-F1</strong>" +
        groups
          .map(([name, fixed, trained]) => {
            const v = (i && trained ? trained : fixed).macroF1;
            return (
              '<div class="study-bar">' +
              name +
              '<span><i style="width:' +
              100 * v +
              '%"></i></span><b>' +
              fmt(v) +
              "</b></div>"
            );
          })
          .join("") +
        "</div>",
    )
    .join("");
  el("conclusion").textContent =
    "固定分期器时，两种 CNN 的得分均低于原始输入。重训后 T 与 F 的 Macro-F1 仅差 " +
    Math.abs(matched.real_T.macroF1 - matched.real_F.macroF1).toFixed(5) +
    "，不能据此判定 F 更好。样本量小，未做独立队列验证。";
  table(
    "sleep",
    ["方法", "准确率", "Macro-F1", "Cohen κ", "N3 召回率"],
    groups.flatMap(([name, ...scores]) =>
      scores.map((v, i) => [
        name + (scores.length === 1 ? "" : i ? " · 重训" : " · 固定"),
        fmt(v.accuracy),
        fmt(v.macroF1),
        fmt(v.kappa),
        recall(v),
      ]),
    ),
  );
  const [base, stress] = sleepAudit.N3;
  table(
    "guard-table",
    ["N3 · CNN-F", "无注入 Delta ΔP", "模拟眼电 RRMSE"],
    ["输入", "全窗", "本路门控", "加参考支持", "再加节律保护"].map(
      (name, i) => [name, fmt(base.deltaDb[i]), fmt(stress.means[i])],
    ),
  );
  el("guard-note").textContent =
    "加入节律保护后，无注入时的平均 Delta 功率变化更接近零，但模拟眼电下的重建误差增大。后者相对仅加参考的配对差为 " +
    fmt(stress.paired[0]) +
    "（按人重采样 95% 区间 " +
    stress.paired.slice(1).map(fmt).join(" 至 ") +
    "）。";
}
