import { labels as decisionLabels, explainUnchanged } from "./audit.js";
import { laneOf } from "./spatial.js";

const MERGE_GAP_SEC = 0.15;

const conflictFailures = new Set(["Delta", "morphology", "profileBand", "newPeak", "localAlpha", "localSigma"]);

function isConflictRow(row) {
  if (row.changed) return false;
  if (["rhythm", "protectedPeak", "profileWindow"].includes(row.reason)) return true;
  if (row.outcome === "riskRollback") return true;
  if (row.attempts?.some(a => a.failed?.some(f => conflictFailures.has(f)))) return true;
  return false;
}

function rowNeedsReview(row) {
  if (isConflictRow(row)) return true;
  if (row.outcome === "modifiedUncertain") return true;
  if (["mixed", "emgReference", "unresolvedHigh", "localQC", "persistent", "profileEOG"].includes(row.reason)) return true;
  return false;
}

export function humanRowSummary(row, leadName, en = false) {
  const t = (zh, eng) => (en ? eng : zh);
  if (row.changed) {
    const pct = row.strength ? `${row.strength}% ` : "";
    if (row.referenceCheck?.metric === "rmseUv") {
      const c = row.referenceCheck;
      return t(
        `${leadName} 按 ${pct}强度处理，误差从 ${c.before.toFixed(1)} 降到 ${c.after.toFixed(1)} μV。`,
        `${leadName}: ${pct}correction, error ${c.before.toFixed(1)} to ${c.after.toFixed(1)} μV.`
      );
    }
    if (row.referenceCheck?.metric === "correlation" && row.referenceCheck.improved) {
      const c = row.referenceCheck;
      return t(
        `${leadName} 按 ${pct}强度处理，与 ${c.name} 的相关性从 ${Math.abs(c.before).toFixed(2)} 降到 ${Math.abs(c.after).toFixed(2)}。`,
        `${leadName}: ${pct}correction, ${c.name} |r| ${Math.abs(c.before).toFixed(2)} to ${Math.abs(c.after).toFixed(2)}.`
      );
    }
    const rms = row.modification ? `，移除幅度 RMS ${row.modification.rmsUv.toPrecision(2)} μV` : "";
    const rmsEn = row.modification ? ` (RMS ${row.modification.rmsUv.toPrecision(2)} μV)` : "";
    return t(`${leadName} 按 ${pct}强度做了局部处理${rms}。`, `${leadName}: ${pct}local correction${rmsEn}.`);
  }
  if (row.outcome === "riskRollback") {
    const hits = [...new Set((row.attempts || []).flatMap(a => a.failed || []))];
    const hitText = hits.includes("Delta")
      ? t("Delta 频段变化过大", "Delta power shifted too much")
      : hits.includes("morphology")
        ? t("脑电节律形态有变化", "rhythm shape changed")
        : t("触发保真保护", "fidelity guard triggered");
    return t(`${leadName} 因为${hitText}已回退，保持原样。`, `${leadName} rolled back (${hitText}).`);
  }
  if (row.reason === "rhythm") return t(`${leadName} 与候选脑电节律重叠，保持原样。`, `${leadName} overlaps a candidate rhythm, kept unchanged.`);
  if (row.reason === "protectedPeak") return t(`${leadName} 有稳定频谱峰，保持原样。`, `${leadName} has a stable spectral peak, kept unchanged.`);
  if (row.reason === "profileWindow") return t(`${leadName} 落在研究保护时间窗内，未修改。`, `${leadName} falls inside a protected study window.`);
  if (row.reason === "localQC") return t(`${leadName} 本段信号异常，已跳过。`, `${leadName} skipped due to local signal issue.`);
  if (row.reason === "mixed") return t(`${leadName} 同时出现眼电和高频波动，留待人工核对。`, `${leadName} has both ocular and high-frequency cues.`);
  if (row.reason === "emgReference") return t(`${leadName} 缺少可信的同步肌电参考，保持原样。`, `${leadName} lacks a reliable synchronous EMG reference.`);
  if (row.reason === "mixEyeOnly") return t(`${leadName} 为疑似肌电，仅标记不处理。`, `${leadName} marked as suspected EMG only.`);
  if (row.reason === "unresolvedHigh" || row.reason === "persistent") return t(`${leadName} 高频波动来源不明，留待核对。`, `${leadName} unresolved high-frequency activity.`);
  if (row.reason === "mixBoundary") return t(`${leadName} 眨眼起止边界不够清晰，保持原样。`, `${leadName} unclear blink boundaries, kept unchanged.`);
  if (row.reason === "mixEvidence" || row.reason === "unsupported") return t(`${leadName} 缺少额前同步或 EOG 参考支持，保持原样。`, `${leadName} lacks frontal or EOG support, kept unchanged.`);
  if (row.reason === "weak" && row.type === "muscle") return t(`${leadName} 肌电强度未达门槛，保持原样。`, `${leadName} below the EMG threshold, kept unchanged.`);
  if (row.reason === "weak") return t(`${leadName} 眼电强度未达处理门槛，保持原样。`, `${leadName} below cleaning threshold, kept unchanged.`);
  return t(`${leadName} 保持原样。`, `${leadName} kept unchanged.`);
}

export function evidenceChips(row, en = false) {
  const t = (zh, eng) => (en ? eng : zh);
  const chips = [];
  if (Number.isFinite(row.reference?.r)) {
    if (row.type === "muscle") chips.push([t("EMG 包络相关", "EMG envelope r"), row.reference.r.toFixed(2)]);
    else chips.push([t("EOG 相关性", "EOG r"), Math.abs(row.reference.r).toFixed(2)]);
  } else if (Number.isFinite(row.spatial)) {
    chips.push([t("邻近通道相关", "Regional r"), row.spatial.toFixed(2)]);
  }
  if (row.modification) {
    chips.push([t("移除幅度 RMS", "Removed RMS"), `${row.modification.rmsUv.toPrecision(2)} μV`]);
  }
  if (row.strength) {
    chips.push([t("采用强度", "Strength"), `${row.strength}%`]);
  }
  return chips;
}

function shortReason(row, en = false) {
  const t = (zh, eng) => (en ? eng : zh);
  if (row.changed) {
    return row.outcome === "referenceImproved"
      ? t("参考相关下降", "Ref lower")
      : t("已处理", "Cleaned");
  }
  if (row.outcome === "riskRollback") return t("触发保护回退", "Rolled back");
  if (row.reason === "rhythm") return t("与节律重叠", "Rhythm overlap");
  if (row.reason === "protectedPeak") return t("保护稳定谱峰", "Spectral peak");
  if (row.reason === "profileWindow") return t("研究保护窗", "Protected window");
  if (row.reason === "profileEOG") return t("缺 EOG 参考", "No EOG match");
  if (row.reason === "localQC") return t("局部异常跳过", "Local QC skip");
  if (row.reason === "mixed") return t("眼电/高频重叠", "Mixed cues");
  if (row.reason === "emgReference") return t("肌电参考待核对", "Check EMG reference");
  if (row.reason === "mixEyeOnly") return t("肌电仅标记", "EMG only");
  if (row.reason === "unresolvedHigh" || row.reason === "persistent") return t("高频待核对", "HF review");
  if (row.reason === "mixBoundary") return t("边界不清晰", "Unclear edges");
  if (row.reason === "mixEvidence" || row.reason === "unsupported") return t("依据不足", "Low support");
  if (row.reason === "weak") return t("未达处理门槛", "Below threshold");
  if (row.reason === "rollback") return t("未通过检查", "Did not pass");
  return t(decisionLabels[row.reason] || "未修改", "Kept");
}

function kindText(row, en = false) {
  if (!en) return row.type === "blink" ? "疑似眨眼" : "高频波动";
  return row.type === "blink" ? "Blink" : "High freq";
}

// Merge simultaneous multi-channel decisions of the same artifact type into one
// expandable event while preserving every per-channel record and decision.
export function groupDecisionEvents(auditLog, record, en = false) {
  if (!auditLog?.groups?.length) return [];
  const t = (zh, eng) => (en ? eng : zh);
  const flat = [];
  for (const group of auditLog.groups) {
    for (const row of group.rows) {
      flat.push({
        ch: group.ch,
        name: record.names[group.ch] ?? `#${group.ch}`,
        group,
        row,
      });
    }
  }
  flat.sort((a, b) => a.row.start - b.row.start || a.row.end - b.row.end || a.ch - b.ch);

  const merged = [];
  for (const entry of flat) {
    const type = entry.row.type || "blink";
    let target = null;
    for (let i = merged.length - 1; i >= 0; i--) {
      const m = merged[i];
      if (m.type !== type) continue;
      if (entry.row.start <= m.end + MERGE_GAP_SEC) {
        target = m;
        break;
      }
      if (entry.row.start - m.end > MERGE_GAP_SEC * 4) break;
    }
    if (!target) {
      target = {
        id: merged.length,
        type,
        start: entry.row.start,
        end: entry.row.end,
        entries: [],
      };
      merged.push(target);
    }
    target.start = Math.min(target.start, entry.row.start);
    target.end = Math.max(target.end, entry.row.end);
    target.entries.push(entry);
  }

  return merged.map((ev, index) => {
    ev.entries.sort((a, b) => {
      const score = e => (e.row.changed ? 0 : isConflictRow(e.row) ? 1 : 2);
      return score(a) - score(b) || a.ch - b.ch;
    });
    const channels = [...new Set(ev.entries.map(e => e.ch))];
    const modifiedEntries = ev.entries.filter(e => e.row.changed);
    const conflictEntries = ev.entries.filter(e => isConflictRow(e.row));
    const rollbackEntries = ev.entries.filter(e => e.row.outcome === "riskRollback");
    const reviewEntries = ev.entries.filter(e => rowNeedsReview(e.row));
    const refImproved = modifiedEntries.filter(e => e.row.outcome === "referenceImproved").length;

    const refType = ev.type === "muscle" ? "EMG" : "EOG";
    const refs = new Set();
    for (const {row} of ev.entries) {
      for (const i of [row.reference?.index, row.ocular?.refIndex, row.emg?.refIndex, row.referenceCheck?.index])
        if (record.types[i] === refType) refs.add(i);
    }
    if (!refs.size) {
      for (let i = 0; i < record.types.length && refs.size < 2; i++)
        if (record.types[i] === refType) refs.add(i);
    }

    const primary = ev.entries[0];
    const modified = modifiedEntries.length > 0;
    const hasConflict = conflictEntries.length > 0;
    const hasRollback = rollbackEntries.length > 0;
    const needsReview = reviewEntries.length > 0;

    let tag = shortReason(primary.row, en);
    const heldCount = channels.length - modifiedEntries.length;
    if (modified && hasConflict) {
      tag = t(
        `${modifiedEntries.length} 路已处理，${heldCount} 路保护保留`,
        `${modifiedEntries.length} cleaned, ${heldCount} held`
      );
    } else if (modified) {
      tag = t(`${modifiedEntries.length} 路已处理`, `${modifiedEntries.length} ch cleaned`);
    } else if (hasRollback) {
      tag = t("触发保护，已回退", "Rolled back");
    } else if (hasConflict) {
      tag = shortReason(conflictEntries[0].row, en);
    }

    return {
      id: index,
      type: ev.type,
      kindLabel: kindText(primary.row, en),
      start: ev.start,
      end: ev.end,
      peak: (ev.start + ev.end) / 2,
      entries: ev.entries,
      channels,
      channelNames: channels.map(i => record.names[i]),
      referenceLeads: [...refs],
      modified,
      modifiedCount: modifiedEntries.length,
      refImproved,
      hasConflict,
      hasRollback,
      needsReview,
      tag,
      primary,
    };
  });
}

function fmtNum(x, digits = 2) {
  if (!Number.isFinite(x)) return "—";
  if (x !== 0 && Math.abs(x) < 0.01) return x.toExponential(1);
  return Number(x.toFixed(digits)).toString();
}

function unionSeconds(ranges, fs) {
  if (!ranges?.length) return { totalSec: 0, span: null, count: 0 };
  const sorted = ranges
    .map(r => [r.first / fs, r.end / fs])
    .sort((a, b) => a[0] - b[0]);
  const merged = [sorted[0].slice()];
  for (let i = 1; i < sorted.length; i++) {
    const [a, b] = sorted[i];
    const last = merged[merged.length - 1];
    if (a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  const totalSec = merged.reduce((s, [a, b]) => s + (b - a), 0);
  return {
    totalSec,
    span: [merged[0][0], merged[merged.length - 1][1]],
    count: merged.length,
  };
}

function changedSpanFromArrays(input, output, types, fs) {
  let first = Infinity, end = 0, leads = 0, changedSamples = 0;
  for (let ch = 0; ch < input.length; ch++) {
    if (types[ch] !== "EEG") continue;
    const a = input[ch], b = output[ch];
    let hit = false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        hit = true;
        changedSamples++;
        if (i < first) first = i;
        if (i + 1 > end) end = i + 1;
      }
    }
    if (hit) leads++;
  }
  if (!changedSamples) return { totalSec: 0, span: null, leads: 0 };
  return {
    totalSec: (end - first) / fs,
    span: [first / fs, end / fs],
    leads,
  };
}

export function summarizeCleaning({ record, clean, metrics, applied, auditLog, grouped, syncReview, en = false }) {
  const t = (zh, eng) => (en ? eng : zh);
  const eegCount = record.types.filter(tp => tp === "EEG").length;
  const durationSec = record.channels[0].length / record.fs;
  const isSynthetic = !!record.reference;

  if (!clean || !applied) {
    const shared = syncReview?.events ?? [];
    const ocularShared = shared.filter(e => laneOf(e) === "blink").length;
    const scanning = !syncReview || syncReview.index < 0;
    const headline = scanning
      ? t("正在扫描波形…", "Scanning waveforms…")
      : ocularShared > 0
        ? t(`全段扫出 ${ocularShared} 处疑似眨眼`, `${ocularShared} suspected blink(s) found`)
        : t("未扫出跨导联疑似眨眼", "No shared blinks found");
    return {
      headline,
      preClean: true,
      metrics: [],
    };
  }

  if (auditLog) {
    const ocularEvents = grouped.filter(e => e.type === "blink");
    const ocularModified = ocularEvents.filter(e => e.modified).length;
    const ocularUnmodified = ocularEvents.length - ocularModified;
    const reviewEvents = grouped.filter(e => e.needsReview);
    const conflictEvents = grouped.filter(e => e.hasConflict);
    const rangeInfo = unionSeconds(auditLog.ranges, record.fs);

    const refChecks = auditLog.groups
      .flatMap(g => g.rows)
      .filter(r => r.changed && r.referenceCheck && r.referenceCheck.metric === "correlation")
      .map(r => r.referenceCheck);
    const refImproved = refChecks.filter(c => c.improved).length;

    const muscleModified = grouped.filter(e => e.type === "muscle" && e.modified).length;
    let headline;
    if (muscleModified) {
      headline = t(`局部修改了 ${muscleModified} 处疑似肌电、${ocularModified} 处疑似眼电，需复核`,
        `Edited ${muscleModified} possible EMG and ${ocularModified} ocular events. Review required.`);
    } else if (!ocularEvents.length) {
      const why = explainUnchanged(auditLog, eegCount);
      headline = t(`波形未改动（${why.title}）`, "Unchanged (no eligible blinks)");
    } else if (ocularModified > 0) {
      headline = t(
        `共 ${ocularEvents.length} 处疑似眼电，处理了 ${ocularModified} 处，保留了 ${ocularUnmodified} 处`,
        `${ocularEvents.length} blinks found: ${ocularModified} cleaned, ${ocularUnmodified} kept`
      );
    } else {
      headline = t(
        `${ocularEvents.length} 处疑似眼电均保持原样`,
        `All ${ocularEvents.length} blink(s) kept unchanged`
      );
    }

    const refLabel = muscleModified ? t("独立参考", "Held-out reference") : t("独立 EOG 参考", "Held-out EOG");
    let refMetric;
    if (isSynthetic) {
      const imp = metrics?.improvement;
      refMetric = {
        label: t("信噪比提升", "SNR gain"),
        value: Number.isFinite(imp) ? `${imp >= 0 ? "+" : ""}${fmtNum(imp, 1)} dB` : "—",
        sub: t("对照合成真值", "vs. clean reference"),
        tone: imp > 0 ? "good" : "neutral",
      };
    } else if (refChecks.length) {
      const avgBefore = refChecks.reduce((s, c) => s + Math.abs(c.before), 0) / refChecks.length;
      const avgAfter = refChecks.reduce((s, c) => s + Math.abs(c.after), 0) / refChecks.length;
      refMetric = {
        label: refLabel,
        value: t(`${refImproved}/${refChecks.length} 下降`, `${refImproved}/${refChecks.length} lower`),
        sub: `|r| ${fmtNum(avgBefore, 2)} → ${fmtNum(avgAfter, 2)}`,
        tone: refImproved > 0 ? "good" : "warn",
      };
    } else {
      refMetric = {
        label: refLabel,
        value: t("无可用通道", "Unavailable"),
        sub: "",
        tone: "neutral",
      };
    }

    return {
      headline,
      metrics: [
        {
          label: t("实际修改", "Edited"),
          value: rangeInfo.totalSec > 0 ? `${fmtNum(rangeInfo.totalSec, 2)} s` : "0 s",
          sub: rangeInfo.totalSec > 0 ? t(`涉及 ${auditLog.affected} 路`, `${auditLog.affected} ch`) : "",
          tone: rangeInfo.totalSec > 0 ? "accent" : "neutral",
        },
        {
          label: t("眼电处理", "Blinks cleaned"),
          value: `${ocularModified} / ${ocularEvents.length}`,
          sub: muscleModified ? t(`肌电修改 ${muscleModified} 处`, `${muscleModified} EMG edits`) : "",
          tone: ocularModified > 0 ? "accent" : "neutral",
        },
        refMetric,
        {
          label: t("建议复核", "Needs review"),
          value: `${reviewEvents.length}`,
          sub: conflictEvents.length ? t(`含 ${conflictEvents.length} 处冲突`, `${conflictEvents.length} conflict`) : "",
          tone: conflictEvents.length ? "warn" : reviewEvents.length ? "accent" : "good",
        },
      ],
    };
  }

  const spanInfo = changedSpanFromArrays(record.channels, clean, record.types, record.fs);
  const isObserve = applied.mode === "observe";
  let coverageValue = t("全段", "Full");
  let coverageSub = t(`${spanInfo.leads}/${eegCount} 路`, `${spanInfo.leads}/${eegCount} ch`);
  let refMetric = isSynthetic
    ? {
        label: t("信噪比提升", "SNR gain"),
        value: Number.isFinite(metrics?.improvement)
          ? `${metrics.improvement >= 0 ? "+" : ""}${fmtNum(metrics.improvement, 1)} dB`
          : "—",
        sub: t("对照合成真值", "vs. clean reference"),
        tone: metrics?.improvement > 0 ? "good" : "neutral",
      }
    : {
        label: t("独立 EOG 参考", "Held-out EOG"),
        value: "—",
        sub: "",
        tone: "neutral",
      };

  if (isObserve) {
    coverageValue = t("仅审核", "Audit only");
    coverageSub = "";
  } else if (applied.mode === "eog" && metrics?.eogRegression) {
    const r = metrics.eogRegression;
    coverageValue = r.byEvent ? t(`${r.train.length} 次拟合`, `${r.train.length} fit`) : t(`${r.rank} 路 EOG`, `${r.rank} EOG`);
    coverageSub = r.byEvent ? t(`留出 ${r.test.length} 次验证`, `${r.test.length} held out`) : "";
    if (!isSynthetic) {
      refMetric = {
        label: t("使用参考", "Ref used"),
        value: r.references.join(", ") || "—",
        sub: "",
        tone: "neutral",
      };
    }
  } else if (applied.mode === "ica") {
    const n = applied.exclude?.length ?? 0;
    coverageValue = t(`移除 ${n} 个成分`, `${n} IC(s)`);
    coverageSub = "";
  } else if (applied.mode === "filter") {
    coverageValue = t(`${spanInfo.leads} 路滤波`, `${spanInfo.leads} ch`);
    coverageSub = "";
  }

  const headline = isObserve
    ? t("研究审核完成，波形保持原样", "Audit finished, waveforms unchanged")
    : spanInfo.leads > 0
      ? t(`已处理 ${spanInfo.leads} 路 EEG`, `Updated ${spanInfo.leads} EEG channel(s)`)
      : t("波形未改动", "No samples changed");

  return {
    headline,
    metrics: [
      {
        label: t("实际修改", "Edited"),
        value: spanInfo.totalSec > 0 ? `${fmtNum(spanInfo.totalSec, 2)} s` : "0 s",
        sub: spanInfo.leads ? `${Math.min(100, Math.round((100 * spanInfo.totalSec) / durationSec))}%` : "",
        tone: spanInfo.totalSec > 0 ? "accent" : "neutral",
      },
      {
        label: t("处理范围", "Scope"),
        value: coverageValue,
        sub: coverageSub,
        tone: "accent",
      },
      refMetric,
      {
        label: t("复核", "Review"),
        value: spanInfo.leads > 0 ? t("对照波形", "Check waves") : t("无", "None"),
        sub: "",
        tone: "neutral",
      },
    ],
  };
}

export function buildExportManifest({ record, steps, applied, clean, grouped, stepNameFn, en = false }) {
  const t = (zh, eng) => (en ? eng : zh);
  const durationSec = record.channels[0].length / record.fs;
  const seg = record.segment;
  const source = seg
    ? t(`${record.name}（第 ${seg.number}/${seg.count} 段）`, `${record.name} (part ${seg.number}/${seg.count})`)
    : record.name;

  const baselineParts = [];
  if (record.beforeECG) baselineParts.push(t("心电校正", "ECG correction"));
  if (record.drift) baselineParts.push(record.drift.label);
  const baseline = baselineParts.length ? baselineParts.join(" + ") : t("未启用", "Off");

  const methods = [];
  for (const s of steps) methods.push(stepNameFn(s.config));
  if (applied) methods.push(stepNameFn(applied));
  const methodsText = methods.length ? methods.join(" → ") : t("未处理", "None");

  const scope = seg
    ? t(`本段 ${record.names.length} 路 · ${fmtNum(durationSec, 1)} s`, `Part · ${record.names.length} ch · ${fmtNum(durationSec, 1)} s`)
    : t(`${record.names.length} 路 · ${fmtNum(durationSec, 1)} s`, `${record.names.length} ch · ${fmtNum(durationSec, 1)} s`);

  const reviewCount = grouped?.filter(e => e.needsReview).length ?? 0;
  const review = !clean && !steps.length && !record.drift && !record.beforeECG
    ? t("尚未处理", "Pending")
    : reviewCount > 0
      ? t(`${reviewCount} 处建议复核`, `${reviewCount} to review`)
      : t("无待复核项", "Clear");

  return {
    source,
    baseline,
    methods: methodsText,
    scope,
    review,
    hasReview: reviewCount > 0,
    ready: Boolean(clean || steps.length || record.drift || record.beforeECG),
  };
}

export function eventOutcomeText(row, en = false) {
  if (!en) {
    if (row.changed) return "已处理";
    if (row.outcome === "riskRollback") return "已回退";
    return shortReason(row, false);
  }
  if (row.changed) return "Cleaned";
  if (row.outcome === "riskRollback") return "Rolled back";
  return shortReason(row, true);
}

export function eventTime({peak, start, end}) {
  return Number.isFinite(peak) ? peak : (start + end) / 2;
}
