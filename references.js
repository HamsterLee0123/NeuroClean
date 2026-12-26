export const references = [
  {
    relevance: "高",
    decision: "流程对照",
    reviewed: "摘要、作者项目说明",
    evidence:
      "与专家对照预处理标记和 EEG 衍生指标，并做重测。适合作为多通道流程比较的依据。",
    limit:
      "与专家一致仍可能包含共同偏差。缺少本项目同一批 BrainVision 数据的盲评，暂不替换 ICA。",
    label: "sEEGnal · 预处理质控",
    authors: [
      "Ramírez-Toraño, F",
      "Hatlestad-Hall, C",
      "Drews, A",
      "Renvall, H",
      "Rossini, PM",
      "Marra, C",
      "Haraldsen, IH",
      "Maestu, F",
      "Bruña, R",
    ],
    title:
      "sEEGnal: an automated EEG preprocessing pipeline evaluated against expert-driven preprocessing",
    journal: "Computers in Biology and Medicine",
    year: "2026",
    doi: "10.1016/j.compbiomed.2026.111837",
    use: "借鉴预处理过程与生理指标分开评价的思路，将导联质控原因与功率变化一起写入实验 JSON。未集成 sEEGnal、EEG-BIDS 转换或 ICLabel。",
    code: "https://github.com/FedeRamirezT/sEEGnal",
  },
  {
    relevance: "高",
    decision: "复核设计",
    reviewed: "摘要、核心代码",
    evidence:
      "保留原始时序并允许复核通道、时间和成分，代码可核对到单窗标准差的计算。",
    limit:
      "可追溯性支持软件设计。尚无证据说明 50 μV 对当前设备最优，因此超限只提示，不删窗。",
    label: "PyLossless · 无损复核",
    authors: [
      "Huberty, S",
      "Desjardins, J",
      "Collins, T",
      "Elsabbagh, M",
      "O'Reilly, C",
    ],
    title: "PyLossless: A non-destructive EEG processing pipeline",
    journal: "Behavior Research Methods",
    year: "2026",
    doi: "10.3758/s13428-026-02997-z",
    use: "移植固定阈值检查中的窗内标准差计算，按 2 秒窗记录超过 50 μV 的导联和时间。保留时序、可撤销复核。未复刻完整异常值聚合策略或 MNE 流水线。",
    code: "https://github.com/lina-usc/pylossless",
  },
  {
    relevance: "中",
    decision: "质控参考",
    reviewed: "摘要",
    evidence:
      "强调多中心一致性、记录处理步骤和保留矩阵秩。适合检查多通道 ICA 的前提。",
    limit:
      "MATLAB 与本项目 MNE 的实现不同。未取得可核验的原代码，不能据此判断浏览器方案等效。",
    label: "CLEAN · 秩与质量报告",
    authors: [
      "Böttcher, A",
      "Wendiggensen, P",
      "Mückschel, M",
      "Hoffmann, S",
      "Buss, C",
      "Kölch, M",
      "Körte, I",
      "Li, SC",
      "Mall, V",
      "Marschik, P",
      "Pilhatsch, M",
      "Roessner, V",
      "Rusche, S",
      "Beste, C",
    ],
    title:
      "Standardizing EEG preprocessing for cross-site integration - the CLEAN pipeline",
    journal: "NeuroImage",
    year: "2026",
    doi: "10.1016/j.neuroimage.2026.121812",
    use: "沿用本机 MNE 的 ICA 有效秩检查，记录通道与处理参数。新增标记不删除导联，不承诺后续处理保持秩。未运行 MATLAB 流水线。",
    code: "https://gitlab.mn.tu-dresden.de/actionlab/clean-eeg-preprocessing-pipeline/",
  },
  {
    relevance: "高",
    decision: "架构候选",
    reviewed: "摘要、作者项目说明",
    evidence: "三个数据集检验多类伪迹识别，电极空间布局与同步检测直接相关。",
    limit:
      "公开实现需要 59 导联与 9×9 网格。缺少可变蒙太奇的外部验证，不能将分类表现解释为去噪收益。",
    label: "G3DCT · 电极空间证据",
    authors: [
      "He, A",
      "Wang, X",
      "Yu, J",
      "Wang, X",
      "Xiang, W",
      "Ge, Z",
      "Kong, Y",
      "Yang, G",
      "Yang, C",
      "Chen, Y",
      "Cao, M",
    ],
    title:
      "G3DCT: An interpretable spatial grid-based framework with temporal convolution-transformer for EEG artifact identification",
    journal: "NeuroImage",
    year: "2026",
    doi: "10.1016/j.neuroimage.2026.122390",
    use: "借鉴空间证据展示，按电极分组显示共同事件，将同类区域标记作为可选时间条件。没有使用 59 通道网格、注意力图或 G3DCT 权重。",
    code: "https://github.com/AonanH/G3DCT",
  },
  {
    relevance: "高",
    decision: "架构候选",
    reviewed: "摘要、作者项目说明",
    evidence:
      "单通道时序和多通道空间双分支对应不同设备布局，使用两个半模拟数据集，并定性检查任务 EEG。",
    limit:
      "真实任务上的定性结果不足以证明分期改善。需在受试者独立的不同电极布局上复测后再考虑替换 CNN。",
    label: "ASTI-Net · 时空信息融合",
    authors: ["Han, Y", "Liu, A", "Cui, H", "Chen, X"],
    title:
      "A Flexible Spatio-Temporal Architecture Design for Artifact Removal in EEG With Arbitrary Channel-Settings",
    journal: "IEEE Journal of Biomedical and Health Informatics",
    year: "2025",
    doi: "10.1109/jbhi.2025.3555813",
    use: "借鉴时间与空间信息结合的思路。本地规则融合单路 TCN 估计和多路事件，保留现有 CNN 重建。未训练或调用 ASTI-Net。",
    code: "https://github.com/hanyilinn/ASTI-Net",
  },
  {
    relevance: "高",
    decision: "优先验证",
    reviewed: "摘要、原文方法与局限",
    evidence:
      "有已知真值模拟、29 人半合成数据、11,025 次成分试次人工判读及自然记录。无 Alpha 对照能直接检验虚假峰。",
    limit:
      "原文对照 CNN 与本站模型不同，人工成分判读有主观性，ICA 依赖整段记录。仅移用风险检查思路。",
    label: "ICA-S³M · 节律失真风险",
    authors: ["Tou, SLJ", "He, M", "Oshiro, SY", "Das, P", "Purdon, PL"],
    title:
      "ICA-S³M: switching state-space model guided automatic EEG artifact removal from independent components",
    journal: "Frontiers in Neuroscience",
    year: "2026",
    doi: "10.3389/fnins.2026.1865301",
    use: "借鉴对新增 Alpha 峰的检查。网站用局部谱峰阈值提示人工复核，不能归因于模型。未实现切换状态空间模型。",
  },
  {
    relevance: "高",
    decision: "可选实测",
    reviewed: "摘要、训练与推理代码、权重",
    evidence:
      "有独立眨眼数据、ERP 和 55 人拼写任务验证，可核对预训练模型和代码。与选择性去噪直接相关。",
    limit:
      "原文主要用小波去除眨眼，未验证本项目 CNN 或睡眠分期。本站 100 Hz 输入的肌电触发很少，仅作为手动开启的对照。",
    label: "双头 TCN · 眼电与肌电估计",
    authors: ["Shaikh, UQ", "Kalra, AM", "Lowe, A", "Niazi, IK"],
    title:
      "Multi-head noise regression for single-channel EEG: estimating ocular and muscle contamination to guide artifact removal",
    journal: "Journal of Neural Engineering",
    year: "2026",
    doi: "10.1088/1741-2552/ae541d",
    use: "直接使用作者的 best_tcn_run9.keras 权重，移植标准化和推理。每 2 秒分别估计 EOG、EMG 噪信比。应用于 CNN-T/F 的门控由本项目设计，原文的性能不能外推到本任务。",
    code: "https://github.com/usmanqamarshaikh/EEG-Multi-Head-Noise-Regression",
  },
  {
    relevance: "高",
    decision: "门控参考",
    reviewed: "摘要",
    evidence:
      "对照有无门控对干净输入、ERP 和 55 人拼写任务的影响，比只看误差更贴合保真问题。",
    limit:
      "采用 VMD，不能直接转用阈值。与 [7] 作者团队相同，样本独立性未核实，不能算两次独立复现。",
    label: "VMD · 选择性去噪",
    authors: ["Shaikh, UQ", "Kalra, AM", "Lowe, A", "Niazi, IK"],
    title:
      "Single-channel EEG denoising with variational mode decomposition and a noise-aware gate",
    journal: "Medical & Biological Engineering & Computing",
    year: "2026",
    doi: "10.1007/s11517-026-03717-7",
    use: "借鉴噪声水平控制处理强度的思路。与全窗 CNN 并排比较，未触发区间逐点保留输入。未使用 VMD 或原文回归器。",
  },
  {
    relevance: "中",
    decision: "评估参考",
    reviewed: "摘要",
    evidence:
      "在不同伪迹源和四个运动想象数据集上分别考察重建和解码，支持增加下游评价。",
    limit:
      "运动想象与睡眠分期任务不同，缺少本项目上的迁移证据。暂不引入扩散模型。",
    label: "Diff-ADN · 下游任务",
    authors: ["Jamil, M", "Zulkifal Aziz, M", "Huang, B", "Yu, X"],
    title:
      "Diff-ADN: a diffusion-guided artifact denoising network with deterministic residual refinement for EEG",
    journal: "Journal of Neural Engineering",
    year: "2026",
    doi: "10.1088/1741-2552/aeab36",
    use: "借鉴分别报告重建和下游任务的评估方案。展示本项目的睡眠分期结果，未复现扩散训练或运动想象解码。",
  },
  {
    relevance: "高",
    decision: "优先验证",
    reviewed: "摘要",
    evidence:
      "范围综述纳入 178 篇文章、199 种方法变体，区分已知目标重建、干净输入变化和下游非退化。",
    limit:
      "仅 3 种变体考察干净输入的下游非退化。该计数用于识别验证缺口，不能给模型排优劣或断言无人研究睡眠。",
    label: "单导联去噪 · 验证设计",
    authors: ["Shaikh, UQ", "Kalra, AM", "Lowe, A", "Niazi, IK"],
    title:
      "Single-channel EEG denoising and artifact removal: a systematic scoping review of methods, benchmarking, and reproducibility",
    journal: "Journal of Neural Engineering",
    year: "2026",
    doi: "10.1088/1741-2552/aeb0ce",
    use: "借鉴无注入对照和可复现性检查，单列未注入伪迹的重建误差。下游试验使用另一组自然睡眠数据，不能当作干净输入无退化的证据。",
  },
];

// Only static bibliographic metadata is rendered as markup.
export function referenceList(print = false) {
  const link = (url, title) =>
    `<a href="${url}" target="_blank" rel="noreferrer">${title} ↗</a>`;
  return references
    .map(
      (
        {
          authors,
          title,
          doi,
          label,
          year,
          journal,
          code,
          use,
          relevance,
          decision,
          reviewed,
          evidence,
          limit,
        },
        i,
      ) => {
        const cite = `<p>[${i + 1}] ${authors.map((a) => a.replace(", ", " ")).join(", ")}. ${title}. <i>${journal}</i>, ${year}. ${link("https://doi.org/" + doi, doi)} ${code ? link(code, "作者代码") : ""}</p>`;
        return print
          ? cite
          : `<details><summary>[${i + 1}] ${label}<small>相关度${relevance} · ${decision}</small></summary>
          <p><b>证据依据</b>　${evidence}</p><p><b>局限</b>　${limit}</p>
          <p><b>网站采用范围</b>　${use}</p><small>已核对　${reviewed}</small>${cite}</details>`;
      },
    )
    .join("");
}
export function ris() {
  return references
    .map(({ authors, title, doi, year, journal }) =>
      [
        "TY  - JOUR",
        "TI  - " + title,
        ...authors.map((a) => "AU  - " + a),
        "JO  - " + journal,
        "PY  - " + year,
        "DO  - " + doi,
        "UR  - https://doi.org/" + doi,
        "ER  - ",
        "",
      ].join("\r\n"),
    )
    .join("\r\n");
}
