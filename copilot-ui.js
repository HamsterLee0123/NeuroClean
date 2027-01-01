import {humanRowSummary} from "./workbench-review.js";
import {localGoal,draft,describe} from "./research-draft.js";
import {chatPanel,bindChat} from "./chat-ui.js";
import {currentAPI} from "./api-settings.js";
import {checkEOG} from "./eog-regression.js";
import {labels} from "./audit.js";
import {translate} from "./i18n.js";
import {intent,qcSummary,eventSummary,stepSummary,safePacket,explanations,reportText,selectReview} from "./copilot.js";

const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" })[c]);

export function openCopilot({record, pipeline, output, channel, time, offset, windowSeconds, dialog, locate, evidence, download, openSettings, focusEntry, propose}) {
  const $=id=>document.getElementById("cp-"+id);
  const en=document.documentElement.lang==="en";
  const t=(zh,eng)=>en?eng:zh;
  const log=pipeline.at(-1)?.log;
  const source=pipeline.at(-1)?.record;
  const eog=checkEOG(record);
  const qc=qcSummary(record,eog);
  const events=(log?.groups ?? []).flatMap(group=>group.rows.map(row=>({row,group,policy:log.policy})));
  const api=currentAPI(), enabled=Boolean(api?.ready);
  const providerLabel = enabled ? `${api.provider.toUpperCase()} · ${api.model}` : t("尚未配置模型","API not configured");

  dialog("科研助手",`<div id="copilot" translate="no">
    <div class="cp-banner ${enabled ? "connected" : ""}">
      <div class="cp-banner-info">
        <span class="cp-dot"></span>
        <strong>${esc(providerLabel)}</strong>
      </div>
      ${openSettings ? `<button type="button" class="outline-btn" id="cp-open-api">${t("API 设置","API settings")}</button>` : ""}
    </div>

    <div class="cp-tabs" role="tablist">
      <button type="button" role="tab" id="cp-tab-chat" data-cp-tab="chat" aria-selected="true">${t("向 AI 提问","Ask AI")}</button>
      <button type="button" role="tab" id="cp-tab-local" data-cp-tab="local" aria-selected="false">${t("本地摘要与草稿","Summary & Methods")}</button>
    </div>

    <details class="cp-context-fold" id="cp-context-fold">
      <summary><span id="cp-context-summary">${t("问答上下文","Context")}</span></summary>
      <div class="cp-context-bar">
        <label>${t("研究目的","Study goal")}
          <select id="cp-goal">
            <option value="general">${t("一般脑电分析","General EEG")}</option>
            <option value="sleep">${t("睡眠慢波","Sleep slow waves")}</option>
            <option value="ERP">ERP</option>
            <option value="ocular">${t("眼电研究","Ocular study")}</option>
          </select>
        </label>
        <div id="cp-picker" class="cp-picker">
          <label>${t("关联片段","Focused segment")}
            <select id="cp-event"></select>
          </label>
          <div class="cp-picker-actions">
            <button type="button" class="text-btn" id="cp-locate">${t("跳到波形","Show in waveform")}</button>
            <button type="button" class="text-btn" id="cp-evidence">${t("查看决策日志","Decision log")}</button>
          </div>
        </div>
      </div>
    </details>

    <div id="cp-pane-chat" class="cp-pane">
      ${!enabled ? `<div class="cp-setup-tip">
        <p>${t("连接 DeepSeek、Gemini、OpenRouter 或 OpenAI 兼容接口后，可直接围绕当前指标和处理结果提问。仅发送脱敏摘要，不传原始波形。","Connect DeepSeek, Gemini, OpenRouter or any OpenAI-compatible API to ask about current metrics and decisions. Only de-identified summaries are sent.")}</p>
        ${openSettings ? `<button type="button" class="primary-btn" id="cp-setup-api">${t("配置 API","Configure API")}</button>` : ""}
      </div>` : ""}
      ${chatPanel(t)}
    </div>

    <div id="cp-pane-local" class="cp-pane" hidden>
      <div class="cp-local-bar">
        <select id="cp-task" aria-label="${t("内容类型","Content")}">
          <option value="event">${t("当前片段说明","Segment explanation")}</option>
          <option value="advice">${t("处理与复核建议","Review notes")}</option>
          <option value="report">${t("英文 Methods 草稿","English Methods draft")}</option>
        </select>
        <button type="button" class="primary-btn cp-dl-btn" id="cp-download">${t("下载英文草稿 (.txt)","Download (.txt)")}</button>
      </div>
    <button class="text-btn" id="cp-methods" hidden>${t("预览英文 Methods 起草请求","Preview Methods drafting request")}</button>
      <div id="cp-local"></div>
      <div id="cp-answer" role="status"></div>
      <details class="cp-legacy-tools">
        <summary>${t("研究配置与复核重点","Offline keyword match & priority picker")}</summary>
        <form id="cp-form" class="cp-match-form">
          <input id="cp-question" maxlength="300" aria-label="${t("关键词","Keywords")}" placeholder="${t("输入关键词，如：睡眠慢波、参考","Keywords, e.g. slow waves, reference")}">
          <button class="outline-btn">${t("匹配","Match")}</button>
        </form>
    <div class="cp-row">
      <button class="outline-btn" id="cp-draft">${t("生成研究配置","Draft research profile")}</button>
      <button class="text-btn" id="cp-use" hidden>${t("带入研究配置并核对","Review in research profile")} ↗</button>
    </div>
    <div id="cp-plan" role="status" hidden></div>
    <details id="cp-cloud" hidden><summary>${t("用模型识别研究目的","Optional · classify with LLM")}</summary>
      <small>${t("仅发送下方文字，不附 EEG、文件或处理记录。请移除标识信息。可能计费。","Only the text below is sent. No EEG, files or processing history. Remove identifiers. Charges may apply.")}</small>
      <pre id="cp-objective"></pre>
      <button class="outline-btn" id="cp-classify">${t("确认发送研究目的","Confirm and send objective")}</button>
      <div role="status" id="cp-result"></div>
    </details>
        <pre id="cp-preview"></pre>
        <p id="cp-note"></p>
        <button type="button" class="outline-btn" id="cp-send">${t("让模型挑出 3 条复核重点","Pick top 3 review points")}</button>
      </details>
    </div>
  </div>`);

  const modal=document.getElementById("modal");
  let request,packet,lines,report,review="";
  const resetChat=bindChat({$,t,modal,api,summary:()=>[packet,record,pipeline,output,channel,offset,windowSeconds]});
  const cancel=()=>{request?.abort();request=null;};
  modal.addEventListener("close",cancel,{once:true});

  function switchTab(name) {
    $("pane-chat").hidden = name !== "chat";
    $("pane-local").hidden = name !== "local";
    $("tab-chat").setAttribute("aria-selected", String(name === "chat"));
    $("tab-local").setAttribute("aria-selected", String(name === "local"));
  }
  $("tab-chat").onclick = () => switchTab("chat");
  $("tab-local").onclick = () => switchTab("local");

  if (openSettings) {
    const goSettings = () => {
      cancel();
      resetChat();
      openSettings();
    };
    if ($("open-api")) $("open-api").onclick = goSettings;
    if ($("setup-api")) $("setup-api").onclick = goSettings;
  }

  let proposed,classification,previewObjective;
  function clearPlan(){
    classification?.abort();
    previewObjective=proposed=classification=null;
    $("classify").disabled=false;
    $("cloud").open=false;
    $("cloud").hidden=$("plan").hidden=$("use").hidden=true;
    $("result").textContent=$("objective").textContent="";
  }
  modal.addEventListener("close",clearPlan,{once:true});
  function showPlan(goal,source){
    proposed=draft(goal,source);
    $("plan").hidden=$("use").hidden=false;
    $("plan").textContent=(source==="local"?t("本地草稿","Local draft"):"LLM")+" · "+record.fs+" Hz · "+
      qc.eeg+" EEG · "+qc.fullRecordEOG+" EOG "+t("通过全段质检","passed full-record QC")+"\n"+describe(proposed,t)+
      "\n"+t("请核实采样率、导联和标注。此建议未改变处理参数。","Verify sampling rate, leads and annotations. No settings changed.");
  }
  $("draft").onclick=()=>{
    clearPlan();
    const objective=$("question").value.trim();
    if(!objective) { $("question").focus(); return; }
    showPlan(localGoal(objective),"local");
    $("cloud").hidden=!enabled;
    previewObjective=objective;
    if(enabled) $("objective").textContent=api.base+" · "+api.model+"\n"+JSON.stringify({objective});
  };
  $("classify").onclick=async()=>{
    if(!enabled || classification || $("cloud").hidden) return;
    const objective=$("question").value.trim();
    if(objective!==previewObjective) return clearPlan();
    const job=classification=new AbortController();
    const timer=setTimeout(()=>job.abort(),30000);
    $("classify").disabled=true;
    $("result").textContent=t("正在识别…","Classifying…");
    try {
      const res=await fetch("/api/profile",{method:"POST",headers:{"Content-Type":"application/json","X-NC-Version":api.version},
        credentials:"omit",redirect:"error",referrerPolicy:"no-referrer",body:JSON.stringify({objective}),signal:job.signal});
      if(!res.ok) throw Error();
      const {goal}=await res.json();
      if(classification!==job || job.signal.aborted) return;
      showPlan(goal,"LLM");
      $("result").textContent=t("请复核上方建议。","Review the suggestion above.");
    } catch {
      if(classification===job) $("result").textContent=t("未收到有效分类，草稿不变。","Invalid or missing response. Draft unchanged.");
    } finally {
      clearTimeout(timer);
      if(classification===job){classification=null;$("classify").disabled=false;}
    }
  };
  $("use").onclick=()=>{
    if(!proposed) return;
    const selected=proposed;
    modal.addEventListener("close",()=>propose(selected),{once:true});
    modal.close();
  };
  const study=pipeline.at(-1)?.config.profile?.study;
  if (study) $("goal").value=({sleep:"sleep",erp:"ERP",eye:"ocular"})[study] ?? "general";
  $("task").value=events.length?"event":"report";
  const distance=({row,group})=>Math.abs((row.start+row.end)/2-time)+(group.ch===channel?0:1e10);
  let nearest=Infinity, focusIdx=-1;
  events.forEach(({group:g,row:e},i)=>{
    const score=distance(events[i]);
    const type=e.type==="blink"?t("眨眼","Blink"):t("高频","HF");
    const reason=labels[e.reason] ?? e.reason;
    const name=source.names[g.ch]+" · "+e.start.toFixed(2)+"–"+e.end.toFixed(2)+" s · "+type+" · "+(en?translate(reason):reason);
    $("event").add(new Option(name,i));
    if (focusEntry && focusEntry.group === g && focusEntry.row === e) focusIdx = i;
    if (score<nearest) {nearest=score;$("event").value=i;}
  });
  if (focusIdx >= 0) $("event").value = String(focusIdx);

  const selected=()=>events[$("event").selectedIndex];
  $("locate").onclick=()=>{const s=selected(); if(!s) return; modal.close();locate(s.group.ch,s.row);};
  $("evidence").onclick=()=>{
    const s=selected(); if(!s) return;
    cancel();
    resetChat();
    evidence(log,source,s.group.ch,(s.row.start+s.row.end)/2);
  };
  function render() {
    resetChat();
    cancel();
    const task=$("task").value, goal=$("goal").value;
    const event=selected();
    $("picker").hidden=!events.length;
    $("download").hidden=task!=="report";
    $("methods").hidden=task!=="report" || !enabled;
    $("answer").textContent=review="";
    $("local").scrollTop=0;
    const goalLabel=$("goal").selectedOptions[0]?.textContent || "";
    const evBrief=event ? `${source.names[event.group.ch]} ${event.row.start.toFixed(2)}–${event.row.end.toFixed(2)} s` : t("未选片段","No segment");
    $("context-summary").textContent = `${t("上下文","Context")}：${goalLabel} · ${evBrief}`;

    const data={task,goal,qc};
    if (task==="event" && event) data.event=eventSummary(event);
    if (task==="report") Object.assign(data,{steps:pipeline.map(stepSummary),baseline:record.drift?.mode ?? "off",importECG:!!record.beforeECG});
    packet=JSON.parse(JSON.stringify(data));
    lines=explanations(packet);
    const ok=safePacket(packet) && (task!=="event" || event);
    $("preview").textContent=ok?JSON.stringify(packet,null,2):t("当前无可发送摘要。","No eligible summary.");
    $("send").hidden=!enabled || !ok;
    $("send").disabled=false;
    $("note").textContent=enabled?api.base+"  "+api.model:t("需先配置 API。","Configure API first.");
    const header=t(`${qc.eeg} 路 EEG 中有 ${qc.flaggedEEG} 路有质检提示，可用 EOG 参考 ${qc.fullRecordEOG} 路。`,
      `${qc.flaggedEEG} of ${qc.eeg} EEG channels flagged; ${qc.fullRecordEOG} EOG references available.`)+
      (qc.eogExcluded.length?t(" 排除原因："," Excluded: ")+(en?qc.eogExcluded:eog.excluded.map(e=>e.reason)).join("、"):"");
    if (task==="report") {
      report ??= reportText(record,pipeline,output,qc);
      $("local").textContent=report;
      if (goal!=="general") $("local").textContent+="\n\nReview guidance\n"+lines.map(l=>l[1]).join("\n");
    } else {
      const parts=[header];
      if (task==="event" && event) {
        const {group,row}=event;
        parts[0]=humanRowSummary(row,source.names[group.ch],en);
      } else if (task==="event") {
        parts.unshift(t("清洗后可查看片段详情。","Run ocular cleaning first to inspect segment decisions."));
      }
      $("local").textContent=parts.concat((task==="event" ? [] : lines).map(l=>l[en?1:0])).join("\n\n");
    }
  }
  $("form").onsubmit=e=>{
    e.preventDefault();
    const {task,goal}=intent($("question").value);
    if (task==="event" && goal==="ocular" && selected()?.row.type!=="blink") {
      let best=Infinity;
      events.forEach((entry,i)=>{
        if (entry.row.type==="blink" && distance(entry)<best) {best=distance(entry);$("event").value=i;}
      });
    }
    $("task").value=task;
    $("goal").value=goal;
    render();
  };
  $("question").oninput=()=>{
    clearPlan();
    cancel();
    $("answer").textContent=review="";
    $("send").disabled=true;
  };
  $("goal").onchange=$("task").onchange=$("event").onchange=render;
  $("methods").onclick=()=>{
    switchTab("chat");
    resetChat();
    const preset=pipeline.at(-1)?.config.profile;
    const study=preset && ["rest","eye","sleep","tf","erp","custom"].includes(preset.study)?preset.study:null;
    $("query").value="Draft concise English Methods using only recorded processing steps and QC. Distinguish audit from correction, and state missing parameters. Never infer preservation or efficacy."+
      (study?" Last recorded profile: "+study+". Band of interest (Hz): "+preset.band.join("–")+".":"");
    $("ask").click();
  };
  $("download").onclick=()=>download(new Blob([$("local").textContent,review?"\n\nReview priorities\n\n"+review:""],{type:"text/plain;charset=utf-8"}),"NeuroClean-methods.txt");
  $("send").onclick=async()=>{
    if (!enabled || $("send").disabled || $("send").hidden) return;
    const job=request=new AbortController();
    $("send").disabled=true;
    review="";
    $("answer").textContent=t("正在请求…","Requesting…");
    const timer=setTimeout(()=>job.abort(),30000);
    try {
      const res=await fetch("/api/copilot",{method:"POST",headers:{"Content-Type":"application/json","X-NC-Version":api.version},
        credentials:"omit",redirect:"error",referrerPolicy:"no-referrer",body:JSON.stringify(packet),signal:job.signal});
      if (!res.ok) throw Error();
      const {ids}=await res.json();
      if (request!==job) return;
      review=selectReview(ids,lines,en || packet.task==="report");
      $("answer").textContent=t("复核重点","Review priorities")+"\n"+review;
    } catch {
      if (request===job) $("answer").textContent=t("请求失败，仍可查看本地摘要。","Request failed. Local summary remains available.");
    } finally {
      clearTimeout(timer);
      if (request===job) {
        $("send").disabled=false;
        $("answer").scrollIntoView({block:"nearest"});
      }
    }
  };
  render();
}
