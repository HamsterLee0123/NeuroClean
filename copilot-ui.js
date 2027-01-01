import {chatPanel,bindChat} from "./chat-ui.js";
import {currentAPI} from "./api-settings.js";
import {checkEOG} from "./eog-regression.js";
import {explain,labels} from "./audit.js";
import {translate} from "./i18n.js";
import {intent,qcSummary,eventSummary,stepSummary,safePacket,explanations,reportText,selectReview} from "./copilot.js";

export function openCopilot({record, pipeline, output, channel, time, offset, windowSeconds, dialog, locate, evidence, download}) {
  const $=id=>document.getElementById("cp-"+id);
  const en=document.documentElement.lang==="en";
  const t=(zh,eng)=>en?eng:zh;
  const log=pipeline.at(-1)?.log;
  const source=pipeline.at(-1)?.record;
  const eog=checkEOG(record);
  const qc=qcSummary(record,eog);
  const events=(log?.groups ?? []).flatMap(group=>group.rows.map(row=>({row,group,policy:log.policy})));
  const api=currentAPI(), enabled=api?.ready;
  dialog("科研助手",`<div id="copilot" translate="no">
    <form id="cp-form"><input id="cp-question" maxlength="300" aria-label="${t("研究问题","Research question")}" placeholder="${t("例如，我正在研究睡眠慢波","Example: I study sleep slow waves")}">
      <button class="outline-btn">${t("本地识别","Match locally")}</button></form>
    <small>${t("仅在本机匹配下方问题和研究目的。原问题不会发送。","Local matching only. Your question stays on this device.")}</small>
    <div class="cp-row"><label>${t("问题","Question")} <select id="cp-task">
      <option value="event">${t("为什么保留或修改？","Why retained or modified?")}</option>
      <option value="advice">${t("处理建议","Processing advice")}</option>
      <option value="report">${t("英文科研报告","English report")}</option></select></label>
    <label>${t("研究目的","Research goal")} <select id="cp-goal">
      <option value="general">${t("一般分析","General")}</option>
      <option value="sleep">${t("睡眠慢波与纺锤波","Sleep slow waves and spindles")}</option>
      <option value="ERP">ERP</option><option value="ocular">${t("眼电研究","Ocular artifacts")}</option></select></label></div>
    <div id="cp-picker"><label>${t("本步决策片段","Current step decisions")} <select id="cp-event"></select></label>
      <div class="cp-row"><button class="text-btn" id="cp-locate">${t("定位波形","Locate waveform")} ↗</button>
      <button class="text-btn" id="cp-evidence">${t("查看证据","View evidence")} ↗</button></div></div>
    ${chatPanel(t)}
    <strong>${t("本地证据与建议","Local evidence and guidance")}</strong>
    <div id="cp-local"></div>
    <div id="cp-answer" role="status"></div>
    <button class="outline-btn" id="cp-download">${t("下载英文报告","Download English report")}</button>
    <details><summary>${t("可选 LLM · 预览脱敏摘要","Optional LLM · Preview de-identified summary")}</summary>
      <p>${t("只发送下方摘要，由模型从本地核实的解释中选择复核重点。不会上传波形、姓名、文件名、标签或提问，不能更改参数。","Only this summary is sent. The model prioritizes verified review statements. No waveforms, names, filenames, labels or question text are included. It cannot change settings.")}</p>
      <pre id="cp-preview"></pre>
      <p id="cp-note"></p>
      <button class="outline-btn" id="cp-send">${t("确认发送本次摘要","Send this summary")}</button>
    </details></div>`);
  const modal=document.getElementById("modal");
  let request,packet,lines,report,review="";
  const resetChat=bindChat({$,t,modal,api,summary:()=>[packet,record,pipeline,output,channel,offset,windowSeconds]});
  const cancel=()=>{request?.abort();request=null;};
  modal.addEventListener("close",cancel,{once:true});
  const study=pipeline.at(-1)?.config.profile?.study;
  if (study) $("goal").value=({sleep:"sleep",erp:"ERP",eye:"ocular"})[study] ?? "general";
  $("task").value=events.length?"event":"advice";
  const distance=({row,group})=>Math.abs((row.start+row.end)/2-time)+(group.ch===channel?0:1e10);
  let nearest=Infinity;
  events.forEach(({group:g,row:e},i)=>{
    const score=distance(events[i]);
    const type=e.type==="blink"?t("眼电线索","Ocular cue"):t("高频线索","High-frequency cue");
    const reason=labels[e.reason] ?? e.reason;
    const name=source.names[g.ch]+" · "+e.start.toFixed(3)+"–"+e.end.toFixed(3)+" s · "+type+" · "+(en?translate(reason):reason);
    $("event").add(new Option(name,i));
    if (score<nearest) {nearest=score;$("event").value=i;}
  });
  const selected=()=>events[$("event").selectedIndex];
  $("locate").onclick=()=>{const {group,row}=selected();modal.close();locate(group.ch,row);};
  $("evidence").onclick=()=>{
    const {group,row}=selected();
    cancel();
    resetChat();
    evidence(log,source,group.ch,(row.start+row.end)/2);
  };
  function render() {
    resetChat();
    cancel();
    const task=$("task").value, goal=$("goal").value;
    const event=task==="event" && selected();
    $("picker").hidden=!event;
    $("download").hidden=task!=="report";
    $("answer").textContent=review="";
    $("local").scrollTop=0;
    const data={task,goal,qc};
    if (event) data.event=eventSummary(event);
    if (task==="report") Object.assign(data,{steps:pipeline.map(stepSummary),baseline:record.drift?.mode ?? "off",importECG:!!record.beforeECG});
    packet=JSON.parse(JSON.stringify(data));
    lines=explanations(packet);
    const ok=safePacket(packet) && (task!=="event" || event);
    $("preview").textContent=ok?JSON.stringify(packet,null,2):t("当前记录无可发送摘要。","No eligible summary.");
    $("send").hidden=!enabled || !ok;
    $("send").disabled=false;
    $("note").textContent=enabled?api.base+" · "+api.model+" · "+t("每次发送需单独确认，API 可能计费。","Each request requires confirmation and may incur API charges."):
      t("仅本地模式。请打开工作台的「⚙ API 设置」。","Local only. Open ⚙ API settings in the workspace.");
    const header=t("当前输入 · EEG 质检提示 ","Input · flagged EEG ")+qc.flaggedEEG+"/"+qc.eeg+
      t(" · 全段可用 EOG "," · whole-record EOG ")+qc.fullRecordEOG+
      (qc.eogExcluded.length?t(" · 排除 "," · excluded ")+(en?qc.eogExcluded:eog.excluded.map(e=>e.reason)).join(", "):"");
    if (task==="report") {
      report ??= reportText(record,pipeline,output,qc);
      $("local").textContent=report;
      if (goal!=="general") $("local").textContent+="\n\nReview guidance\n"+lines.map(l=>l[1]).join("\n");
    } else {
      const parts=[header];
      if (event) {
        const {group,row}=event;
        const detail=explain(group,row,source);
        parts.unshift(en ? translate(detail) : detail);
      } else if (task==="event") {
        parts.unshift(t("本步没有智能清洗决策片段。请先运行智能清洗或从历史记录打开对应结果，不能推断保留原因。","No Smart Mix decision segment in this step. Run Smart Mix or restore the relevant result. A reason cannot be inferred."));
      }
      $("local").textContent=parts.concat(lines.map(l=>l[en?1:0])).join("\n\n");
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
    cancel();
    $("answer").textContent=review="";
    $("send").disabled=true;
  };
  $("goal").onchange=$("task").onchange=$("event").onchange=render;
  $("download").onclick=()=>download(new Blob([$("local").textContent,review?"\n\nReview priorities\n\n"+review:""],{type:"text/plain;charset=utf-8"}),"NeuroClean-methods.txt");
  $("send").onclick=async()=>{
    if (!enabled || $("send").disabled || $("send").hidden) return;
    const job=request=new AbortController();
    $("send").disabled=true;
    review="";
    $("answer").textContent=t("正在请求复核重点…","Requesting review priorities…");
    const timer=setTimeout(()=>job.abort(),30000);
    try {
      const res=await fetch("/api/copilot",{method:"POST",headers:{"Content-Type":"application/json","X-NC-Version":api.version},
        credentials:"omit",redirect:"error",referrerPolicy:"no-referrer",body:JSON.stringify(packet),signal:job.signal});
      if (!res.ok) throw Error();
      const {ids}=await res.json();
      if (request!==job) return;
      review=selectReview(ids,lines,en || packet.task==="report");
      $("answer").textContent=t("LLM 选择的复核重点","LLM review priorities")+"\n"+review;
    } catch {
      if (request===job) $("answer").textContent=t("请求失败或答复不合规，仍可使用本地证据。","Request failed or invalid reply. Local evidence remains available.");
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
