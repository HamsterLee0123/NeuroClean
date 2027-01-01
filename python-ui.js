import { caution, componentRows, removalPreview, wave } from "./ica-review.js";
import { localScript } from "./mne-script.js";
const el = id => document.getElementById("py-" + id);
const peak = xs => xs.reduce((m,x) => Math.max(m, Math.abs(x)), 0) || 1;

function trace(xs, scale = peak(xs), color = "#6552a8") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 800 100");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.classList.add("py-trace");
  const line = document.createElementNS(svg.namespaceURI, "polyline");
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", color);
  line.setAttribute("vector-effect", "non-scaling-stroke");
  line.setAttribute("points", xs.map((x,i) =>
    (800*i/Math.max(1,xs.length-1)).toFixed(2)+","+(50-48*x/scale).toFixed(2)).join(" "));
  svg.append(line);
  return svg;
}

function showConditions(info, download) {
  const {conditions, markers, fs} = info;
  el("trials").hidden = !conditions.length;
  const menu = el("event"), rows = el("counts");
  menu.replaceChildren();
  rows.replaceChildren();
  for (const {label, total, duplicates, kept} of conditions) {
    const row = rows.insertRow();
    for (const value of [label, total, duplicates, total - duplicates - kept, kept])
      row.insertCell().textContent = value;
    const option = new Option(label + "  有效 " + kept + "/" + total, label);
    option.disabled = !kept;
    menu.add(option);
  }
  menu.add(new Option("等长 1 秒  非 ERP",""));
  menu.value = info.default;
  menu.onchange();
  el("trial-log").textContent = markers ? "导出条件与原始标记" : "导出条件统计";
  el("trial-log").onclick = () => {
    const log = {fs, conditions, markers, tmin: -0.2, tmax: 0.8, baseline: [-0.2, 0]};
    download(new Blob([JSON.stringify(log, null, 2)], {type:"application/json"}), "MNE-conditions.json");
  };
}

function showEpochs({ times, wave, power, freqs, n, total, event, lead, morlet }, download) {
  el("summary").textContent = lead + (event ? "  ERP  " + event : "  等长段平均") + "  有效 " + n + "/" + total + " 段";
  el("wave").replaceChildren(trace(wave));
  const canvas = el("map"), ctx = canvas.getContext("2d");
  el("tf-plot").hidden = !power.length;
  el("tf-summary").textContent = "Morlet  " + morlet.cycles + " 周期  有效 " + morlet.kept +
    "/" + n + " 段  每侧额外取 " + morlet.padding_s.toFixed(3) + " s";
  let note = morlet.frequencies_hz.length
    ? "边界或 BAD 标注导致上下文不足，仅导出平均波形。"
    : "采样率过低，仅导出平均波形。";
  if (power.length) {
    const max = Math.max(...power.map(row => row.reduce((a,v) => Math.max(a,v),0)));
    canvas.width = times.length;
    canvas.height = freqs.length;
    el("hz").replaceChildren(...freqs.slice().reverse().map(f => {
      const tick = document.createElement("div");
      tick.textContent = f + " Hz";
      return tick;
    }));
    power.forEach((row,i) => row.forEach((v,j) => {
      const ratio = max ? Math.sqrt(v/max) : 0;
      ctx.fillStyle = "hsl(" + (250-230*ratio) + " 64% " + (21+50*ratio) + "%)";
      ctx.fillRect(j, canvas.height - 1 - i, 1, 1);
    }));
    note = "自下而上 4–" + freqs.at(-1) + " Hz，间隔 2 Hz。深紫至橙 0–" +
      max.toPrecision(3) + " µV²。小波功率未做基线归一化。";
  }
  el("range").textContent = "横轴 " + times[0].toFixed(3) + " 至 " + times.at(-1).toFixed(3) +
    " s  波形 ±" + peak(wave).toPrecision(3) + " µV  " + note;
  el("csv").onclick = () => {
    const rows = [["time_s",event ? "ERP_uV" : "mean_uV",...freqs.map(f => f+"Hz_uV2")],
      ...times.map((t,i) => [t,wave[i],...power.map(row => row[i])])];
    const suffix = event ? "-" + event.replace(/[^\p{L}\p{N}_-]/gu, "_").slice(0, 80) : "";
    download(new Blob([rows.map(row => row.join(",")).join("\n")], {type:"text/csv"}), (power.length ? "MNE-Morlet" : "MNE-Wave")+suffix+".csv");
  };
  el("result").hidden = false;
}

function selected() {
  return Array.from(el("ics").querySelectorAll(":checked"), input => Number(input.value));
}

function render(data, fs) {
  const { before, after, start, steps, ics, bad } = data;
  const scale = Math.max(peak(before), peak(after));
  el("steps").textContent = (bad ? "此路已标记为坏道  " : "") + (steps.join(" → ") || "保留输入，尚未应用处理");
  el("before").replaceChildren(trace(before, scale));
  el("after").replaceChildren(trace(after, scale, "#bc436a"));
  el("scale").textContent = start.toFixed(2) + "–" + (start+before.length/fs).toFixed(2) +
    " s  共用纵轴 ±" + scale.toPrecision(3) + " µV";
  el("review").hidden = !ics;
  if (!ics) {
    el("ics").onchange = null;
    el("ics").replaceChildren();
    el("removal").replaceChildren();
    return;
  }
  if (data.evidence) componentRows(el("ics"), data.evidence);
  el("ics").querySelectorAll(".ic-source").forEach((row, i) => {
    row.innerHTML = wave([ics[i]]);
  });
  el("ics").onchange = () => {
    const ids = selected();
    el("exclude").disabled = bad || !ids.length || ids.length === ics.length;
    el("removal").innerHTML = bad ? "坏道不参与 ICA，请选择有效导联预览。" :
      removalPreview(after, ics, data.weights, ids);
    if (!bad && ids.length)
      el("removal").prepend(el("lead").value + "  " + start.toFixed(2) + " s 起  ");
    el("exclude").textContent = ids.length === ics.length ? "请至少保留一个成分" :
      ids.length ? "确认从整段移除 IC " + ids.join("、") : "移除勾选的成分";
  };
  el("ics").onchange();
}

function preproc(prefix = "") {
  const field = key => el(prefix + key);
  return {
    montage: field("montage").value, bads: field("bads").value,
    average: field("ref").value === "avg",
    lo: field("lo").valueAsNumber, hi: field("hi").valueAsNumber
  };
}

function describe(profile) {
  if (!profile) return "未识别的通道会归为辅助通道。";
  return profile.length+" 路  坏道 "+(profile.filter(r=>r.bad).map(r=>r.name).join("、") || "无")+
    "  参考候选 "+profile.filter(r=>r.ref).length+" 路";
}

function setupScript(url, download, getRecord, getInfo) {
  let profile;
  function bind(rows) {
    profile = rows;
    el("profile-clear").hidden = !profile;
    el("profile-summary").textContent = describe(profile) +
      (profile ? "。脚本包含通道名称，需与文件顺序一致。" : "");
    el("local-status").textContent = "";
  }
  bind(null);
  el("profile-clear").onclick = () => bind(null);
  el("profile-ai").onclick = () => bind(getRecord().channelProfile);
  // A separate form keeps this path usable during worker initialization or failure.
  const form = el("local"), settings = el("settings").cloneNode(true);
  settings.id = "py-local-settings";
  settings.disabled = false;
  settings.querySelector("h3").textContent = "预处理参数";
  settings.querySelector("button").remove();
  settings.querySelector("p").textContent = "留空可跳过滤波。";
  for (const field of settings.querySelectorAll("[id]"))
    field.id = field.id.replace("py-", "py-local-");
  el("options").append(settings);
  function options() {
    el("local-fit").hidden = !el("local-ica").checked;
    el("local-count").disabled = el("local-fit").hidden;
    el("local-count").required = !el("local-fit").hidden;
    el("local-epochs").hidden = !el("local-analysis").checked;
    el("local-status").textContent = "";
  }
  form.oninput = options;
  options();
  el("reuse").onclick = () => {
    for (const k of ["montage","bads","ref","lo","hi","count","lead","event"])
      el("local-"+k).value = el(k).value;
    bind(getInfo()?.profile);
    options();
    el("local-status").textContent = "已带入当前表单。ICA 复核和分段分析需单独勾选。";
  };
  form.onsubmit = async e => {
    e.preventDefault();
    const status = el("local-status"), config = preproc("local-");
    status.classList.remove("error");
    el("download").disabled = true;
    try {
      if (config.lo <= 0 || config.hi <= 0 || config.lo >= config.hi)
        throw Error("截止频率须大于 0，高通须低于低通。不滤波时留空。");
      const response = await fetch(url);
      if (!response.ok) throw Error("无法读取本地 MNE 模板。请使用完整的单文件网页。");
      const analysis = el("local-analysis").checked;
      const script = localScript(await response.text(), {
        ...config, profile, ica: el("local-ica").checked, count: el("local-count").valueAsNumber,
        analysis, lead: analysis ? el("local-lead").value.trim() : "",
        event: analysis ? el("local-event").value.trim() : ""
      });
      download(new Blob([script], {type:"text/x-python;charset=utf-8"}), "neuroclean_mne.py");
      status.textContent = "已生成脚本。脑电文件将在本机运行时读取。";
    } catch (err) {
      status.classList.add("error");
      status.textContent = err.message;
    } finally {
      el("download").disabled = false;
    }
  };
  return bind;
}

export function setupPython(getRecord, download, createWorker, url, review) {
  let worker, version, info, name, timer;
  const bind = setupScript(url, download, getRecord, () => info);
  const runtime = document.querySelector('meta[name="pyodide-base"]')?.content;
  if (runtime) el("origin").textContent = "使用本站托管的 Pyodide 运行库。";
  function mode(local) {
    el("local").hidden = !local;
    el("web").hidden = local;
    el("native").setAttribute("aria-pressed", String(local));
    el("browser").setAttribute("aria-pressed", String(!local));
    const desc = el("mode-desc");
    if (desc) {
      desc.textContent = local
        ? "处理大文件或正式实验流程，建议下载 Python 脚本在自己电脑运行 MNE。"
        : "不想在本机装 Python 环境时，可以直接在浏览器里快速试跑 MNE。";
    }
  }
  el("native").onclick = el("fallback").onclick = () => mode(true);
  el("browser").onclick = () => mode(false);
  function status(message, error = false) {
    el("state").textContent = message;
    el("state").classList.toggle("error", error);
    if (error && !el("web").hidden && !document.getElementById("python-page").hidden)
      el("state").scrollIntoView({block: "center"});
  }
  function failure(message, fatal) {
    el("tools").disabled = fatal;
    if (fatal) {
      clearTimeout(timer);
      worker?.terminate();
      worker = null;
    }
    el("fallback").hidden = el("retry").hidden = !fatal;
    status((fatal ? "浏览器 Python 未就绪。可重试或下载本机脚本，AI 工作台不受影响。 " : "") + message, true);
  }
  function send(action, params = {}, extra = {}) {
    el("tools").disabled = true;
    status(action === "init" ? "正在加载 Pyodide 0.27.7…" : "MNE 正在处理，请稍候…");
    try {
      worker.postMessage({action, params, ...extra});
    } catch (e) {
      failure(e.message, action === "init");
    }
  }
  function run(action, params = {}) {
    send(action, {profile: info?.profile, lead: el("lead").value, start: Number(el("start").value), ...params});
  }
  function receive({data: {action, progress, result, error, version: v}}) {
    if (progress) return status(progress);
    if (error) return failure(error, action === "init");
    if (action === "init") { clearTimeout(timer); version = v; }
    if (action === "import" || action === "copy") {
      info = result;
      el("reuse").hidden = false;
      el("empty").hidden = true;
      el("view").hidden = false;
      for (const key of ["settings","ica","analysis","save"]) el(key).disabled = false;
      for (const key of ["lo","hi","ref","bads","montage"]) el(key).value = "";
      el("start").value = 0;
      el("start").max = Math.max(0, info.duration - 1/info.fs);
      el("lead").replaceChildren(...info.names.map(n => new Option(n,n)));
      showConditions(info, download);
      el("info").textContent = name + "  " + info.fs + " Hz  " + info.names.length + "/" +
        info.channels + " 路 EEG  " + info.duration.toFixed(2) + " s  " + info.annotations + " 个标记" + (info.profile ? "  "+describe(info.profile) : "");
      return run("preview");
    }
    if (action === "save") download(new Blob([result.file]), "neuroclean_raw.fif");
    else if (action === "epochs") showEpochs(result, download);
    else if (action !== "init") {
      if (action === "process" || action === "exclude") el("result").hidden = true;
      render(result, info.fs);
    }
    el("tools").disabled = false;
    status("MNE-Python " + version + "  本地就绪");
  }
  function start() {
    el("start").hidden = true;
    worker?.terminate();
    el("retry").hidden = el("fallback").hidden = true;
    el("empty").hidden = false;
    el("view").hidden = el("review").hidden = el("result").hidden = true;
    for (const key of ["settings","ica","analysis","save"]) el(key).disabled = true;
    try {
      worker = createWorker();
      worker.onmessage = receive;
      worker.onerror = e => failure(e.message || "运行线程中断", true);
      timer = setTimeout(() => failure("运行库加载超过 120 秒。", true), 120000);
      send("init", {url, runtime: runtime && new URL(runtime, document.baseURI).href});
    } catch (e) { failure(e.message, true); }
  }
  function refresh() {
    el("profile-ai").hidden = !getRecord().channelProfile;
    const input = getRecord();
    const stage = input.drift ? "  已应用 "+input.drift.label : input.beforeECG ? "  已校正心电" : "";
    el("source").textContent = input.name + stage + "  仅复制输入信号和标记，替换 Python 会话中的记录。";
  }
  el("start").onclick = el("retry").onclick = start;
  let native;
  el("profile-pick").onclick = () => { native = true; el("files").click(); };
  el("import").onclick = () => { native = false; el("files").click(); };
  el("files").onchange = () => {
    const files = Array.from(el("files").files);
    if (!files.length) return;
    el("files").value = "";
    review(files, native ? bind : (profile, checkedFiles, pairingConfirmed) => {
      name = checkedFiles.find(f => /\.vhdr$/i.test(f.name))?.name;
      send("import", {profile, pairingConfirmed}, {files: checkedFiles});
    });
  };
  el("copy").onclick = () => {
    const {names, types, units, fs, channels, events, origin, format, name: file, channelProfile: profile} = getRecord();
    name = file;
    send("copy", {names,types: profile?.map(r=>r.type) ?? types,units,fs,events,origin,format,profile}, {channels});
  };
  el("lead").onchange = () => {
    el("result").hidden = true;
    run("preview");
  };
  el("start").onchange = () => {
    el("start").value = Math.max(0, Math.min(Number(el("start").value), Number(el("start").max)));
    run("preview");
  };
  el("next").onclick = () => {
    const t = Number(el("start").value) + 5;
    el("start").value = t >= info.duration ? 0 : t;
    run("preview");
  };
  el("process").onclick = () => run("process", preproc());
  el("fit").onclick = () => {
    if (!el("count").value || !el("count").reportValidity()) return;
    run("fit", {count: Number(el("count").value)});
  };
  el("caution").innerHTML = caution;
  el("exclude").onclick = () => run("exclude", {exclude: selected()});
  el("event").onchange = () => {
    el("result").hidden = true;
    el("protocol").textContent = (el("event").value
      ? "标记前 0.2 秒至后 0.8 秒，基线为事件前至 0 秒。"
      : "无重叠 1 秒段，无基线校正。") +
      "Morlet 单独使用 6 周期小波，时间分辨率随频率降低而下降。仅纳入两侧各约 1.2 秒上下文完整且未被 BAD 标注排除的段。";
  };
  el("epochs").onclick = () => run("epochs", {event: el("event").value});
  el("save").onclick = () => run("save");
  return {refresh};
}
