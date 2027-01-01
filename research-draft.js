// Enumerated research goals only. Processing and thresholds stay in the local profile.
export const goals=["nrem","sleep","erp","eye","rest","tf","custom"];
const matches={
  nrem:/慢波|纺锤|非快速眼动|\bnrem\b|\bn[23]\b|slow[ -]?wave|spindle/i,
  sleep:/睡眠|睡眠分期|sleep|\brem\b/i,
  eye:/眼动追踪|眼动联合|注视|扫视|eye[ -]?track|fixation|\bfrp\b|eyelink/i,
  erp:/事件相关电位|诱发电位|\berp\b|p3(00)?|n170|oddball/i,
  rest:/静息|阿尔法|resting|alpha/i,
  tf:/时频|time[ -]?frequency|频谱分析/i
};

export function localGoal(text) {
  const hits=Object.keys(matches).filter(k=>matches[k].test(text));
  if(hits.includes("nrem") && hits.includes("sleep")) hits.splice(hits.indexOf("sleep"),1);
  return hits.length===1?hits[0]:"custom";
}

export function draft(goal,source) {
  if(!goals.includes(goal)) throw Error("Invalid research goal");
  const [,measures,protect,verify,risks]=fields(goal,(_,en)=>en);
  return {goal,study:goal==="nrem"?"sleep":goal,source,measures,protect,verify,risks};
}

function fields(goal,t) {
  return {
    nrem:[t("睡眠 / NREM","Sleep / NREM"),t("慢波形态、密度、Delta 功率","Slow-wave morphology, density and Delta power"),
      t("慢波与相关纺锤活动","Slow waves and associated spindles"),t("N2/N3 分期、分析时长与导联","N2/N3 labels, duration and leads"),
      t("过度高通、固定振幅剔除、全窗 CNN。分期和慢波密度需另外验证。","Aggressive high-pass filtering, fixed amplitude rejection and full-window CNN. Verify staging and density separately.")],
    sleep:[t("睡眠","Sleep"),t("分期内频带功率","Stage-specific band power"),t("慢波与纺锤","Slow waves and spindles"),t("分期标注与导联","Stage labels and leads"),t("全窗去噪，分期未自动核实","Full-window cleaning. Stages are unverified.")],
    erp:["ERP",t("条件振幅、潜伏期与 SME","Condition amplitude, latency and SME"),t("ERP 窗和基线","ERP window and baseline"),t("事件码、导联、参考与时间窗","Triggers, leads, references and window"),t("默认 P3 窗可能不适用，请核对。","Verify whether the default P3 window applies.")],
    eye:["Eye tracking / FRP",t("注视锁时平均","Fixation-locked average"),"FRP",t("同步点、条件、导联","Clock anchors, conditions and leads"),t("时钟漂移与重叠反应","Clock drift and overlapping responses")],
    rest:[t("静息态","Resting state"),t("Alpha 峰与空间功率","Alpha peak and spatial power"),"Alpha",t("睁闭眼条件、导联","Eyes open/closed and leads"),t("峰位偏移，肌电污染","Peak shifts and EMG contamination")],
    tf:[t("时频","Time–frequency"),t("目标频段功率","Band power"),t("事件相关节律","Event-related rhythms"),t("条件、频带和时间窗","Conditions, band and window"),t("边缘效应，未生成完整时频图","Edge effects. No full time–frequency map.")],
    custom:[t("自定义","Custom"),t("待指定","Unspecified"),t("请手动选择","Select manually"),t("研究类型、导联与目标","Study, leads and targets"),t("信息不足或目标混合，默认仅审核","Ambiguous or mixed goals. Audit only by default.")]
  }[goal];
}

export function describe(d,t) {
  return fields(d.goal,t).map((v,i)=>[t("研究","Study"),t("建议测量","Proposed measures"),t("保护","Protect"),t("核对","Verify"),t("风险","Risks")][i]+" · "+v).join("\n");
}

export function validObjective(data) {
  return data && Object.keys(data).length===1 && typeof data.objective==="string" &&
    data.objective.trim().length>0 && data.objective.length<=300;
}
