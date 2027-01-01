import { labelOf, muscleText } from "./spatial.js";
import { qualityAt, qcLabels } from "./quality.js";
export const labels = {
  profileWindow:"研究保护窗，保留输入",
  profileEOG:"ERP 缺少可靠眼电与额区联合证据",
  localQC: "局部质检保护，保留输入",
  persistent: "持续高频，参考或配对证据不足",
  protectedPeak: "稳定频谱峰，优先保留",
  unresolvedHigh: "高频来源待查，仅标注",
  unsupported: "缺少同区或独立参考支持",
  mixed: "眼电与肌电或高频线索重叠",
  mixEyeOnly: "肌电线索有支持，仅标注",
  mixBoundary: "无法可靠估计完整眼电事件，保留输入",
  mixEvidence: "Mix-F 缺少强 EOG 相关或充分的额前空间证据",
  weak: "TCN 未达阈值或无法估计",
  rhythm: "节律冲突，保留",
  rollback: "候选未通过检查，保留输入",
  apply: "已写入局部修改",
};
export const outcomes = {
  unchanged: "未修改",
  modifiedUncertain: "已修改，去噪效果尚不确定",
  referenceImproved: "独立参考指标改善",
  riskRollback: "保真风险过高，已回退",
};
const reason = {
  profileBand:"研究频带或 Alpha 峰变化超限",
  localAlpha: "局部 Alpha 变化", localSigma: "局部 Sigma 变化",
  localBeta: "局部 Beta 变化", locallowGamma: "局部 30–45 Hz 增强",
  highChange: "高频包络变化超限",
  reference: "强参考相关未下降",
  projection: "眼电投影未下降或支持不足",
  residual: "局部信号指标降幅不足",
  newPeak: "出现新谱峰",
  morphology: "节律形态或时长变化",
  boundary: "局部斜率增大",
  neighbor: "与已通过的邻段组合后未通过",
  spatial: "导联相关变化偏大",
  peak: "峰值增幅",
  eog: "眼电估计未下降",
  emg: "肌电估计未下降",
};
const $ = (id) => document.getElementById(id);
const fmt = (n, digits = 2) => (Number.isFinite(n) ? n.toFixed(digits) : "—");

export function explain(group, e, record) {
  const w = group.windows.find((w) => w.start === e.window);
  const type = labelOf(e);
  const lines = [
    type +
      "候选 · " +
      fmt(e.start, 3) +
      "–" +
      fmt(e.end, 3) +
      " s · " +
      (e.outcome ? outcomes[e.outcome] + " · " : "") + labels[e.reason],
  ];
  lines.push(
    "同区相关中位数 " + fmt(e.spatial) + "，筛选参考相关 " + fmt(e.reference?.r),
  );
  if (e.eyeEvent) {
    const { seed, source, leads } = e.eyeEvent;
    lines.push("检测 " + seed.map(t=>fmt(t,3)).join("–") + " s，边界参考 " +
      leads.map(i=>record.names[i]).join("、") + "，残留按 " + record.names[source] + " 的低频投影估计");
  }
  if (e.modification) {
    const { weights, epoch, samples, rmsUv, peakUv } = e.modification;
    lines.push(`实际采用 ${weights} 第 ${epoch} 轮，修改 ${samples} 点，子段差值 RMS ${rmsUv.toPrecision(3)} μV，最大绝对差 ${peakUv.toPrecision(3)} μV`);
  }
  if (e.referenceCheck) {
    const { name, metric, before, after, improved } = e.referenceCheck;
    const title = metric === "rmseUv" ? "干净真值 RMSE（μV）" : "留出参考 " + name + " 相关 r";
    lines.push(title + " " + before.toPrecision(5) + " → " + after.toPrecision(5) +
      (improved ? "，仅该指标改善" : "，未达到改善判据"));
  } else if (e.outcome === "modifiedUncertain")
    lines.push("缺少可用的独立参考，不能判断残留污染");
  if (e.quality) lines.push(e.quality);
  if (e.pairedMuscle) lines.push("同侧额颞宽频增强与包络同步");
  if (e.reference) lines.push("筛选参考 " + e.reference.name);
  if (e.highOverlap) lines.push("同步 EOG 支持眼电，高频待查，额外检查高频包络与节律");
  if (e.emg) lines.push(muscleText(e.emg));
  if (e.ocular?.supported===false) lines.push("眼电空间或参考证据不足，FDI " + fmt(e.ocular.fdi));
  if (e.evidence)
    lines.push(
      "证据分级 · " +
        {
          supported: "联合支持",
          uncertain: "单独报警，未确认",
          conflict: "证据冲突或不足",
        }[e.evidence],
    );
  if (e.rhythms) lines.push("候选节律 " + e.rhythms.join(" / "));
  if (w) {
    const k = e.type === "blink" ? "eog" : "emg";
    lines.push("TCN " + type + "噪信比 " + fmt(w.before?.[k]) + " dB");
  } else lines.push("未进入候选去噪");
  if (e.attempts) {
    const metric = e.type === "blink" ? "低频波动" : "高频包络";
    lines.push(e.strength ? "采用 " + e.strength + "% 强度" : "各档均未通过");
    for (const a of e.attempts) {
      const outcome = a.failed.length
        ? [...new Set(a.failed)].map((k) => reason[k] || k).join("、")
        : a.strength === e.strength ? "采用此档" : "通过，未选用";
      lines.push(
        a.strength +
          "% · " +
          metric +
          "降幅 " +
          (a.reduction == null ? "无法估计" : fmt(100 * a.reduction) + "%") +
          (a.projection ? " · 眼电投影 RMS " + a.projection.map(v => fmt(v,3)).join(" → ") + " μV" : "") +
          (a.reference ? " · 筛选参考 r " + a.reference.map(v => fmt(v)).join(" → ") : "") +
          (a.eogAdjusted ? " · 同区最大相关变化（原始 / 扣除眼电投影） " +
            fmt(a.rawPeerShift) + " / " + fmt(a.maxPeerShift) : "") +
          (a.backgroundDeltaDb == null ? "" : " · Delta 变化（原始 / 扣除眼电投影） " +
            fmt(a.db.Delta) + " / " + fmt(a.backgroundDeltaDb) + " dB") +
          (a.rhythms?.checked ? " · 节律候选保留 " + a.rhythms.retained + "/" + a.rhythms.checked : "") +
          (a.local ? " · 1 秒窗最大变化 " + Object.entries(a.local).map(([k,v]) =>
            (k === "lowGamma" ? "30–45 Hz" : k) + " " + fmt(Math.abs(v.min)>v.max ? v.min : v.max) + " dB"
          ).join("、") : "") +
          (a.highChange == null ? "" : " · 高频包络变化 " + fmt(a.highChange * 100) + "%") +
          (a.nsrAfter == null
            ? ""
            : " · 试算后 NSR " + fmt(a.nsrAfter) + " dB") +
          " · " +
          outcome,
      );
    }
  } else if (["rollback", "apply"].includes(e.reason)) {
    const { db, failed } = group.guard;
    lines.push(
      "候选组功率变化（dB） " +
        Object.entries(db)
          .map(([k, v]) => k + " " + fmt(v))
          .join(" · "),
    );
    if (w?.after)
      lines.push(
        "候选后 TCN " +
          type +
          "噪信比 " +
          fmt(w.after[e.type === "blink" ? "eog" : "emg"]) +
          " dB",
      );
    if (e.eogRawR)
      lines.push("眼电原波形相关 " + e.eogRawR.map(v => fmt(v)).join(" → "));
    if (e.maxPeerShift != null)
      lines.push("同区最大相关变化 " + fmt(e.maxPeerShift));
    if (failed.length)
      lines.push(
        "触发回退 " +
          [...new Set(failed)].map((k) => reason[k] || k).join("、"),
      );
  }
  return lines.join("。");
}

export function inspectAudit(log, record, channel, time, dialog, locate) {
  dialog(
    "清洗决策记录",
    `<div class="audit-body">
    <p>选择导联和当前片段内的时间，查询处理依据。数值来自本次计算。— 表示无数据。</p>
    <details id="audit-funnel" hidden><summary>处理覆盖与拦截原因</summary><p></p><p></p><p></p></details>
    <form id="audit-form"><label>导联 <select id="audit-lead"></select></label>
    <label>时间（秒） <input type="number" required min="0" step="any" id="audit-time"></label>
    <button class="text-btn">查询原因</button></form>
    <div id="audit-answer" role="status"></div>
    <label>决策片段 <select id="audit-filter"><option value="">全部</option></select></label>
    <div id="audit-list"></div><button id="audit-more" class="text-btn">继续查看</button>
    <p>点击片段定位波形。相邻子段可能属于同一事件。${log.policy.selection ? "比较四档，在通过检查的档位中选择剩余眼电投影最低者。投影是筛选指标。" : "按强度从低到高试算，首个通过即停止。"}1% 降幅等阈值均为探索性设置。局部指标也包含神经活动。独立参考只看干净真值误差或未参与决策的 EOG／EMG 相关性，筛选参考不计入。即使参考指标改善，仍可能残留污染或损失脑信号。完整记录见 JSON 报告。</p>
    </div>`,
  );
  if (log.funnel) {
    const { eeg, skipped, noMarks, trials, decisions, failedChecks, changedFraction } = log.funnel;
    const box = $("audit-funnel");
    box.hidden = false;
    const [headline, stages, failures] = box.querySelectorAll("p");
    headline.textContent = eeg + " 路 EEG，跳过 " + skipped + " 路，无局部标记 " + noMarks +
      " 路。试算 " + trials + " 个导联子段，实际改动占全部 EEG 采样值 " + (100*changedFraction).toPrecision(3) + "%。";
    if (log.policy?.fidelity)
      headline.textContent += "授权事件外改动采样点 " + log.outsideMaskChanged + "。事件边界不代表真实污染边界。";
    const totals = (counts, dict) => Object.entries(counts).sort((a,b)=>b[1]-a[1])
      .map(([k,v]) => (dict[k] || k) + " × " + v).join("，");
    stages.textContent = "各子段最终决定　" + (totals(decisions, labels) || "无候选");
    failures.textContent = "试算未采用的原因（同一子段可多项）　" + (totals(failedChecks, reason) || "无");
  }
  const lead = $("audit-lead"),
    when = $("audit-time"),
    filter = $("audit-filter");
  record.types.forEach((t, i) => {
    if (t === "EEG") lead.add(new Option(record.names[i], i));
  });
  if (record.types[channel] === "EEG") lead.value = channel;
  when.max = (record.channels[0].length - 1) / record.fs;
  when.value = Math.min(time, Number(when.max));
  function query() {
    const ch = Number(lead.value),
      t = Number(when.value);
    const skip = log.skipped.find((s) => s.ch === ch);
    const hits = log.groups
      .filter((g) => g.ch === ch)
      .flatMap((g) =>
        g.rows
          .filter((e) => e.start <= t && t < e.end)
          .map((e) => explain(g, e, record)),
      );
    const frame = log.tcn[ch]
      .filter(
        (w) =>
          w.nsr && w.sample <= t * record.fs &&
          t * record.fs < w.sample + Math.round(2 * record.fs),
      )
      .sort(
        (a, b) =>
          Math.abs(a.sample / record.fs + 1 - t) -
          Math.abs(b.sample / record.fs + 1 - t),
      )[0];
    const sample = Math.floor(t * record.fs);
    const changed = log.ranges.some(
      (r) => r.ch === ch && sample >= r.first && sample < r.end,
    );
    const scores = frame?.nsr;
    const detail = scores
      ? " 最近窗 TCN 估计（dB）眼电 " +
        fmt(scores.eog) +
        "，肌电 " +
        fmt(scores.emg) +
        "。"
      : "";
    $("audit-answer").textContent = skip
      ? "仅标记，未清洗。" + skip.flags.join("、")
      : (changed ? "此采样点已修改。" : "此采样点保留输入。") +
        (hits.join(" ｜ ") ||
          (scores && Math.max(scores.eog, scores.emg) >= log.policy.nsrDb
            ? "只有 TCN 窗口报警，局部依据不足，标记为不确定并保留。"
            : "没有进入复核的局部标记。不能据此排除伪迹。")) +
        detail;
    const q = record.qc[ch];
    if (q.localQC && log.policy.localPolicy) {
      const risk = qualityAt(q, sample / record.fs, (sample + 1) / record.fs);
      $("audit-answer").textContent += " 全段均值 " + fmt(q.mean) + " μV，峰峰值 " +
        fmt(q.max - q.min) + " μV。本点质检 · " + (qcLabels[risk] || "未触发局部振幅或平直提示") + "。";
    }
  }
  $("audit-form").onsubmit = (ev) => {
    ev.preventDefault();
    query();
  };
  lead.onchange = query;
  when.oninput = () => {
    $("audit-answer").textContent = "点击查询原因更新结果。";
  };
  query();
  if (log.skipped.length) {
    const skip = document.createElement("details"),
      head = document.createElement("summary");
    head.textContent = "仅标记的导联 · " + log.skipped.length + " 路";
    skip.append(
      head,
      log.skipped
        .map((s) => record.names[s.ch] + "（" + s.flags.join("、") + "）")
        .join("、"),
    );
    $("audit-answer").after(skip);
  }
  const all = log.groups
    .flatMap((g) => g.rows.map((e) => ({ g, e })))
    .sort((a, b) => a.e.start - b.e.start);
  const counts = log.funnel?.outcomes;
  if (counts) {
    for (const [key, title] of Object.entries(outcomes))
      if (counts[key]) filter.add(new Option(title + " · " + counts[key], key));
  }
  for (const k of Object.keys(labels)) {
    const count = all.filter((x) => x.e.reason === k).length;
    if (count) filter.add(new Option(labels[k] + " · " + count, k));
  }
  if (log.affected) filter.value = "apply";
  let rows, shown;
  function more() {
    for (const { g, e } of rows.slice(shown, shown + 12)) {
      const b = document.createElement("button");
      b.className = "audit-item";
      b.textContent =
        record.names[g.ch] +
        " · " +
        fmt(e.start, 3) +
        "–" +
        fmt(e.end, 3) +
        " s · " +
        labelOf(e) +
        " · " +
        (e.outcome && e.outcome !== "unchanged" ? outcomes[e.outcome] :
          (e.outcome ? "未修改 · " : "") + (e.reason === "localQC" ? e.quality : labels[e.reason])) +
        (e.strength ? " · " + e.strength + "%" : "") +
        (e.modification ? " · " + e.modification.weights + " · 改动 " + e.modification.samples + " 点" : "");
      b.onclick = () => {
        $("modal").close();
        locate(g.ch, e);
      };
      $("audit-list").append(b);
    }
    shown += 12;
    $("audit-more").hidden = shown >= rows.length;
  }
  $("audit-more").onclick = more;
  filter.onchange = () => {
    shown = 0;
    $("audit-list").replaceChildren();
    rows = filter.value ? all.filter(({e}) => e.reason === filter.value || e.outcome === filter.value) : all;
    more();
  };
  filter.onchange();
}

// Count each failure once per segment, even when all strengths failed.
export function explainUnchanged({ skipped, groups }, eegCount) {
  const rows = groups.flatMap(g => g.rows);
  const tried = rows.filter(e => e.attempts?.length);
  const counts = new Map();
  const count = key => counts.set(key, (counts.get(key) || 0) + 1);
  let title, unit;
  if (tried.length) {
    title = "已试算 " + tried.length + " 个子段，均未采用";
    unit = "段";
    for (const e of tried)
      for (const k of new Set(e.attempts.flatMap(a => a.failed)))
        count(reason[k] || k + " 频带功率变化超限");
  } else if (rows.length) {
    title = "候选未进入 CNN-F 试算";
    unit = "段";
    for (const e of rows)
      count(e.reason === "localQC" ? e.quality : e.ocular?.supported === false ? "眼电空间或参考证据不足" : labels[e.reason]);
  } else {
    title = skipped.length === eegCount ? "全部 EEG 导联跳过" : "可用导联未定位到局部候选";
    unit = "路";
  }
  const summary = () => [...counts].sort((a,b) => b[1]-a[1]).slice(0,3)
    .map(([k,n]) => k + " " + n + unit).join("、");
  const detail = [summary()];
  counts.clear();
  unit = "路";
  for (const s of skipped)
    for (const flag of s.flags) count(flag.replace(/量程 \d+ 点/, "量程"));
  if (counts.size) detail.push("跳过原因含 " + summary());
  return { title, detail: detail.filter(Boolean).join("。") };
}
