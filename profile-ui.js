import {describe} from "./research-draft.js";
import {parseEye,alignEye} from "./eye-sync.js";
import {presets,plan} from "./profile.js";
import {checkEOG} from "./eog-regression.js";

const t=(zh,en)=>document.documentElement.lang==="en"?en:zh;
const $=id=>document.getElementById("rp-"+id);
const name=id=>presets[id][document.documentElement.lang==="en"?1:0];
const fmt=v=>Number.isFinite(v)?+v.toFixed(3):"—";

export function openProfile(record,previous,dialog,execute,replacing,draft=previous?.draft) {
  const leads=record.types.flatMap((type,i)=>type==="EEG"?[i]:[]);
  const mains=[...new Set(leads.flatMap(i=>record.qc[i].lines))];
  const validEOG=checkEOG(record).valid;
  const labels=[...new Set(record.events.filter(e=>e.source!=="New Segment").map(e=>e.label))];
  const options=Object.keys(presets).map(k=>`<option value="${k}">${name(k)}</option>`).join("");
  dialog("研究场景保护",`<form id="research-profile" translate="no">
    <div id="rp-draft" hidden></div>
    <div class="rp-grid">
      <label>${t("研究场景","Study type")}<select id="rp-study" required><option value="" disabled>${t("选择研究类型","Choose study")}</option>${options}</select></label>
      <label>${t("优先保护什么","Preservation focus")}<select id="rp-target"></select></label>
    </div>

    <section class="rp-preview-box">
      <strong>${t("将执行的保护策略","Planned protection")}</strong>
      <div id="rp-preview" role="status"></div>
    </section>

    <details class="rp-fold">
      <summary>${t("核对导联与实验标记","Review channels and markers")}（<span id="rp-inventory"></span>）</summary>
      <div id="rp-names"></div>
    </details>

    <section id="rp-eye" hidden>
      <strong>EyeLink · SYNCTIME</strong>
      <label>${t("导入眼动事件 CSV / TSV","Import eye events CSV / TSV")}<input type="file" id="rp-file" accept=".csv,.tsv"></label>
      <small>type, time_ms, duration_ms, trigger, condition<br>
      ${t("按起点排序。SYNCTIME 行须有 EEG 触发码。支持 fixation、saccade、blink。仅对齐时钟，不校正注视位置或 EEG 基线。","Sort by onset. SYNCTIME rows require EEG trigger codes. Use fixation, saccade or blink. Clock alignment only. Gaze and EEG baseline are unchanged.")}</small>
      <div id="rp-sync" role="status"></div>
      <details id="rp-pairs" hidden><summary>${t("逐点核对同步触发器","Review sync pairs")}</summary><pre id="rp-anchors"></pre></details>
      <label id="rp-verify" hidden><input type="checkbox" id="rp-verified"> ${t("已核对同一被试、记录段与触发序列","I verified the participant, recording segment and trigger sequence")}</label>
      <button type="button" id="rp-remove" class="text-btn" hidden>${t("取消本次眼动融合","Remove eye data from this plan")}</button>
    </section>
    <details id="rp-more" class="rp-fold">
      <summary>${t("自定义方法、频段与保护窗","Customize method, band and windows")}</summary>
      <label>${t("处理方式","Method")}<select id="rp-method">
        <option value="observe">${t("只标记与审核，不改波形","Audit only (unchanged)")}</option>
        <option value="mix">${t("局部去除眼电（带场景保护）","Local ocular cleaning (protected)")}</option>
        <option value="50">50 Hz ${t("工频陷波","notch")}</option>
        <option value="60">60 Hz ${t("工频陷波","notch")}</option>
      </select></label>
      <div class="rp-grid">
        <label>${t("关注频段 (Hz)","Band (Hz)")}<span><input id="rp-low" type="number" required min=".5" max="29.75" step=".25" aria-label="Low Hz"> - <input id="rp-high" type="number" required min=".75" max="30" step=".25" aria-label="High Hz"></span></label>
        <label>${t("保护时间窗 (ms)","Event window (ms)")}<span><input id="rp-start" type="number" required min="-2000" max="1999" aria-label="Start ms"> - <input id="rp-end" type="number" required min="1" max="2000" aria-label="End ms"></span></label>
        <label>${t("审核通道","Audit channels")}<select multiple id="rp-leads"></select></label>
        <label>${t("实验条件","Conditions")}<select multiple id="rp-conditions"></select></label>
      </div>
      <small>${t("不选通道则默认覆盖全部 EEG。","Leaving channels unselected applies to all EEG channels.")}</small>
    </details>

    <label class="rp-confirm-row"><input type="checkbox" id="rp-confirm" required> ${t("已核对当前通道类型与实验标记","I verified channel types and event markers")}</label>
    <div class="cp-row">
      <button type="button" class="text-btn" id="rp-default">${t("恢复通用","Use default")}</button>
      <button type="button" class="text-btn" id="rp-skip">${t("取消","Cancel")}</button>
      <button class="primary-btn" id="rp-run">${t("保存设置","Save settings")}</button>
    </div>
  </form>`);

  const form=document.getElementById("research-profile");
  const types=[...new Set(record.types)];
  const names=type=>record.names.filter((_,i)=>record.types[i]===type);
  $("inventory").textContent=[record.fs+" Hz",...types.map(k=>k+" × "+names(k).length),
    t("标记","Markers")+" × "+record.events.length,t("可用 EOG","Valid EOG")+" × "+validEOG.length].join(" · ");
  $("names").textContent=types.map(k=>k+"："+names(k).join(", ")).concat(labels.length ? [t("实验标记：","Markers: ")+labels.join(" / ")] : []).join("\n");
  for (const [id,d] of Object.entries(presets)) $("target").add(new Option(d[document.documentElement.lang==="en"?3:2],id));
  for (const i of leads) $("leads").add(new Option(record.names[i],i,false,previous?.leads.includes(i)));
  let sync=previous?.eyeSync, loading=false, error="",generation=0;
  const eyeMode=()=>[$("study").value,$("target").value].includes("eye");
  function conditions(restore=false) {
    const list=eyeMode()?new Set(sync?.events.filter(e=>e.type==="fixation").map(e=>e.label)):labels;
    $("conditions").replaceChildren();
    for(const k of list) $("conditions").add(new Option(k,k,false,restore && previous?.conditions.includes(k)));
  }
  function syncStatus() {
    const why={
      size:t("文件超过 16 MiB","File exceeds 16 MiB"),
      rows:t("文件为空或超过 10 万行","Empty file or over 100,000 rows"),
      columns:t("检查列名和时间单位","Check columns and units"),
      time:t("检查时间顺序和时长","Check chronological order and durations"),
      type:t("未知事件类型","Unknown event type"),
      trigger:t("SYNCTIME 缺少 trigger","Missing SYNCTIME trigger"),
      ambiguous:t("触发码有歧义","Ambiguous trigger code"),
      anchors:t("至少需要三个同步点","At least three sync points required"),
      match:t("触发数量、顺序或编码不符","Trigger counts, order or codes differ"),
      span:t("同步跨度不足 5 秒","Sync span below 5 s"),
      drift:t("时钟漂移超过 500 ppm","Drift above 500 ppm"),
      residual:t("残差超过 5 ms 或留一误差超过 10 ms","Residual over 5 ms or leave-one-out error over 10 ms"),
      coverage:t("同步范围内没有完整事件","No complete events within sync span")
    };
    $("remove").hidden=!(sync || error || loading);
    $("verify").hidden=!sync?.ok;
    $("pairs").hidden=!sync;
    $("anchors").textContent=sync ? ["Trigger   Eye (s)   EEG (s)   Δ ms   LOO ms",
      ...sync.anchors.map(a=>[a.trigger,fmt(a.eyeSec),fmt(a.eegSec),fmt(a.errorMs),fmt(a.looMs)].join("   "))].join("\n") : "";
    const stats=sync ? [
      t("锚点 ","Anchors ")+sync.anchors.length,t("偏移 ","Offset ")+fmt(sync.offsetMs)+" ms",
      t("漂移 ","Drift ")+fmt(sync.driftPpm)+" ppm","RMS "+fmt(sync.rmsMs)+" ms",
      t("最大残差 ","Max residual ")+fmt(sync.maxErrorMs)+" ms", "LOO "+fmt(sync.maxLeaveOneOutMs)+" ms",
      t("超界排除 ","Outside span ")+sync.excluded].join(" · ")+"\n":"";
    $("sync").textContent=loading?t("读取中…","Reading…"):stats+(sync?.ok?
      t("同步检查通过 · 事件 ","Clock checks passed · events ")+sync.events.length:
      error || sync ? t("禁止融合 · ","Fusion blocked · ")+(sync?.failures.map(k=>why[k]).join(", ") || why[error] || t("格式无效","Invalid format")):
      t("未导入眼动数据，不能用普通刺激码代替注视。","No eye file. Stimulus markers cannot establish fixations."));
  }
  $("file").onchange=async()=>{
    const file=$("file").files[0];
    if(!file) return;
    const id=++generation;
    sync=null;error="";loading=true;$("verified").checked=false;
    syncStatus();preview();
    try {
      if(file.size>16*1024*1024) throw Error("size");
      const text=await file.text();
      if(id!==generation) return;
      sync=alignEye(parseEye(text),record);
    } catch(e) {if(id===generation) error=e.message;}
    if(id!==generation) return;
    loading=false;conditions();syncStatus();preview();
  };
  $("remove").onclick=()=>{
    generation++;sync=null;error="";loading=false;
    $("file").value="";$("verified").checked=false;
    conditions();syncStatus();preview();
  };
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
    conditions();
  }
  $("study").value=previous?.study ?? "rest";
  if (!previous) {
    study();
    $("study").value=draft?.study??"";
    if(draft) study();
  }
  else {
    $("target").value=previous.target;
    $("method").value=previous.notchHz??previous.method;
    [$("low").value,$("high").value]=previous.band;
    [$("start").value,$("end").value]=previous.window.map(n=>Math.round(n*1000));
  }
  conditions(true);syncStatus();
  $("study").onchange=study;
  $("target").onchange=()=>{target($("target").value);conditions();$("more").open=true;};
  function preview() {
    const study=$("study").value,how=$("method").value;
    $("target").disabled=!study;
    $("eye").hidden=!eyeMode();
    const proposed=draft && study===draft.study && $("target").value===draft.study;
    $("draft").hidden=!proposed;
    $("draft").textContent=proposed?describe(draft,t):"";
    if (!study) {
      $("run").disabled=true;
      $("preview").textContent=t("先在上方选择研究场景，这里会列出对应的保护规则。","Choose a study type above to see which protections apply.");
      return;
    }
    const p={version:"NC-RP-1",study,target:$("target").value,band:[+$("low").value,+$("high").value],
      window:[+$("start").value/1000,+$("end").value/1000],conditions:selected("conditions"),
      leads:selected("leads").length?selected("leads").map(Number):leads,
      recommended:true,method:Number(how)?"notch":how,notchHz:Number(how)||null,mains,validEOG};
    if (proposed) p.draft=draft;
    if (eyeMode() && sync?.ok) {
      p.eyeSync=sync;
      p.eyeVerified=$("verified").checked;
    }
    const invalid=!(p.band[0]<p.band[1] && p.band[1]<record.fs/2 &&
      Math.round(p.window[0]*record.fs)<Math.round(p.window[1]*record.fs)) || !!form.querySelector('input[type=number]:invalid');
    $("run").disabled=invalid || !$("confirm").checked ||
      (eyeMode() && (loading || !!error || !!sync && (!sync.ok || !$("verified").checked)));
    if (invalid) {
      $("preview").textContent=t("频段或时间窗设置无效（上限需低于采样率的一半）。","Check band and time limits (stay below Nyquist).");
      return;
    }
    const {mode,reasons,events}=plan(record,p);
    const why={
      rate:t("自动去眼电需要采样率 ≥ 125 Hz 且时长 ≥ 8 秒。","Automatic ocular cleaning requires ≥125 Hz and ≥8 s."),
      unvalidated:t("该研究场景默认只做标记审核，不自动改写波形。","This study preset runs audit-only by default."),
      eog:t("缺少通过质检的 EOG 参考，本场景保持波形原样。","No valid EOG reference found; waveforms stay unchanged."),
      events:t("当前文件没有完整的刺激时间窗。","No complete event windows found."),
      mains:t("质检未检出对应工频或采样率不支持。","No matching line-noise evidence or unsupported rate."),
      global:t("全段滤波会影响保护窗或目标频带。","Global filtering would alter protected windows or bands.")
    };
    const actionLine = mode === "auto"
      ? t(`动作：局部去除眼电，保护 ${p.band[0]}-${p.band[1]} Hz（${p.leads.length} 路 EEG）`, `Action: local ocular cleaning, protecting ${p.band[0]}-${p.band[1]} Hz (${p.leads.length} EEG ch)`)
      : mode === "filter"
        ? t(`动作：仅对有工频提示的 EEG 做 ${p.notchHz} Hz 陷波`, `Action: ${p.notchHz} Hz notch on flagged EEG only`)
        : t("动作：仅标记与审核，不改动任何波形", "Action: audit only, waveforms kept unchanged");
    const extra = [
      ...reasons.map(k => why[k]),
      (study === "rest" || p.target === "rest") && mode === "auto" && t("额外保护：Alpha 峰消失或偏移超过 0.5 Hz 时自动回退。", "Protection: rolls back if an alpha peak disappears or shifts >0.5 Hz."),
      (study === "sleep" || p.target === "sleep") && t("额外保护：慢波形态接近眨眼，睡眠场景不自动去眼电，只筛查慢波和纺锤波。", "Protection: slow waves resemble blinks; sleep preset only screens slow waves and spindles."),
      (study === "erp" || p.target === "erp") && events.length > 0 && t(`额外保护：锁定 ${events.length} 个刺激时间窗（${Math.round(p.window[0]*1000)} 到 ${Math.round(p.window[1]*1000)} ms）及刺激前 200 ms 基线。`, `Protection: locks ${events.length} event windows plus 200 ms pre-event baseline.`),
      (study === "eye" || p.target === "eye") && t("额外保护：保留注视相关电位，不做整段回归。", "Protection: retains fixation-related activity without global regression."),

    ];
    $("preview").textContent=[actionLine, ...extra].filter(Boolean).join("\n");
    return {mode,profile:{...p,reasons,confirmed:true},...(mode==="auto"?{branch:"NC-auto-Mix",strength:"adaptive"}:mode==="filter"?{notchHz:p.notchHz}:{})};
  }
  form.onchange=preview;
  form.oninput=preview;
  $("default").onclick=()=>{ document.getElementById("modal").close(); execute(null); };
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
  const p=config.profile ?? config.studyConfig.profile;
  const lines=[name(p.study)+" · "+p.band.join("-")+" Hz · "+
    (config.studyConfig?t("自定义方案","Custom plan"):config.mode==="observe"?t("仅审核，未改动波形","Audit only, unchanged"):config.mode==="auto"?t("局部眼电清洗","Local ocular cleaning"):p.notchHz+" Hz")];
  if (!audit.spatial.length) lines.push(t("频谱审核需 ≥100 Hz 且 ≥8 秒。","Spectral audit requires ≥100 Hz and ≥8 s."));
  else {
    const mean=(side,key)=>audit.spatial.reduce((s,r)=>s+r[side][key],0)/audit.spatial.length;
    const pair=key=>fmt(mean("before",key))+" → "+fmt(mean("after",key));
    lines.push(audit.starts.length+" × 8 s · "+pair("bandUv2")+" µV²");
    if(p.study==="sleep" || p.target==="sleep") lines.push("Delta "+pair("deltaUv2")+" · Sigma "+pair("sigmaUv2")+" µV²\n"+t("每通道平均候选：慢波 ","Mean candidates/ch: slow ")+pair("slow")+t("，纺锤 ","，spindle ")+pair("spindle"));
    if(p.study==="rest" || p.target==="rest") lines.push("Alpha Hz："+audit.spatial.slice(0,5).map(r=>"#"+r.ch+" "+fmt(r.before.alphaHz)+"→"+fmt(r.after.alphaHz)).join("  "));
  }
  const conditions=audit.eye?.all ?? audit.conditions;
  for (const c of conditions.slice(0,6)) lines.push(c.condition+" · "+t("完整窗 / 标记 ","Complete / marked ")+c.complete+"/"+c.total+
    (c.before?" · "+["meanUv","latencyMs","smeUv"].map((k,i)=>["µV","ms","SME µV"][i]+" "+fmt(c.before[k])+"→"+fmt(c.after[k])).join(" · "):t(" · 未评估"," · not assessed")));
  if (conditions.length) lines.push(t("不丢弃完整试次。SME 至少需要两次。","Complete trials are retained. SME needs at least two trials."));
  if(audit.eye) {
    const f=audit.eye;
    lines.push(t("眼动眨眼与 EEG 标记同时出现 ","Eye blinks with EEG marks ")+f.blinkMatches.filter(b=>b.coincident).length+"/"+f.blinkMatches.length+
      t(" · 重叠注视 "," · overlapping fixations ")+f.overlapping+t(" · 窗口超界 "," · outside span ")+f.incomplete);
    lines.push(f.comparison==="same-input"?t("FRP 仅有同一输入，未检验处理影响。","Same FRP input only. Processing impact untested."):
      t("FRP 对照导入信号与当前波形。","FRP compares imported and current signals."));
    for(const c of f.all.slice(0,6)) {
      const separate=f.isolated.find(v=>v.condition===c.condition);
      lines.push(c.condition+" · FRP Δ RMS "+fmt(c.waveformChangeRmsUv)+" µV · "+
        t("非重叠 ","isolated ")+(separate?.complete??0)+" · Δ RMS "+fmt(separate?.waveformChangeRmsUv)+" µV");
    }
    lines.push(t("重叠未做反卷积。时间一致仅提示关联。","No deconvolution. Coincidence indicates association only."));
  }
  if (p.study==="eye") lines.push(t("非 EEG 采样值完整性","Non-EEG samples unchanged")+" · "+String(audit.nonEEGIntact));
  lines.push(t("逐导联及条件明细见 JSON。代理指标不能证明神经保真。","See JSON for all leads and conditions. Proxy measures cannot establish preservation."));
  return lines.join("\n");
}
