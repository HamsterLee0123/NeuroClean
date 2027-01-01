import {chatSummary,safeChat} from "./chat.js";

const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" })[c]);

export const chatPanel=t=>`
  <div class="cp-chat-box">
    <div class="cp-chips" id="cp-chips" role="group" aria-label="${t("快捷提问","Suggested questions")}">
      <button type="button" class="cp-chip" data-cp-prompt="${t("这次清洗具体改了哪些地方？","What did this cleaning step change?")}">${t("改了什么？","What changed?")}</button>
      <button type="button" class="cp-chip" data-cp-prompt="${t("为什么当前这段没有修改或被回退了？","Why was this segment kept or rolled back?")}">${t("为什么保留这段？","Why kept?")}</button>
      <button type="button" class="cp-chip" data-cp-prompt="${t("接下来应该重点核对哪几处？","What should I check next?")}">${t("下一步核对哪里？","What to check?")}</button>
      <button type="button" class="cp-chip" data-cp-prompt="${t("当前处理结果需要注意哪些限制？","What caveats apply to this result?")}">${t("有哪些注意点？","Any caveats?")}</button>
    </div>
    <div id="cp-thread" class="cp-thread" role="log" aria-live="polite"></div>
    <div class="cp-compose">
      <input id="cp-query" maxlength="600" autocomplete="off" aria-label="${t("向 AI 提问","Ask AI")}" placeholder="${t("输入关于当前数据和处理结果的问题…","Ask about the current metrics or decisions…")}">
      <button type="button" class="primary-btn" id="cp-ask">${t("预览发送内容","Preview request")}</button>
      <button type="button" class="text-btn" id="cp-reset" hidden>${t("清空对话","Clear")}</button>
    </div>
    <small class="cp-hint">${t("仅发送统计摘要与问题，不含原始波形和文件名。","Sends only de-identified stats and your question, never raw waveforms or filenames.")}</small>
    <div id="cp-confirm" class="cp-confirm" hidden>
      <div class="cp-confirm-head">
        <strong>${t("确认将要发送的 JSON","Review request payload")}</strong>
        <span id="cp-destination"></span>
      </div>
      <pre id="cp-payload"></pre>
      <div class="cp-row">
        <button type="button" class="primary-btn" id="cp-submit">${t("确认发送","Send")}</button>
        <button type="button" class="outline-btn" id="cp-cancel">${t("取消","Cancel")}</button>
      </div>
    </div>
    <div role="status" id="cp-status" class="cp-status"></div>
  </div>`;

function renderThread(el, history, t) {
  if (typeof el.replaceChildren === "function" && typeof document !== "undefined") {
    el.replaceChildren();
    for (const h of history) {
      const pair = document.createElement("div");
      pair.className = "cp-turn";
      pair.innerHTML =
        `<div class="cp-bubble cp-user"><span>${esc(t("你","You"))}</span><p>${esc(h.question)}</p></div>` +
        `<div class="cp-bubble cp-ai"><span>AI</span><p>${esc(h.answer)}</p></div>`;
      el.append(pair);
    }
    el.scrollTop = el.scrollHeight;
    return;
  }
  el.textContent = history.map(h => t("你：","You: ") + h.question + "\nAI: " + h.answer).join("\n\n");
  el.scrollTop = el.scrollHeight;
}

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
  if ($("cancel")) $("cancel").onclick=dismiss;
  const chips = $("chips");
  if (chips && typeof chips.addEventListener === "function") {
    chips.addEventListener("click", e => {
      const btn = e.target.closest?.("[data-cp-prompt]");
      if (!btn) return;
      $("query").value = btn.dataset.cpPrompt;
      $("query").focus?.();
      if (api?.ready) $("ask").click();
    });
  }
  $("query").oninput=dismiss;
  $("query").onkeydown=e=>{
    if(e.key==="Enter" && !e.isComposing){e.preventDefault();$("ask").click();}
  };
  $("ask").onclick=()=>{
    dismiss();
    const question=$("query").value.trim();
    if(!api?.ready) return $("status").textContent=t("请先点上方「API 设置」填好模型和密钥。","Configure a model and key in API settings above first.");
    if(!question) return $("status").textContent=t("请输入问题，或点上方快捷问题。","Enter a question or pick one above.");
    const data={question,history,summary:chatSummary(...summary())};
    if(!safeChat(data) || new Blob([JSON.stringify(data)]).size>16384)
      return $("status").textContent=t("当前摘要超出发送限制，可清空对话后重试。","Summary is too large or ineligible. Clear chat and retry.");
    pending=data;
    $("destination").textContent=api.base+"  "+api.model;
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
    $("status").textContent=t("正在生成回答…","Thinking…");
    const timer=setTimeout(()=>active.abort(),30000);
    try {
      const res=await fetch("/api/chat",{method:"POST",headers:{"Content-Type":"application/json","X-NC-Version":api.version},
        credentials:"omit",redirect:"error",referrerPolicy:"no-referrer",body:JSON.stringify(data),signal:active.signal});
      if(!res.ok) throw Error();
      const {answer}=await res.json();
      if(job!==active || active.signal.aborted) return;
      history=[...history,{question:data.question,answer}].slice(-2);
      renderThread($("thread"), history, t);
      $("reset").hidden=false;
      $("query").value="";
      $("status").textContent="";
    } catch {
      if(job===active) $("status").textContent=t("没有收到回答，请检查 API 设置、网络或额度。","No reply received. Check API settings, network or quota.");
    } finally {
      clearTimeout(timer);
      if(job===active){job=null;$("ask").disabled=false;}
    }
  };
  return reset;
}
