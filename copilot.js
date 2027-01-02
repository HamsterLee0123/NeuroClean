// Summary validation is separate from optional free-text chat.
export function intent(text) {
  const task = /报告|methods|report|limitations/i.test(text) ? "report" :
    /参考|reference/i.test(text) ? "advice" :
    /为什么|为何|保护|没去|保留|why|delta|blink|rejected/i.test(text) ? "event" : "advice";
  const goal = /慢波|睡眠|纺锤|sleep|slow.wave|spindle/i.test(text) ? "sleep" :
    /erp|诱发|事件相关/i.test(text) ? "ERP" :
    /眼电|眨眼|blink|eog/i.test(text) ? "ocular" : "general";
  return {task, goal};
}

const issues = { "局部大振幅":"large", "局部振幅过大":"extreme", "疑似削顶":"clipped",
  "疑似平直":"flat", "平直":"flat", "触及量程":"rail", "异常振幅":"extreme",
  "冗余参考":"duplicate", "线性冗余":"redundant" };
const number = x => Number.isFinite(x) ? +x.toPrecision(5) : null;

export function qcSummary(record, eog) {
  const eeg = record.types.flatMap((t,i)=>t === "EEG" ? [i] : []);
  return { fsHz:record.fs, eeg:eeg.length, bad:record.types.filter(t=>t==="BAD").length,
    flaggedEEG:eeg.filter(i=>record.qc[i].flags.length).length,
    fullRecordEOG:eog.valid.length,
    eogExcluded:eog.excluded.map(e=>Object.hasOwn(issues,e.reason) ? issues[e.reason] : "other") };
}

// No event times, channel labels, annotations, sample arrays or complete logs.
export function eventSummary({row:e, group, policy}) {
  const before = group.windows?.find(w=>w.start===e.window)?.before;
  return {
    kind:e.type, decision:e.reason, outcome:e.outcome, rhythms:[...new Set(e.rhythms)],
    screeningR:number(e.reference?.r), spatialR:number(e.spatial),
    nsrDb:number(before?.[e.type==="blink" ? "eog" : "emg"]), nsrLimitDb:number(policy.nsrDb),
    limitDb:number(policy.maxChangeDb), appliedPct:number(e.strength),
    changeRmsUv:number(e.modification?.rmsUv),
    attempts:e.attempts?.map(a=>({pct:a.strength, failed:[...new Set(a.failed)],
      deltaDb:number(a.db?.Delta), adjustedDeltaDb:number(a.backgroundDeltaDb),
      projectionBeforeUv:number(a.projection?.[0]), projectionAfterUv:number(a.projection?.[1])})),
  };
}

export function stepSummary({config:c, metrics, log}) {
  const s = {method:c.mode, changeRmsUv:number(metrics?.removed)};
  if (c.mode==="auto" && log) {
    const p = log.policy;
    Object.assign(s,{branch:p.id, model:p.denoiser, epoch:p.epoch, guard:p.fidelity,
      maxChangeDb:p.maxChangeDb, nsrLimitDb:p.nsrDb, trials:log.funnel?.trials,
      skipped:log.skipped.length, changedSamples:log.changed, affectedEEG:log.affected,
      rollbacks:log.funnel?.decisions.rollback ?? 0});
  }
  if (c.mode==="filter") Object.assign(s,{highpassHz:c.highpassHz,lowpassHz:c.lowpassHz,notchHz:c.notchHz});
  if (c.mode==="ica") Object.assign(s,{rank:c.rank,components:c.components,excludedCount:c.exclude?.length});
  if (c.mode==="targeted") Object.assign(s,{targets:c.targets, strengthPct:c.strength,lagged:c.lagged});
  if (c.mode==="eog") Object.assign(s,{byEvent:c.byEvent, references:metrics?.eogRegression?.rank});
  return s;
}

// Reject unexpected keys, strings and arrays before preview AND at the proxy.
// A newer algorithm needs an explicit schema update before being sent.
const keys = new Set((`task goal qc event steps baseline importECG fsHz eeg bad flaggedEEG fullRecordEOG eogExcluded
kind decision outcome rhythms screeningR spatialR nsrDb nsrLimitDb limitDb appliedPct changeRmsUv attempts pct
failed deltaDb adjustedDeltaDb projectionBeforeUv projectionAfterUv method branch model epoch guard maxChangeDb
trials skipped changedSamples affectedEEG rollbacks highpassHz lowpassHz notchHz rank components excludedCount
targets strengthPct lagged byEvent references visibleEEG seconds inputRmsUv outputRmsUv differenceRmsUv`).split(/\s+/));
const codes = new Set((`event advice report sleep ERP ocular general large extreme clipped flat rail duplicate redundant other
observe profileBand profileEOG profileWindow blink muscle slow spindle alpha localQC persistent protectedPeak unresolvedHigh unsupported mixed emgReference mixEyeOnly mixBoundary
mixEvidence weak rhythm rollback apply unchanged modifiedUncertain referenceImproved riskRollback Delta Theta Alpha Sigma Beta
Gamma localAlpha localSigma localBeta locallowGamma highChange reference projection residual newPeak morphology boundary neighbor
spatial peak eog emg auto filter ica targeted drift spike ecg mains off dc linear hp01 hp05 EMG-HP25-1 EOG-adjusted-1 NC-auto-Mix NC-auto-2.4`).split(/\s+/));
export function safePacket(packet) {
  function valid(v) {
    if (v===null || typeof v==="boolean" || Number.isFinite(v)) return true;
    if (typeof v==="string") return codes.has(v) || ["NC-Mix-1 CNN-F","NC-Real-1 CNN-F"].includes(v);
    if (Array.isArray(v)) return v.length<=256 && v.every(item=>typeof item!=="number" && valid(item));
    return typeof v==="object" && Object.entries(v).every(([k,x])=>keys.has(k) && valid(x));
  }
  return ["advice","event","report"].includes(packet?.task) &&
    ["sleep","ERP","ocular","general"].includes(packet.goal) &&
    Number.isFinite(packet.qc?.fsHz) && Array.isArray(packet.qc.eogExcluded) &&
    (packet.task!=="event" || typeof packet.event?.decision==="string") &&
    (packet.steps===undefined || Array.isArray(packet.steps)) && valid(packet);
}

// The model can compose an explanation only from applicable, reviewed statements.
// Their numbers and the local links are always rendered directly from evidence.
export function explanations({goal, qc:q, event:e, steps=[]}) {
  const lines=[];
  const add=(zh,en)=>lines.push([zh,en]);
  if (e) {
    if (e.decision==="rhythm") add("候选与受保护节律重叠，在试算前即保留。节律候选仍需人工确认。","A candidate rhythm overlapped the event. The input was retained before reconstruction. Confirm the rhythm manually.");
    if (e.decision==="localQC") add("局部质检触发保护。先排查接触不良、平直和量程问题，不宜强行重建。","Local QC blocked correction. Check contact, flat traces and acquisition range before considering reconstruction.");
    if (e.decision==="mixed") add("不同来源的线索重叠，无法可靠分开，保留原波形供复核。","Overlapping artifact cues could not be separated reliably. Review the retained input.");
    if (["persistent","protectedPeak","unresolvedHigh","emgReference","mixEyeOnly"].includes(e.decision)) add("该标记不满足自动校正条件。请检查稳定谱峰、肌电与设备噪声，避免误删高频脑活动。","This mark was ineligible for automatic correction. Review stable spectral peaks, muscle activity and equipment noise.");
    if (e.attempts?.some(a=>a.failed.includes("morphology"))) add("部分校正强度会改变节律形态或时长。请对照原始波形和差值。","At least one strength failed the rhythm shape or duration check. Review candidate timing and the removed signal. Neural loss is not established.");
    if (e.decision==="weak") add("TCN 估计未达到门槛或不可用。噪信比不是眼电发生概率。","The TCN estimate was unavailable or below threshold. NSR is not an artifact probability.");
    if (["mixEvidence","unsupported","mixBoundary"].includes(e.decision)) add("事件证据或边界不足。请对照额前同步和独立眼电，不能据此排除眨眼。","Evidence or boundaries were insufficient. Review frontal synchrony and independent EOG. A blink remains possible.");
    if (e.attempts?.some(a=>a.failed.includes("Delta"))) add("至少一档触发 Delta 保护。对照原始和扣除眼电投影后的变化，功率下降本身不能证明慢波损失。","At least one strength failed the Delta check. Compare raw and available EOG-adjusted changes. A decrease alone does not establish slow-wave loss.");
    if (e.decision==="rollback") add("没有试算档位通过全部检查。逐档查看失败项，不能将回退计为成功清洗。","No tested strength passed all checks. Inspect failures by strength. A rollback is not successful cleaning.");
    if (e.decision==="apply") add("请用未参与筛选的参考通道检查校正后的眼电残留。","A local correction was written. Review the removed signal and a held-out reference. Lower correlation alone does not establish removal.");
  }
  if (q.flaggedEEG || q.bad) add("先复核坏导联、局部异常和参考设置。","Review bad channels, local anomalies and referencing. A QC flag need not invalidate a whole lead.");
  if (!q.fullRecordEOG) add("全段回归没有可用 EOG。分段可用性需另查，额区同步不能充当独立验证。","No EOG passed whole-record regression screening. Local usability may differ. Frontal synchrony is not independent validation.");
  if (q.eogExcluded.length) add("复核眼电排除原因。平直或削顶会破坏波形，冗余参考不能提供独立证据。","Review EOG exclusions. Flat or clipped traces lose waveform information. Redundant references do not provide independent evidence.");
  if (q.fsHz<125) add("原生采样率低于智能 Mix 的要求。插值不能替代原生验证。","Native sampling is below the Smart Mix requirement. Interpolation cannot establish native-rate validity.");
  if (goal==="sleep") add("慢波研究应保留未滤波对照，避免重复高通和去趋势。配对复核慢波幅度、时序与纺锤波。","Keep an unfiltered sleep control. Avoid repeated high-pass filtering and detrending. Compare slow-wave amplitude, timing and spindles.");
  if (goal==="ERP") add("ERP 研究需检查滤波边缘和刺激前基线，比较各条件试次数及锁时平均。","Check filter edges and prestimulus baselines. Compare trial counts and time-locked averages by ERP condition.");
  if (q.fullRecordEOG) add("有可靠同步眼电时可试算回归。另留事件验证，防止误减眼动同步的脑活动。","Consider regression with reliable synchronous EOG. Reserve separate events to check for removal of eye-movement-locked neural activity.");
  if (goal==="ocular") add("用独立眨眼锁时平均与未污染区改动共同评价，避免只按峰峰值降幅选方法。","Compare independent blink-locked averages alongside changes outside affected regions. Avoid ranking methods by peak-to-peak reduction alone.");
  if (steps.some(s=>s.rollbacks)) add("回退事件仍需复核。分别报告处理覆盖与残留，不把保留原样视为清洗成功。","Review rolled-back events. Report coverage and residual artifacts separately. Unchanged input does not count as successful removal.");
  if (!e) {
    add("滤波可减少带外噪声，也可能削弱目标节律。按研究频段选择截止点，先比较原始波形。","Filtering can reduce out-of-band noise and attenuate target rhythms. Compare unfiltered traces before choosing cutoffs.");
    if (q.eeg>=2) add("ICA 可分离空间来源，也可能混合神经活动。结合拓扑、频谱和移除预览复核，勿仅按 EOG 相关删除。","ICA may separate spatial sources but can also mix neural activity. Inspect maps, spectra and removal previews before excluding components.");
    add("智能 Mix 仅对证据充分的疑似眼电试算，可能漏检。使用相同事件比较清洗前后和未修改区。","Smart Mix selectively tests suspected ocular events and can miss artifacts. Compare identical events and untouched regions.");
  }
  if (!lines.length) add("对照原始波形和差值，检查改动范围。","Compare the input and difference traces to check the extent of edits.");
  return lines;
}

function changes(input, output, types, fs) {
  let first=Infinity, end=0, samples=0, leads=0;
  for (const [i,x] of input.entries()) {
    if (types[i]!=="EEG") continue;
    const y=output[i], previous=samples;
    for (let j=0;j<x.length;j++) if (x[j]!==y[j]) {
      first=Math.min(first,j);
      end=Math.max(end,j+1);
      samples++;
    }
    if (samples>previous) leads++;
  }
  return samples ? `${samples} EEG sample values changed across ${leads} leads. The first-to-last change spanned [${first/fs}, ${end/fs}) s, potentially with gaps.` : "No EEG samples changed.";
}

function method({config:c, log, metrics}) {
  const p=log?.policy;
  if (c.mode==="observe") return "Only annotations and QC were requested.";
  if (p) {
    const trials=log.funnel?.trials ?? log.groups.reduce((n,g)=>n+g.rows.filter(e=>e.attempts).length,0);
    const rollbacks=log.groups.reduce((n,g)=>n+g.rows.filter(e=>e.reason==="rollback").length,0);
    if (p.emgOnly) return `Experimental EMG-HP25-1 used local regression against a synchronous EMG reference high-pass filtered at 25 Hz. Tested ${trials} segments, rolled back ${rollbacks} and changed ${log.changed} samples. No CNN reconstruction was used.`;
    return `${p.id} was configured with ${p.detector} for screening and ${p.denoiser} (epoch ${p.epoch}) for reconstruction.${p.emgRegression ? " EMG bursts were assessed separately by experimental local regression against a synchronous EMG reference high-pass filtered at 25 Hz." : ""} Settings included strengths of ${p.strengths.join("/")}%, an NSR threshold of ${p.nsrDb} dB and a band-change limit of ${p.maxChangeDb} dB (${p.fidelity ?? "original guard"}). Lead segments tested, ${trials}. Skipped leads, ${log.skipped.length}. Rolled-back segments, ${rollbacks}.`;
  }
  if (c.mode==="filter") return "Forward-backward filtering (second order per direction) used "+
    [c.highpassHz && c.highpassHz+" Hz high-pass",c.lowpassHz && c.lowpassHz+" Hz low-pass",c.notchHz && c.notchHz+" Hz notch (Q=35)"].filter(Boolean).join(", then ")+".";
  if (c.mode==="ica") return `${c.mne?"MNE ICA":"Browser FastICA"} excluded ICs ${c.exclude?.join(", ") || "none"}.`+
    (c.fit ? ` The fit used ${c.fit.join("–")} s at rank ${c.rank} with ${c.components} components.` : "");
  if (c.mode==="eog") return `Multivariate EOG regression used ${metrics?.eogRegression?.rank ?? "unrecorded"} references and ${c.byEvent?"blink-event":"whole-segment"} fitting.`;
  if (c.mode==="targeted") return `Targeted correction (${c.targets.join(", ")}${c.lagged?", lagged":""}) used ${c.strength}% strength.`;
  return "Recorded processing method was "+c.mode+".";
}

// Local only. Count actual sample differences, not the extent of a detector mask.
export function reportText(record, pipeline, output, q) {
  const {fs,types,beforeECG,beforeDrift,drift}=record;
  const methods=[`The analyzed segment contained ${q.eeg} EEG leads sampled at ${fs} Hz for ${record.channels[0].length/fs} s. EEG values were processed in µV.`];
  const initial=pipeline[0]?.record.channels ?? record.channels;
  if (beforeECG) methods.push("ECG-OLS-v1 was applied at import. "+changes(beforeECG,beforeDrift?.channels ?? initial,types,fs));
  if (beforeDrift) methods.push("Baseline correction used "+drift.method+(drift.hz ? " at "+drift.hz+" Hz":"")+". "+changes(beforeDrift.channels,initial,types,fs));
  pipeline.forEach((step,i)=>{
    const y=pipeline[i+1]?.record.channels ?? output;
    if (step.config.profile) {
      const profile=step.config.profile;
      if (profile.draft?.goal==="nrem") methods.push("The intended analysis concerned NREM slow waves and associated spindles. The profile did not verify stages or measure slow-wave density.");
      methods.push(`Research profile ${profile.version} (${profile.study}) targeted ${profile.band.join("–")} Hz. Event windows were set to ${profile.window.join(" to ")} s. Profile rules are exploratory.`);
    }
    methods.push(method(step)+" "+changes(step.record.channels,y,types,fs)+
      (Number.isFinite(step.metrics?.removed) ? " RMS change was "+number(step.metrics.removed)+" µV." : ""));
  });
  if (methods.length===1) methods.push("No correction was recorded.");
  const notes=[`Current input QC flagged ${q.flaggedEEG} EEG leads. ${q.bad} leads were marked bad. ${q.fullRecordEOG} EOG leads passed whole-record screening.`];
  if (q.eogExcluded.length) notes.push("EOG exclusion codes were "+q.eogExcluded.join(", ")+".");
  if (record.sample) notes.push("This was a synthetic demonstration.");
  const intervals=[];
  pipeline.forEach(({log},i)=>{
    if (log?.ranges?.length) {
      intervals.push("Step "+(i+1)+"  changed intervals in seconds [start, end), zero-based channel index");
      for (const r of log.ranges) intervals.push(`ch ${r.ch}  [${r.first/fs}, ${r.end/fs})`);
    }
  });
  const report=["Methods",methods.join("\n\n"),"QC Summary",notes.join(" "),"Limitations",
    "Changes are measured against each step's input. Time bounds are relative to this segment. Artifact markers and spectral changes cannot establish neural preservation. Review flagged intervals, unmodified events and removed components before interpretation."];
  if (intervals.length) report.push(intervals.join("\n"));
  return report.join("\n\n");
}

export function selectReview(ids, lines, english) {
  if (!Array.isArray(ids) || !ids.length || ids.length>3 || new Set(ids).size!==ids.length ||
      ids.some(i=>!Number.isInteger(i) || i<0 || i>=lines.length)) throw Error("Invalid selection");
  return ids.map(i=>lines[i][english?1:0]).join("\n\n");
}
