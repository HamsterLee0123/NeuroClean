export const defaults={
  openai:{base:"https://api.openai.com/v1",model:"gpt-4.1-mini"},
  deepseek:{base:"https://api.deepseek.com",model:"deepseek-flash"},
  gemini:{base:"https://generativelanguage.googleapis.com/v1beta/openai",model:"gemini-3.1-flash-lite"},
  openrouter:{base:"https://openrouter.ai/api/v1",model:"openai/gpt-4.1-nano"},
  custom:{base:"",model:""}
};

export function currentAPI() {
  const tag=document.querySelector('meta[name="nc-copilot"]');
  if (tag && location.origin==="http://127.0.0.1:8787") return JSON.parse(decodeURIComponent(tag.content));
}

export function apiSettings(dialog) {
  const t=(zh,en)=>document.documentElement.lang==="en"?en:zh;
  const title=t("API 设置","API settings");
  let current=currentAPI();
  if (!current) {
    dialog(title,`<div id="api-panel" translate="no">
      <strong>${t("请在本机工作台填写密钥","Enter your key in the local workspace")}</strong>
      <p>${t("公开网页和离线 HTML 不接收 API Key。已有本机服务时，直接打开下方链接。","The public site and offline HTML do not take keys. If the local server is running, open the link below.")}</p>
      <ol><li><a href="https://github.com/HamsterLee0123/NeuroClean/archive/refs/heads/main.zip">${t("下载项目并解压","Download and unzip the project")}</a> · <a href="https://nodejs.org/">Node.js 24</a></li>
      <li>${t("安装 Node.js 后，在 Windows 双击 Start-NeuroClean.cmd，或在项目目录运行","Install Node.js. On Windows double-click Start-NeuroClean.cmd, or run this in the project folder")}</li></ol>
      <pre>node tools/copilot-server.mjs</pre>
      <a class="outline-btn" href="http://127.0.0.1:8787/" target="_blank" rel="noopener noreferrer">${t("打开本机工作台","Open local workspace")} ↗</a>
      <p>${t("再次点击 ⚙ API 设置，选择服务商、填写模型和密钥。当前网页的数据不会自动转移。","Open ⚙ API settings there to select a provider, model and key. Current data will not transfer automatically.")}</p></div>`);
    return;
  }
  dialog(title,`<div id="api-panel" translate="no">
    <fieldset id="api-fields">
    <label>${t("服务商","Provider")}<select id="api-provider"><option value="openai">OpenAI</option><option value="deepseek">DeepSeek</option><option value="gemini">Gemini</option><option value="openrouter">OpenRouter</option><option value="custom">${t("自定义 · 兼容 Chat Completions","Custom · Chat Completions")}</option></select></label>
    <label>API Base URL<input id="api-base" type="url" placeholder="https://…/v1" autocomplete="off"></label>
    <label>${t("模型名称","Model")}<input id="api-model" autocomplete="off"></label>
    <label>API Key<input id="api-key" type="password" autocomplete="new-password" spellcheck="false"></label>
    <label><input type="checkbox" id="api-remember"> ${t("重启后保留配置（密钥明文保存在本机用户目录）","Remember after restart (plaintext key in your home directory)")}</label>
    <small>${t("默认仅本次服务有效。测试会将密钥和固定测试题发给上方地址，可能计费，不含 EEG。请核对地址。","Session only by default. Testing sends your key and a fixed prompt to the address above, never EEG. Verify the address. Charges may apply.")}</small>
    <div class="cp-row"><button class="outline-btn" id="api-test">${t("测试连接","Test connection")}</button>
      <button class="primary-btn" id="api-save">${t("保存设置","Save settings")}</button>
      <button class="text-btn" id="api-clear">${t("清除配置","Clear settings")}</button></div>
    </fieldset><div id="api-status" role="status"></div></div>`);
  const el=id=>document.getElementById("api-"+id);
  const [provider,base,model,key,remember,status,fields]=["provider","base","model","key","remember","status","fields"].map(el);
  const message=s=>{status.textContent=s;};
  function fill(c) {
    provider.value=c.provider;
    base.readOnly=c.provider!=="custom";
    base.value=c.base;
    const envModel=current.envModels?.[c.provider];
    model.value=c.ready?c.model:envModel || c.model;
    key.value="";
    key.placeholder=c.ready?t("已配置，留空沿用","Configured, leave blank to reuse"):envModel?t("留空使用环境变量","Leave blank to use environment key"):"";
    remember.disabled=!!envModel && (!c.ready || c.environment);
    key.oninput=()=>{remember.disabled=!key.value.trim() && !!envModel && (!c.ready || c.environment);if(remember.disabled) remember.checked=false;};
    remember.checked=!!c.remember;
    message(c.ready?t("已配置","Configured")+" · "+c.base+" · "+c.model:envModel?t("已检测到本机密钥，保存后生效","Environment key available. Save to apply.") :t("尚未配置","Not configured"));
  }
  fill(current);
  provider.onchange=()=>fill(provider.value===current.provider?current:{provider:provider.value,...defaults[provider.value]});
  base.oninput=()=>{key.value="";key.placeholder="";};
  fields.oninput=()=>message("");
  document.getElementById("modal").addEventListener("close",()=>{key.value="";},{once:true});
  for (const action of ["test","save","clear"]) el(action).onclick=async()=>{
    if (action==="clear" && !confirm(t("清除本机配置？环境变量需另行删除。","Clear local settings? Remove environment variables separately."))) return;
    fields.disabled=true;
    message(t("处理中…","Working…"));
    try {
      const body=action==="clear"?{action}:{action,provider:provider.value,base:base.value.trim(),model:model.value.trim(),key:key.value.trim(),remember:remember.checked};
      const res=await fetch("/api/settings",{method:"POST",redirect:"error",credentials:"omit",headers:{"Content-Type":"application/json","X-NC-Version":current.version},body:JSON.stringify(body)});
      if (res.status===409) return message(t("配置已变化，请刷新页面。","Settings changed. Reload the page."));
      if (res.status===400) return message(t("请核对 HTTPS 地址、模型和密钥。更换地址或首次持久保存环境密钥需重新填写。","Check HTTPS URL, model and key. Re-enter the key for a new address or to persist an environment key."));
      if (!res.ok) throw Error();
      if (action==="test") return message(t("模型测试通过。点击保存设置后生效。","Model test passed. Save to apply."));
      current=await res.json();
      document.querySelector('meta[name="nc-copilot"]').content=encodeURIComponent(JSON.stringify(current));
      if (fields.isConnected) fill(current);
      message(action==="clear"?t("已清除","Cleared"):current.remember?t("已保存到本机","Saved on this computer"):t("已保存至本次服务，重启后失效","Saved for this server session"));
    } catch {message(t("操作失败，请检查服务、密钥、模型和接口兼容性。","Check server, key, model and API compatibility."));}
    finally {fields.disabled=false;}
  };
}
