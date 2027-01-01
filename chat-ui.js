import {chatSummary,safeChat} from "./chat.js";

export const chatPanel=t=>`
  <strong>${t("向 AI 提问","Ask AI")}</strong>
  <div id="cp-thread" role="log"></div>
  <div class="cp-row"><input id="cp-query" maxlength="600" autocomplete="off" aria-label="AI" placeholder="${t("这次清洗改了什么？","What changed after cleaning?")}">
  <button class="primary-btn" id="cp-ask">${t("预览问题和数据","Preview request")}</button>
  <button class="text-btn" id="cp-reset" hidden>${t("清空对话","Clear chat")}</button></div>
  <small>${t("请勿填写个人信息。可连续追问，切换任务、目的或事件会清空对话。","Omit personal details. Changing task, goal or event clears chat.")}</small>
  <div id="cp-confirm" hidden>
    <p id="cp-destination"></p>
    <small>${t("将发送问题、最近两轮对话（如有）和数据摘要。不会自动上传原始波形。调用可能计费。","Sends your question, up to two prior exchanges and summary. No raw waveform upload. Charges may apply.")}</small>
    <pre id="cp-payload"></pre>
    <button class="primary-btn" id="cp-submit">${t("确认发送","Confirm and send")}</button>
  </div>
  <div role="status" id="cp-status"></div>`;

export function bindChat({$,t,modal,api,summary}) {
  let history=[],pending,job;
  function dismiss(){
    job?.abort();
    job=pending=null;
    $("confirm").hidden=true;
    $("payload").textContent=$("status").textContent="";
    $("ask").disabled=false;
  }
  function reset(){
    dismiss();
    history=[];
    $("thread").textContent="";
    $("reset").hidden=true;
  }
  modal.addEventListener("close",()=>{job?.abort();job=null;},{once:true});
  $("reset").onclick=reset;
  $("query").oninput=dismiss;
  $("query").onkeydown=e=>{
    if(e.key==="Enter" && !e.isComposing){e.preventDefault();$("ask").click();}
  };
  $("ask").onclick=()=>{
    dismiss();
    const question=$("query").value.trim();
    if(!api?.ready) return $("status").textContent=t("请先在 API 设置中选择模型并保存。","Save a model in API settings first.");
    if(!question) return $("status").textContent=t("请先输入问题。","Enter a question first.");
    const data={question,history,summary:chatSummary(...summary())};
    if(!safeChat(data) || new Blob([JSON.stringify(data)]).size>16384)
      return $("status").textContent=t("摘要不符合发送条件或过长。可清空对话后重试。","Invalid or oversized summary. Try clearing chat.");
    pending=data;
    $("destination").textContent=api.base+" · "+api.model;
    $("payload").textContent=JSON.stringify(data,null,2);
    $("confirm").hidden=false;
    $("submit").scrollIntoView({block:"nearest"});
  };
  $("submit").onclick=async()=>{
    if(!pending || job) return;
    const data=pending, active=job=new AbortController();
    pending=null;
    $("confirm").hidden=true;
    $("ask").disabled=true;
    $("status").textContent=t("正在回答…","Thinking…");
    const timer=setTimeout(()=>active.abort(),30000);
    try {
      const res=await fetch("/api/chat",{method:"POST",headers:{"Content-Type":"application/json","X-NC-Version":api.version},
        credentials:"omit",redirect:"error",referrerPolicy:"no-referrer",body:JSON.stringify(data),signal:active.signal});
      if(!res.ok) throw Error();
      const {answer}=await res.json();
      if(job!==active || active.signal.aborted) return;
      history=[...history,{question:data.question,answer}].slice(-2);
      $("thread").textContent=history.map(h=>t("你：","You: ")+h.question+"\nAI: "+h.answer).join("\n\n");
      $("thread").scrollTop=$("thread").scrollHeight;
      $("reset").hidden=false;
      $("query").value="";
      $("status").textContent=t("AI 回答可能有误，请对照本地证据核实。","Verify AI answers against local evidence.");
    } catch {
      if(job===active) $("status").textContent=t("没有收到完整回答。请检查 API 设置后重试。","No complete reply. Check API settings and retry.");
    } finally {
      clearTimeout(timer);
      if(job===active){job=null;$("ask").disabled=false;}
    }
  };
  return reset;
}
