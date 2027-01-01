import {presets,plan} from "./profile.js";
import {checkEOG} from "./eog-regression.js";

const t=(zh,en)=>document.documentElement.lang==="en"?en:zh;
const $=id=>document.getElementById("rp-"+id);
const name=id=>presets[id][document.documentElement.lang==="en"?1:0];
const fmt=v=>Number.isFinite(v)?+v.toFixed(3):"—";

export function openProfile(record,previous,dialog,execute) {
  const leads=record.types.flatMap((type,i)=>type==="EEG"?[i]:[]);
  const mains=[...new Set(leads.flatMap(i=>record.qc[i].lines))];
  const validEOG=checkEOG(record).valid;
  const labels=[...new Set(record.events.filter(e=>e.source!=="New Segment").map(e=>e.label))];
  const options=Object.keys(presets).map(k=>`<option value="${k}">${name(k)}</option>`).join("");
  dialog("研究场景保护",`<form id="research-profile" translate="no">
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
  } else {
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
      $("preview").textContent=t("先在上方选择研究场景，这里会列出对应的保护规则。","Choose a study type above to see which protections apply.");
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
  const p=config.profile;
  const lines=[name(p.study)+" · "+p.band.join("-")+" Hz · "+
    (config.mode==="observe"?t("仅审核，未改动波形","Audit only, unchanged"):config.mode==="auto"?t("局部眼电清洗","Local ocular cleaning"):p.notchHz+" Hz")];
  if (!audit.spatial.length) lines.push(t("频谱审核需 ≥100 Hz 且 ≥8 秒。","Spectral audit requires ≥100 Hz and ≥8 s."));
  else {
    const mean=(side,key)=>audit.spatial.reduce((s,r)=>s+r[side][key],0)/audit.spatial.length;
    const pair=key=>fmt(mean("before",key))+" → "+fmt(mean("after",key));
    lines.push(audit.starts.length+" × 8 s · "+pair("bandUv2")+" µV²");
    if(p.study==="sleep" || p.target==="sleep") lines.push("Delta "+pair("deltaUv2")+" · Sigma "+pair("sigmaUv2")+" µV²\n"+t("每通道平均候选：慢波 ","Mean candidates/ch: slow ")+pair("slow")+t("，纺锤 ","，spindle ")+pair("spindle"));
    if(p.study==="rest" || p.target==="rest") lines.push("Alpha Hz："+audit.spatial.slice(0,5).map(r=>"#"+r.ch+" "+fmt(r.before.alphaHz)+"→"+fmt(r.after.alphaHz)).join("  "));
  }
  for (const c of audit.conditions.slice(0,6)) lines.push(c.condition+" · "+t("完整窗/标记 ","Complete/marked ")+c.complete+"/"+c.total+
    (c.before?" · "+["meanUv","latencyMs","smeUv"].map((k,i)=>["µV","ms","SME µV"][i]+" "+fmt(c.before[k])+"→"+fmt(c.after[k])).join("  "):t(" · 未评估"," · not assessed")));
  if (p.study==="eye") lines.push(t("非 EEG 通道保持原值：","Non-EEG unchanged: ")+String(audit.nonEEGIntact));
  return lines.join("\n");
}
