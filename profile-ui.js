import {presets,plan} from "./profile.js";
import {checkEOG} from "./eog-regression.js";

const t=(zh,en)=>document.documentElement.lang==="en"?en:zh;
const $=id=>document.getElementById("rp-"+id);
const name=id=>presets[id][document.documentElement.lang==="en"?1:0];
const fmt=v=>Number.isFinite(v)?+v.toFixed(3):"—";

export function openProfile(record,previous,dialog,execute,replacing) {
  const leads=record.types.flatMap((type,i)=>type==="EEG"?[i]:[]);
  const mains=[...new Set(leads.flatMap(i=>record.qc[i].lines))];
  const validEOG=checkEOG(record).valid;
  const labels=[...new Set(record.events.filter(e=>e.source!=="New Segment").map(e=>e.label))];
  const flagged=leads.filter(i=>record.qc[i].flags.length).length;
  const large=leads.filter(i=>record.qc[i].localQC?.some(q=>q.level===1 || q.level===2)).length;
  const options=Object.keys(presets).map(k=>`<option value="${k}">${name(k)}</option>`).join("");
  dialog("研究配置",`<form id="research-profile" translate="no">
    <div class="rp-grid">
    <label>1 · ${t("你在研究什么？","Study")}<select id="rp-study" required><option value="" disabled>${t("请选择","Choose study")}</option>${options}</select></label>
    <label>2 · ${t("优先保护什么？","Preservation target")}<select id="rp-target"></select></label>
    </div>
    <strong>3 · ${t("核对导联、参考与事件","Verify channels, references and markers")}</strong>
    <div id="rp-inventory"></div>
    <details><summary>${t("查看通道与事件标签","Review channels and event labels")}</summary><div id="rp-names"></div></details>
    <label><input type="checkbox" id="rp-confirm" required> ${t("已核对类型与标记。如有误，请重新导入校正。","I verified types and markers. Reimport to correct assignments.")}</label>
    <details id="rp-more"><summary>${t("进阶 · 方法、频段、导联与条件","Advanced · method, band, leads and conditions")}</summary>
    <label>${t("处理方式","Method")}<select id="rp-method">
      <option value="observe">${t("只检测与审核","Detection and audit only")}</option>
      <option value="mix">Mix-F · ${t("实验性局部眼电校正","Experimental local ocular correction")}</option>
      <option value="50">50 Hz ${t("陷波","notch")}</option><option value="60">60 Hz ${t("陷波","notch")}</option>
    </select></label>
    <div class="rp-grid">
    <label>${t("关注频段 Hz","Band Hz")}<span><input id="rp-low" type="number" required min=".5" max="29.75" step=".25" aria-label="Low Hz"> – <input id="rp-high" type="number" required min=".75" max="30" step=".25" aria-label="High Hz"></span></label>
    <label>${t("事件窗 ms","Event window ms")}<span><input id="rp-start" type="number" required min="-2000" max="1999" aria-label="Start ms"> – <input id="rp-end" type="number" required min="1" max="2000" aria-label="End ms"></span></label>
    <label>${t("审核导联","Audit leads")}<select multiple id="rp-leads"></select></label>
    <label>${t("实验条件","Conditions")}<select multiple id="rp-conditions"></select></label>
    </div><small>${t("不选导联即审核全部 EEG。ERP、FRP 和时频默认包含全部标记，其余模式选中条件才启用事件保护。","No lead selection means all EEG. ERP, FRP and time–frequency use all markers by default. Other modes protect events only for selected conditions.")}</small></details>
    <section><strong>${t("计划预览","Plan preview")} · NC-RP-1</strong><div id="rp-preview" role="status"></div></section>
    <div class="cp-row"><button type="button" class="text-btn" id="rp-skip">${t("暂不配置","Skip")}</button>
    <button class="primary-btn" id="rp-run">${t("确认并运行","Confirm and run")}</button></div>
  </form>`);
  const form=document.getElementById("research-profile");
  const types=[...new Set(record.types)];
  const names=type=>record.names.filter((_,i)=>record.types[i]===type);
  $("inventory").textContent=[record.fs+" Hz",...types.map(k=>k+" × "+names(k).length),
    t("事件","Events")+" × "+record.events.length,t("全段可用 EOG","Full-record EOG")+" × "+validEOG.length].join(" · ");
  $("names").textContent=types.map(k=>k+" · "+names(k).join(", ")).concat(labels.join(" / ")).join("\n");
  for (const [id,d] of Object.entries(presets)) $("target").add(new Option(d[document.documentElement.lang==="en"?3:2],id));
  for (const i of leads) $("leads").add(new Option(record.names[i],i,false,previous?.leads.includes(i)));
  for (const label of labels) $("conditions").add(new Option(label,label,false,previous?.conditions.includes(label)));
  const selected=id=>Array.from($(id).selectedOptions,o=>o.value);
  function target(id) {
    const d=presets[id];
    $("target").value=id;
    $("low").value=d[4];$("high").value=d[5];
    $("start").value=d[6]*1000;$("end").value=d[7]*1000;
  }
  function study() {
    const id=$("study").value;
    target(id);
    $("method").value=["erp","rest","tf"].includes(id)?"mix":"observe";
    $("more").open=id==="custom";
    $("conditions").selectedIndex=-1;
  }
  $("study").value=previous?.study ?? "rest";
  if (!previous) {
    study();
    $("study").value="";
  }
  else {
    $("target").value=previous.target;
    $("method").value=previous.notchHz??previous.method;
    [$("low").value,$("high").value]=previous.band;
    [$("start").value,$("end").value]=previous.window.map(n=>Math.round(n*1000));
  }
  $("study").onchange=study;
  $("target").onchange=()=>{target($("target").value);$("more").open=true;};
  function preview() {
    const study=$("study").value,how=$("method").value;
    $("target").disabled=!study;
    if (!study) {
      $("run").disabled=true;
      $("preview").textContent=t("选择研究类型后显示建议和限制。","Choose a study to see the proposed steps and limits.");
      return;
    }
    const p={version:"NC-RP-1",study,target:$("target").value,band:[+$("low").value,+$("high").value],
      window:[+$("start").value/1000,+$("end").value/1000],conditions:selected("conditions"),
      leads:selected("leads").length?selected("leads").map(Number):leads,
      method:Number(how)?"notch":how,notchHz:Number(how)||null,mains,validEOG};
    const invalid=!(p.band[0]<p.band[1] && p.band[1]<record.fs/2 &&
      Math.round(p.window[0]*record.fs)<Math.round(p.window[1]*record.fs)) || !!form.querySelector('input[type=number]:invalid');
    $("run").disabled=invalid || !$("confirm").checked;
    if (invalid) {
      $("preview").textContent=t("请检查进阶频段与时间窗。上限须低于 Nyquist 频率。","Check band and time limits. Stay below Nyquist.");
      return;
    }
    const {mode,reasons,events}=plan(record,p);
    const why={
      rate:t("Mix 需 ≥125 Hz 且 ≥8 秒。","Mix needs ≥125 Hz and ≥8 s."),
      unvalidated:t("该研究类型未验证 Mix。","Mix is unvalidated for this study."),
      eog:t("缺少通过全段筛查的 EOG。","No EOG passed full-record QC."),
      events:t("缺少完整事件窗。","No complete event windows."),
      mains:t("质检无对应工频证据或采样率不支持。","No matching line-noise evidence or unsupported rate."),
      global:t("全段滤波会影响保护窗或目标频带。","Global filtering affects protected windows or bands.")};
    const lines=[
      name(study)+" · "+$("target").selectedOptions[0].text+" · "+p.band.join("–")+" Hz · "+p.leads.length+" EEG",
      t("质检与标记 → ","QC and marking → ")+(mode==="auto"?t("局部 Mix-F 试算 → 原护栏与研究审核","Local Mix-F trials → original and study checks"):mode==="filter"?p.notchHz+t(" Hz 陷波（仅报警 EEG）→ 审核"," Hz notch on flagged EEG only → audit"):t("仅审核，保留全部波形","Audit only, retain all signals")),
      ...reasons.map(k=>why[k]),
      mode==="auto" && (study==="erp" || p.target==="erp") && t("仅可靠 EOG 与额区成对、同区同步同时支持时试算。","Require reliable EOG and paired frontal and regional synchrony."),
      mode==="auto" && (study!=="erp" || p.target!=="erp") && t("候选上下文目标频带变化超过 ±1 dB 则拒绝。","Reject candidate context band changes beyond ±1 dB."),
      (study==="rest" || p.target==="rest") && t("复核空间功率。Mix 不允许已有 Alpha 峰消失或偏移超过 0.5 Hz。","Review spatial power. Mix blocks loss of existing alpha peaks or shifts over 0.5 Hz."),
      (study==="sleep" || p.target==="sleep") && t("慢波可能类似眼电。只筛查慢波、纺锤波和 Delta，不自动去眼电。K 复合波与分期一致性未评估。","Slow waves can resemble blinks. Screen slow waves, spindles and Delta. No automatic ocular removal. K-complexes and staging agreement are unassessed."),
      (study==="eye" || p.target==="eye") && t("保留注视相关信号，不做整段回归。请核对注视标记和外部眼动时钟。","Preserve fixation responses without global regression. Check fixation markers and external clock alignment."),
      events.length?t("保护事件","Protected events")+" × "+events.length+" · "+p.window.map(n=>Math.round(n*1000)).join(" … ")+" ms "+t("及刺激前 200 ms 基线。","plus a 200 ms pre-event baseline."):["erp","tf","eye"].includes(study)&&t("无可审核条件。","No conditions available."),
      flagged>0 && t("质检提示 ","QC flags ")+flagged+"/"+leads.length+" EEG · "+t("局部大振幅待查 ","Review local amplitude ")+large,
      record.fs<125 && t("原生采样率不支持智能 Mix。","Native rate unsupported by Smart Mix."),
      !reasons.length && mode==="observe" && t("此计划不调用 CNN。","This plan does not run a CNN."),
      mains.length>0 && t("工频提示 ","Line noise ")+mains.join("/")+" Hz",
      t("肌电与运动线索仅复核，ICA 需手动确认。保留全部通道。实验性规则。","Review muscle and motion cues manually. ICA needs confirmation. All channels retained. Experimental rules."),
      replacing && t("将替换本步试算。若要叠加，请先用此结果继续。","Replaces current trial. Use result as input first to append.")
    ];
    $("preview").textContent=lines.filter(Boolean).join("\n");
    return {mode,profile:{...p,reasons,confirmed:true},...(mode==="auto"?{branch:"NC-auto-Mix",strength:"adaptive"}:mode==="filter"?{notchHz:p.notchHz}:{})};
  }
  form.onchange=preview;
  form.oninput=preview;
  $("skip").onclick=()=>document.getElementById("modal").close();
  form.onsubmit=e=>{
    e.preventDefault();
    const config=preview();
    if (!config || $("run").disabled) return;
    document.getElementById("modal").close();
    execute(config);
  };
  preview();
}

export function profileResult(config,audit) {
  const p=config.profile;
  const lines=[name(p.study)+" · "+p.version+" · "+p.band.join("–")+" Hz · "+
    (config.mode==="observe"?t("仅审核，未修改","Audit only, unchanged"):config.mode==="auto"?"Mix-F":p.notchHz+" Hz")];
  if (!audit.spatial.length) lines.push(t("频谱审核需 ≥100 Hz 且 ≥8 秒。","Spectral audit requires ≥100 Hz and ≥8 s."));
  else {
    const mean=(side,key)=>audit.spatial.reduce((s,r)=>s+r[side][key],0)/audit.spatial.length;
    const pair=key=>fmt(mean("before",key))+" → "+fmt(mean("after",key));
    lines.push(audit.starts.length+" × 8 s · "+pair("bandUv2")+" µV²");
    if(p.study==="sleep" || p.target==="sleep") lines.push("Delta "+pair("deltaUv2")+" · Sigma "+pair("sigmaUv2")+" µV²\n"+t("每导联平均候选 · 慢波 ","Mean candidates per lead · slow ")+pair("slow")+t(" · 纺锤 "," · spindle ")+pair("spindle")+t("。K 复合波与分期未评估。"," · K-complexes and staging not assessed."));
    if(p.study==="rest" || p.target==="rest") lines.push("Alpha Hz · "+audit.spatial.slice(0,5).map(r=>"#"+r.ch+" "+fmt(r.before.alphaHz)+"→"+fmt(r.after.alphaHz)).join(" · "));
  }
  for (const c of audit.conditions.slice(0,6)) lines.push(c.condition+" · "+t("完整窗 / 标记 ","Complete / marked ")+c.complete+"/"+c.total+
    (c.before?" · "+["meanUv","latencyMs","smeUv"].map((k,i)=>["µV","ms","SME µV"][i]+" "+fmt(c.before[k])+"→"+fmt(c.after[k])).join(" · "):t(" · 未评估"," · not assessed")));
  if (audit.conditions.length) lines.push(t("不丢弃完整试次。SME 至少需要两次。","Complete trials are retained. SME needs at least two trials."));
  if (p.study==="eye") lines.push(t("非 EEG 采样值完整性","Non-EEG samples unchanged")+" · "+String(audit.nonEEGIntact));
  lines.push(t("逐导联及条件明细见 JSON。代理指标不能证明神经保真。","See JSON for all leads and conditions. Proxy measures cannot establish preservation."));
  return lines.join("\n");
}
