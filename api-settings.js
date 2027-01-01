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
      <p>${t("为了不泄露密钥，公开网页和离线单页不接收 API Key。在本机启动服务后打开下方链接即可配置：","Public pages and offline HTML do not accept keys. Start the local server and open the link below:")}</p>
      <ol><li><a href="https://github.com/HamsterLee0123/NeuroClean/archive/refs/heads/main.zip">${t("下载项目并解压","Download and unzip the project")}</a>（需 <a href="https://nodejs.org/">Node.js 24</a>）</li>
      <li>${t("Windows 双击 Start-NeuroClean.cmd，或在项目目录运行：","On Windows double-click Start-NeuroClean.cmd, or run:")}</li></ol>
      <pre>node tools/copilot-server.mjs</pre>
      <a class="outline-btn" href="http://127.0.0.1:8787/" target="_blank" rel="noopener noreferrer">${t("打开本机工作台","Open local workspace")} ↗</a>
    </div>`);
    return;
  }
  dialog(title,`<div id="api-panel" translate="no">
    <fieldset id="api-fields">
    <label>${t("服务商","Provider")}<select id="api-provider"><option value="openai">OpenAI</option><option value="deepseek">DeepSeek</option><option value="gemini">Gemini</option><option value="openrouter">OpenRouter</option><option value="custom">${t("自定义（OpenAI 兼容接口）","Custom (OpenAI-compatible)")}</option></select></label>
    <label>API Base URL<input id="api-base" type="url" placeholder="https://…/v1" autocomplete="off"></label>
    <label>${t("模型名称","Model")}<input id="api-model" autocomplete="off"></label>
    <label>API Key<input id="api-key" type="password" autocomplete="new-password" spellcheck="false"></label>
    <label><input type="checkbox" id="api-remember"> ${t("重启后保留配置（本机保存）","Remember after restart (saved locally)")}</label>
    <small>${t("默认仅本次启动有效。测试连接只发一条不含脑电数据的测试请求。","Session-only by default. Connection test sends one short prompt with no EEG data.")}</small>
    <div class="cp-row"><button class="outline-btn" id="api-test">${t("测试连接","Test")}</button>
      <button class="primary-btn" id="api-save">${t("保存设置","Save")}</button>
      <button class="text-btn" id="api-clear">${t("清除配置","Clear")}</button></div>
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
    key.placeholder=c.ready?t("已配置，留空沿用","Configured, leave blank to keep"):envModel?t("留空使用本机环境变量","Leave blank to use env key"):"";
    remember.disabled=!!envModel && (!c.ready || c.environment);
    key.oninput=()=>{remember.disabled=!key.value.trim() && !!envModel && (!c.ready || c.environment);if(remember.disabled) remember.checked=false;};
    remember.checked=!!c.remember;
    message(c.ready?t("当前已连接：","Connected: ")+c.model:envModel?t("检测到环境变量密钥，点保存生效","Environment key detected. Save to apply.") :t("尚未配置","Not configured"));
  }
  fill(current);
  provider.onchange=()=>fill(provider.value===current.provider?current:{provider:provider.value,...defaults[provider.value]});
  base.oninput=()=>{key.value="";key.placeholder="";};
  fields.oninput=()=>message("");
  document.getElementById("modal").addEventListener("close",()=>{key.value="";},{once:true});
  for (const action of ["test","save","clear"]) el(action).onclick=async()=>{
    if (action==="clear" && !confirm(t("清除本机保存的 API 配置？环境变量需手动删除。","Clear saved local API settings? Remove environment variables separately."))) return;
    fields.disabled=true;
    message(t("处理中…","Working…"));
    try {
      const body=action==="clear"?{action}:{action,provider:provider.value,base:base.value.trim(),model:model.value.trim(),key:key.value.trim(),remember:remember.checked};
      const res=await fetch("/api/settings",{method:"POST",redirect:"error",credentials:"omit",headers:{"Content-Type":"application/json","X-NC-Version":current.version},body:JSON.stringify(body)});
      if (res.status===409) return message(t("配置已在别处变更，请刷新页面。","Settings changed elsewhere. Reload the page."));
      if (res.status===400) return message(t("请核对 HTTPS 地址、模型名称和密钥。","Check the HTTPS URL, model name and key."));
      if (!res.ok) throw Error();
      if (action==="test") return message(t("连接正常，点「保存设置」即可生效。","Connection passed. Click Save to apply."));
      current=await res.json();
      document.querySelector('meta[name="nc-copilot"]').content=encodeURIComponent(JSON.stringify(current));
      if (fields.isConnected) fill(current);
      message(action==="clear"?t("已清除","Cleared"):current.remember?t("已保存到本机","Saved locally"):t("已生效（本次服务有效）","Saved for this session"));
    } catch {message(t("连接失败，请检查密钥、模型名称或网络。","Failed. Check your key, model name or network."));}
    finally {fields.disabled=false;}
  };
}
