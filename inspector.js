import { localized } from "./i18n.js";
import { correctDrift, driftOptions } from "./drift.js";
import { suggestions, signalHint, setType, profileReady, restoreProfile, confirmProfile } from "./channel-review.js";
import { electrodeLayout } from "./detector.js";
import { kinds, limits, segmentBoundary } from "./quality.js";

const $ = (id) => document.getElementById(id);
const fmt = (x) => Number(x.toFixed(4)).toString();
function example() {
  const lines = ["time_ms,Fp1 [uV],C3 [uV],EOG [uV],ECG [mV],Trigger"];
  for (let i = 0; i < 256 * 10; i++) {
    const t = i / 256;
    const sine = (hz) => Math.sin(2 * Math.PI * hz * t);
    const eye = 130 * Math.exp(-0.5 * (((t % 3) - 1.4) / 0.09) ** 2);
    const ecg = 650 * Math.exp(-0.5 * (((t % 0.91) - 0.24) / 0.02) ** 2);
    lines.push(
      [
        1000 * t,
        10 * sine(10) + eye + 9 * sine(50),
        8 * sine(11) + 10 * sine(50) - 0.06 * ecg,
        eye,
        ecg / 1000,
        i === 256 ? 1 : i === 1280 ? 2 : 0,
      ].join(","),
    );
  }
  return new File([lines.join("\n")], "device_example.csv", {
    type: "text/csv",
  });
}
export function countFlags(d) {
  return d.qc.filter((q, i) => q.flags.length || q.lines.length || (d.types[i] === "EEG" && q.localQC?.length)).length;
}

export function reportData(d) {
  const { channels, reference, beforeECG, beforeDrift, ...info } = d;
  return {
    ...info,
    qcBeforeDrift: beforeDrift?.qc,
    samples: channels[0].length,
    seconds: channels[0].length / d.fs,
    timeUnit: "s",
  };
}

export function showInspector({
  dialog,
  html,
  icon,
  download,
  read,
  load,
  go,
  files = [],
  current = null,
  initial = {},
  python = false,
}) {
  const editing = !current;
  const importing = editing && !python;
  let hadPending = false;
  let profile = current?.channelProfile, pendingOnly = false;
  let result = current,
    controller,
    tab = "channels",
    page = 0;
  const size = 6;
  const title = editing ? "导入脑电文件" : "通道质检";
  dialog(
    title,
    '<form id="upload-form" class="dialog-form inspect-form">' +
      (editing
        ? '<div class="file-picker" id="file-drop">' +
          icon("upload") +
          '<span id="picked-name">拖入或选择脑电文件</span><small>BrainVision 请同时选择 .vhdr、.vmrk 和 .eeg</small><input id="picked-file" type="file" multiple accept=".csv,.tsv,.txt,.edf,.bdf,.vhdr,.eeg,.vmrk,.set,.fdt,.mat,.fif,.xdf,.cnt" aria-label="选择脑电文件"></div>' +
          '<div id="file-help"><p class="dialog-text">支持 BrainVision、EDF/BDF、CSV/TSV、EEGLAB (.set/.fdt)、MAT、FIF、XDF、CNT。</p></div>' +
          '<div class="read-options" id="read-options" hidden><label id="rate-wrap">采样率 (Hz)<input id="fs" type="number" min="32" max="2048" step="any" placeholder="如 256"></label>' +
          '<label id="unit-wrap">电压单位<select id="input-unit"><option value="">请选择</option><option>μV</option><option>mV</option><option>V</option></select></label>' +
          '<label id="time-wrap">时间列单位<select id="time-unit"><option value="">自动</option><option value="s">秒</option><option value="ms">毫秒</option></select></label></div>'
        : "") +
      '<div id="segment-panel" hidden></div>' +
      '<p id="import-error" class="dialog-error" role="alert"></p><div id="read-status" role="status"></div><div id="inspection"></div>' +
      '<details class="inspect-advanced"' + (editing && !python ? "" : " hidden") + ' id="inspect-advanced"><summary>高级设置</summary>' +
      '<div class="cap-layout"><label>电极布局<select id="cap-standard"><option value="auto">按通道名识别</option><option value="10-20">10-20</option><option value="10-10">10-10</option><option value="10-5">10-5</option><option value="other">其他</option></select></label><small id="cap-info"></small></div>' +
      (editing && !python ? '<div id="drift-import" class="cap-layout" hidden><label>基线校正<select id="import-drift"></select></label></div>' : "") +
      '<section id="cardiac-check" hidden><strong>心电校正</strong>' +
      '<select id="ecg-before" aria-label="心电校正"><option value="">保持原始 EEG</option></select>' +
      '<span id="cardiac-evidence"></span><span id="cardiac-note"></span>' +
      '<span id="cardiac-risk">线性回归可能削弱心搏相关脑活动，研究该类信号时请保持原样。</span></section></details>' +
      '<div class="inspect-actions">' +
      (editing
        ? '<button type="button" class="text-btn" id="template">下载示例 CSV</button><button type="button" class="outline-btn" id="try-inspect">试用检查</button><button type="submit" class="primary-btn" id="confirm-import" disabled>载入工作台</button>'
        : '<button type="button" class="outline-btn" id="report-csv">导出实验标记 TSV</button><button type="button" class="primary-btn" id="report-json">下载质检报告 JSON</button>') +
      "</div></form>",
  );
  const modal = $("modal"),
    form = $("upload-form");
  if (importing) {
    form.classList.add("record-import");
    $("file-help").insertAdjacentHTML("afterend", `
      <div id="import-meta" hidden></div>
      <div class="import-fields"></div>

      <div id="import-blockers" role="alert" hidden></div>`);
    form.querySelector(".import-fields").append($("read-options"), $("segment-panel"));
    $("inspection").insertAdjacentHTML("beforebegin",
      '<details id="import-review" hidden><summary>通道与实验标记<span id="pending-badge"></span></summary></details>');
    $("import-review").append($("inspection"));
    const advanced = $("inspect-advanced");
    const settings = document.createElement("section");
    settings.id = "import-settings";
    settings.hidden = true;
    settings.append(...advanced.querySelectorAll(".cap-layout,#cardiac-check"));
    advanced.replaceWith(settings);
    $("cap-info").hidden = true;
  }
  const cap = $("cap-standard");
  if (python) {
    $("modal-title").textContent="确认 MNE 通道  "+files.find(f=>/\.vhdr$/i.test(f.name))?.name;
    $("file-drop").hidden = $("template").hidden = true;
    $("confirm-import").textContent = "确认通道配置";
  }
  cap.value = current?.standard || initial.standard || "auto";
  cap.disabled = !editing;
  cap.onchange = () => {
    if (result) {
      result.standard = cap.value;
      render();
    }
  };
  modal.classList.add("inspector");
  modal.addEventListener(
    "close",
    () => {
      controller?.abort();
      modal.classList.remove("inspector");
      form.remove();
    },
    { once: true },
  );
  function showSegments(d) {
    const panel = $("segment-panel");
    const seg = d.segment ?? d.wholeRecording;
    panel.hidden = !seg;
    if (!seg) return;
    const time = (i) => fmt(segmentBoundary(seg, i, d.fs) / d.fs);
    const label = (i) => `第 ${i} 段  ${time(i - 1)}–${time(i)} s`;
    panel.innerHTML =
      `<strong>原记录 ${time(seg.count)} s  共 ${seg.count} 段</strong>` +
      (editing
        ? '<select id="segment-picker" aria-label="选择片段"></select>'
        : "<span>" + (seg.number ? label(seg.number) : "全部") + "</span>") +
      "<small>保留全部通道和原采样率。仅处理和导出当前段，事件时间从本段起点算起。</small>";
    if (!editing) return;
    if (importing) {
      panel.querySelector("strong").textContent = "导入片段";
      panel.querySelector("small").remove();
    }
    const picker = $("segment-picker");
    if (importing) {
      const all = new Option("全部", "all", false, !seg.number);
      if (seg.total > limits.samples || seg.total * d.names.length > limits.wholeRecordingValues) {
        all.text = "全部（超出容量）";
        all.disabled = true;
      }
      picker.add(all);
    }
    for (let i = 1; i <= seg.count; i++)
      picker.add(new Option(label(i), i, false, i === seg.number));
    picker.onchange = () => {
      part = picker.value === "all" ? "all" : Number(picker.value);
      page = 0;
      scan();
    };
  }
  function showCardiac(d) {
    const box = $("cardiac-check");
    if (!box || python) return;
    if (!d.cardiacChecks?.length) { box.hidden = true; return; }
    box.hidden = false;
    const active = d.cardiac;
    const valid = d.cardiacChecks.some(c => !c.reason);
    const choice = $("ecg-before");
    choice.replaceChildren(new Option("保持原始 EEG", ""));
    choice.hidden = !editing || (!valid && !importing);
    choice.disabled = !valid;
    $("cardiac-evidence").hidden = importing && !active;
    for (const c of d.cardiacChecks) {
      if (!c.reason) choice.add(new Option("用 " + c.name + " 校正 EEG", c.name));
    }
    choice.value = active?.name ?? "";
    choice.onchange = () => {
      ecgName = choice.value;
      scan();
    };
    $("cardiac-evidence").textContent = d.cardiacChecks.map(c =>
      c.name + "：" + (c.reason ?? (c.beats + " 次心搏，约 " + c.bpm + " 次/分"))
    ).join(" ｜ ");
    $("cardiac-note").textContent = active
      ? active.changed
        ? "已用 " + active.name + " 校正 " + active.changed + "/" + active.leads.length + " 路 EEG。"
        : "未检测到稳定的前后半段串扰，通道保持原样。"
      : valid ? "默认保持原始 EEG，确认是同步心电电压时再启用。"
        : "未通过心电筛查，保持原样。";
    $("cardiac-risk").hidden = !valid || (importing && !active);
    if (importing && !active) $("cardiac-note").textContent = "";
  }
  function renderImport(d, pending) {
    const duration = d.segment ? segmentBoundary(d.segment, d.segment.count, d.fs) : d.channels[0].length;
    const seconds = Math.floor(duration / d.fs);
    const length = seconds >= 60 ? Math.floor(seconds / 60) + " 分 " + seconds % 60 + " 秒" : fmt(duration / d.fs) + " 秒";
    const info = [d.format, fmt(d.fs) + " Hz", d.names.length + " 通道", length];
    if (d.segment || d.wholeRecording) info.push((d.segment ?? d.wholeRecording).count + " 段");
    $("import-meta").replaceChildren(...info.map(text => {
      const span = document.createElement("span");
      span.textContent = text;
      return span;
    }));
    $("import-meta").hidden = $("import-review").hidden = false;
    $("import-settings").hidden = false;
    $("pending-badge").textContent = pending ? pending + " 个通道待确认" : "";
    if (pending && !hadPending) {
      $("import-review").open = true;
      pendingOnly = true;
      tab = "channels";
      page = 0;
    }
    if (hadPending && !pending) $("import-review").open = false;
    hadPending = pending > 0;
    const unitMissing = d.requiresUnit && !$("input-unit").value;
    const errors = d.blockers.filter(message => !unitMissing || !message.includes("电压单位"));
    if (!pending && !profileReady(profile)) errors.push("请保留至少一个可用的 EEG 通道。");
    $("import-blockers").hidden = !errors.length;
    $("import-blockers").textContent = errors.join(" ");
    $("input-unit").classList.toggle("required-unit", unitMissing);
    $("confirm-import").textContent = d.segment ? "导入第 " + d.segment.number + " 段"
      : d.wholeRecording ? "导入全部" : "导入工作台";
  }
  function render() {
    const d = result,
      issues = countFlags(d),
      n = d.channels[0].length;
    const pending = profile?.filter(r => !r.type).length ?? 0;
    const types = profile?.map(r => r.bad ? "BAD" : r.type) ?? d.types;
    const mapped = electrodeLayout({...d,types}).filter(Boolean).length;
    $("cap-info").textContent = mapped + "/" + types.filter(t => t === "EEG").length +
      (importing ? " 个 EEG 通道已定位" : " 路 EEG 参与分区。未匹配通道仍保留，不改参考。");
    const lines = [...new Set(d.qc.flatMap((q) => q.lines))];
    const summary = pending ? pending+" 路类型待确认" : d.blockers.length
      ? "待确认"
      : issues
        ? issues + " 路建议复核"
        : "未发现明显异常";
    const warning = pending || issues || d.blockers.length;
    const counts = [...kinds,"BAD"]
      .map((k) => [k === "BAD" ? "坏道" : k, types.filter((t) => t === k).length])
      .filter(([, count]) => count);
    $("inspection").innerHTML = (importing ? "" :
      '<div class="qc-header"><strong>' +
      html(d.format) +
      '</strong><span translate="no" title="' +
      html(d.name) +
      '">' +
      html(d.name) +
      '</span><b class="' +
      (warning ? "review" : "") +
      '">' +
      summary +
      "</b></div>" +
      '<div class="qc-stats">' +
      [
        ["采样率", fmt(d.fs) + " Hz"],
        ["通道", d.names.length + " 路"],
        ["时长", fmt(n / d.fs) + " s"],
        ["每通道采样点", n.toLocaleString()],
      ]
        .map(([s, v]) => "<div><span>" + s + "</span><b>" + v + "</b></div>")
        .join("") +
      "</div>" +
      '<div class="qc-types">' +
      counts.map(([k, c]) => "<span>" + k + " × " + c + "</span>").join("") +
      "<small>仅 EEG 参与清洗</small></div>" +
      (d.blockers.length
        ? '<p class="dialog-error">' + d.blockers.map(html).join(" ") + "</p>"
        : "") +
      (lines.length
        ? '<p class="qc-warn">检测到 ' +
          lines.join(" / ") +
          " Hz 工频干扰。</p>"
        : "") +
      "") +
      '<div class="qc-switch"><button type="button" data-table="channels" aria-pressed="' +
      (tab === "channels") +
      '">通道质量</button><button type="button" data-table="events" aria-pressed="' +
      (tab === "events") +
      '">实验标记  ' +
      d.events.length +
      '</button></div><div id="qc-table"></div>';
    if (importing) {
      renderImport(d, pending);
    }
    showCardiac(d);

    for (const b of form.querySelectorAll("[data-table]"))
      b.onclick = () => {
        tab = b.dataset.table;
        page = 0;
        render();
      };
    const signals = tab === "channels";
    if (!pending) pendingOnly = false;
    const indices = d.names.map((_,i) => i).filter(i => !pendingOnly || !profile[i].type);
    const total = signals ? indices.length : d.events.length;
    if (signals && profile) {
      $("qc-table").insertAdjacentHTML("beforebegin", `<div class="channel-review">
        <strong ${importing ? "hidden" : ""}>${pending ? pending+" 路类型待确认" : "通道类型已齐"}，坏道 ${profile.filter(r=>r.bad).length}${python ? "，参考候选 "+profile.filter(r=>r.ref).length : ""}</strong>
        ${editing && pending ? `<label><input type="checkbox" id="only-pending" ${pendingOnly?"checked":""}>仅待确认</label>
        <select id="batch-type" aria-label="批量设置全部待确认通道"><option value="">批量设置类型</option>${kinds.map(t=>'<option value="'+t+'">'+kindLabel(t)+"</option>").join("")}</select>` : ""}
        ${editing?'<button id="read-profile" class="text-btn" type="button">载入模板</button><input type="file" id="profile-file" accept=".json" hidden>':""}
        <button id="save-profile" class="text-btn" type="button" ${profileReady(profile)?"":"disabled"}>保存模板</button>
        <div id="channel-trace" hidden></div></div>`);
      $("save-profile").onclick = () => download(new Blob([JSON.stringify(profile.map(({name,type,bad,ref})=>({name,type,bad,ref})),null,2)],{type:"application/json"}),"NeuroClean-channels.json");
      if (editing) {
        if (pending) {
          $("only-pending").onchange = e => {pendingOnly=e.target.checked; page=0; render();};
          $("batch-type").onchange = e => {
            if (!e.target.value) return;
            for (const row of profile) if (!row.type) setType(row,e.target.value);
            scan();
          };
        }
        $("read-profile").onclick = () => $("profile-file").click();
        $("profile-file").onchange = async e => {
          const file=e.target.files[0];
          if (!file) return;
          try {
            const rows = restoreProfile(await file.text(), d.names);
            if (result !== d) return;
            profile=rows;
            page=0;
            scan();
          } catch { $("import-error").textContent = "模板无效或通道名称、顺序不一致，未应用。"; }
        };
      }
    }
    page = Math.max(0, Math.min(page, Math.ceil(total / size) - 1));
    const compact = importing && signals && pendingOnly;
    const start = page * size;
    const jump = (v, index) =>
      editing
        ? html(v)
        : '<button type="button" class="text-btn" data-locate="' +
          index +
          '">' +
          html(v) +
          "</button>";
    let rows = "";
    for (let j = start; j < Math.min(total, start + size); j++) {
      const i = signals ? indices[j] : j;
      if (signals) {
        const q = d.qc[i],
          kind = profile?.[i].type ?? d.types[i];
        const row = profile?.[i];
        if (compact) {
          rows += `<tr><td><button type="button" class="text-btn" data-trace="${i}">${html(row.name)}</button></td>
            <td><select data-role="${i}" aria-label="${html(row.name)} 通道类型">
            <option value="" disabled selected>选择类型</option>
            ${kinds.map(k=>`<option value="${k}">${kindLabel(k)}</option>`).join("")}</select></td></tr>`;
          continue;
        }
        const flags = [...q.flags, ...q.lines.map((f) => f + " Hz")];
        if (kind === "EEG" && q.localQC) {
          const amp = flags.indexOf("振幅偏大");
          if (amp >= 0) flags[amp] = "全段幅值提示（均值 " + fmt(q.mean) + " μV）";
          if (q.localQC.length) flags.push("局部提示 " + q.localQC.length + " 段");
        }
        if (!kind) flags.push(signalHint(d,i,profile) || "请核对接线");
        if (row?.bad) flags.push("已排除坏道");
        const needsReview = flags.length > 0;
        if (d.cardiac?.leads.some(l => l.name === d.names[i] && l.gain))
          flags.push("已校正心电");
        const correction = d.drift?.leads.find(r => r.name === d.names[i]);
        if (correction) {
          const {before,after} = correction;
          flags.push("均值 " + fmt(before.meanUv) + " → " + fmt(after.meanUv) + " μV",
            "斜率 " + fmt(before.slopeUvPerSec) + " → " + fmt(after.slopeUvPerSec) + " μV/s");
        }
        const unit = d.units[i],
          from = d.sourceUnits[i];
        rows +=
          "<tr><td>" +
          (editing ? `<button type="button" class="text-btn" data-trace="${i}">${html(d.names[i])}</button><small>${html(row.evidence || "人工确认")}</small>` : jump(d.names[i], i)) +
          "</td><td>" +
          (editing
            ? '<select aria-label="' +
              html(d.names[i]) +
              ' 通道类型" data-role="' +
              i +
              '">' +
              (kind ? "" : '<option value="" selected disabled>待确认</option>') +
              kinds
                .map(
                  (k) =>
                    '<option value="' + k + '" ' +
                    (k === kind ? "selected" : "") +
                    ">" +
                    kindLabel(k) +
                    "</option>",
                )
                .join("") +
              "</select>"
            : kind) +
          (row && kind === "EEG" ? `<div class="role-flags"><label><input type="checkbox" data-bad="${i}" aria-label="${html(row.name)} 坏道" ${row.bad?"checked":""} ${editing?"":"disabled"}>坏道</label>
          <label><input type="checkbox" data-ref="${i}" aria-label="${html(row.name)} 参考" ${row.ref?"checked":""} ${editing&&!row.bad?"":"disabled"}>参考</label></div>`:"") +
          "</td><td>" +
          html(from !== unit && unit === "μV" ? from + " → μV" : unit) +
          "</td><td>" +
          fmt(q.max - q.min) +
          '</td><td class="' +
          (needsReview ? "qc-alert" : "") +
          '">' +
          (importing && flags.length > 1
            ? `<details class="flag-details"><summary>${flags.length} 项</summary>${flags.map(f=>`<div>${html(f)}</div>`).join("")}</details>`
            : html(flags.join("  ") || (kind !== "EEG" ? "保留" : unit === "μV" ? "未见异常" : "待确认"))) +
          "</td></tr>";
      } else {
        const ev = d.events[i];
        rows +=
          "<tr><td>" +
          jump(fmt(ev.onset) + " s", i) +
          "</td><td>" +
          html(ev.label) +
          "</td><td>" +
          fmt(ev.duration) +
          " s</td><td>" +
          html(ev.source) +
          "</td><td>" + html(String(ev.triggerCode ?? "—")) +
          "</td><td>" + (ev.sourceSample ?? "—") +
          "</td><td>" + (ev.sourceSamples ?? "—") + "</td></tr>";
      }
    }
    $("qc-table").classList.toggle("signal-table", signals && !compact);
    $("qc-table").classList.toggle("pending-table", compact);
    $("qc-table").innerHTML = total
      ? '<div class="qc-scroll"><table><thead><tr>' +
        (signals
          ? compact ? ["通道", "类型"] : ["通道", "类型", "单位", "峰峰值", "提示"]
          : ["段内起点", "描述", "段内时长", "来源", "触发码", "原始采样点 (从 0)", "原始长度 (点)"]
        )
          .map((h) => "<th>" + h + "</th>")
          .join("") +
        "</tr></thead><tbody>" +
        rows +
        "</tbody></table></div>" +
        (total > size
          ? '<div class="qc-pager"><button type="button" id="page-back" ' +
            (!page ? "disabled" : "") +
            ">上一页</button><span>" +
            (page + 1) +
            " / " +
            Math.ceil(total / size) +
            '</span><button type="button" id="page-next" ' +
            (start + size >= total ? "disabled" : "") +
            ">下一页</button></div>"
          : "")
      : '<p class="dialog-text">这段记录没有事件标记。</p>';
    if (total > size) {
      $("page-back").onclick = () => {
        page--;
        render();
      };
      $("page-next").onclick = () => {
        page++;
        render();
      };
    }
    for (const b of form.querySelectorAll("[data-locate]"))
      b.onclick = () => {
        modal.close();
        go(
          signals ? Number(b.dataset.locate) : null,
          signals ? null : d.events[b.dataset.locate].onset,
        );
      };
    for (const el of form.querySelectorAll("[data-role]"))
      el.onchange = () => {
        const i = Number(el.dataset.role);
        setType(profile[i],el.value);
        if (d.types[i] === el.value) render();
        else scan();
      };
    if (editing) {
      for (const el of form.querySelectorAll("[data-bad]")) el.onchange=()=>{
        const row=profile[el.dataset.bad];
        row.bad=el.checked;
        row.ref=!row.bad;
        if (d.cardiac) scan(); else render();
      };
      for (const el of form.querySelectorAll("[data-ref]")) el.onchange=()=>{
        profile[el.dataset.ref].ref=el.checked;
        render();
      };
      for (const el of form.querySelectorAll("[data-trace]")) el.onclick=()=>{
        const i=Number(el.dataset.trace);
        const x=d.channels[i].subarray(0,Math.round(d.fs*5));
        const lo=Math.min(...x), hi=Math.max(...x);
        const box=$("channel-trace");
        box.hidden=false;
        box.textContent=d.names[i]+"  前 "+fmt(x.length/d.fs)+" s  "+fmt(lo)+" 至 "+fmt(hi)+" "+d.units[i];
        const canvas=document.createElement("canvas");
        canvas.width=840; canvas.height=76;
        const ctx=canvas.getContext("2d");
        ctx.strokeStyle="#6052ae";
        x.forEach((v,k)=>ctx.lineTo(k*839/Math.max(1,x.length-1),38-68*(v-(lo+hi)/2)/(hi-lo||1)));
        ctx.stroke();
        box.append(canvas);
      };
      $("confirm-import").disabled = !!d.blockers.length || !profileReady(profile);
      if (!pending && !profileReady(profile))
        $("cap-info").textContent = "请至少保留一路未标坏的 EEG。";
      $("read-options").hidden = !(
        d.manualRate ||
        d.requiresUnit ||
        d.timeSelectable
      );
      $("rate-wrap").hidden = !d.manualRate;
      $("unit-wrap").hidden = !d.requiresUnit;
      $("time-wrap").hidden = !d.timeSelectable;
    }
  }
  let part, ecgName;
  async function scan() {
    controller?.abort();
    const task = new AbortController();
    controller = task;
    const { signal } = task;
    const input = files.length > 0;
    result = null;
    $("cap-info").textContent = "";
    $("file-help").hidden = input;
    if (importing) {
      $("template").hidden = input;
      $("confirm-import").hidden = !input;

      $("import-blockers").hidden = true;

      $("confirm-import").textContent = "导入工作台";
      $("import-review").inert = true;
    }
    $("try-inspect").hidden = input || python;
    if (importing && input && document.activeElement === $("picked-file")) $("picked-file").blur();
    $("file-drop").classList.toggle("compact", input);
    if (input) {
      const names = document.createElement("span");
      names.translate = false;
      const primary = files.find(f => /\.(vhdr|set)$/i.test(f.name)) ?? files[0];
      names.textContent = primary.name;
      names.title = files.map(f => f.name).join("\n");
      $("picked-name").replaceChildren(names, "  重新选择");
    } else $("picked-name").textContent = "选择或拖入文件";
    $("confirm-import").disabled = true;
    if (!importing || !input || $("import-review").hidden) $("inspection").innerHTML = "";
    $("import-error").textContent = "";
    $("read-status").textContent = input ? "正在读取文件并检查通道…" : "";
    if (!input) return;
    try {
      const d = await read(
        files,
        {
          fs: $("fs").value,
          unit: $("input-unit").value,
          time: $("time-unit").value,
          types: profile?.map(r=>r.type),
          bads: profile?.filter(r=>r.bad).map(r=>r.name),
          ecgName,
          part,
        },
        signal,
      );
      if (signal.aborted || !form.isConnected) return;
      if (!d.cardiac) ecgName = undefined;
      d.standard = cap.value;
      if (!profile || profile.length!==d.names.length || profile.some((r,i)=>r.name!==d.names[i])) profile=suggestions(d);
      if (importing) {
        $("import-review").inert = false;
      }
      result = d;
      if (!python) {
        const select = $("import-drift"), selected = select.value;
        driftOptions(select,d.channels[0].length/d.fs);
        if ([...select.options].some(o => o.value===selected && !o.disabled)) select.value=selected;
        $("drift-import").hidden=false;
      }
      showSegments(d);
      render();
    } catch (e) {
      if (signal.aborted || !form.isConnected) return;
      if (importing) {

        $("import-review").hidden = true;
      }
      $("import-error").textContent = e.message || "无法读取文件。";
      $("try-inspect").hidden = python || importing;
      if (files.some((f) => /\.(txt|csv|tsv)$/i.test(f.name))) {
        $("read-options").hidden = false;
        const rate = /采样率/.test(e.message);
        $("rate-wrap").hidden = !rate;
        $("unit-wrap").hidden = !rate;
        $("time-wrap").hidden = !/时间单位/.test(e.message);
        $("read-options").hidden = !rate && $("time-wrap").hidden;
      }
    } finally {
      if (!signal.aborted && form.isConnected)
        $("read-status").textContent = "";
    }
  }
  if (editing) {
    function choose(items, settings = {}) {
      files = Array.from(items);
      if (!python) {
        $("drift-import").hidden = true;
        $("import-drift").replaceChildren();
      }
      if (importing) {
        hadPending = false;
        $("import-meta").hidden = $("import-review").hidden = $("import-settings").hidden = true;
        $("import-review").open = false;
        $("cardiac-check").hidden = true;
      }
      profile = settings.channelProfile;
      pendingOnly=importing;
      ecgName = settings.ecgName;
      part = settings.part ?? 1;
      $("segment-panel").hidden = true;
      page = 0;
      tab = "channels";
      $("input-unit").value = settings.unit ?? "";
      $("time-unit").value = $("fs").value = "";
      $("read-options").hidden = true;
      scan();
    }
    $("picked-file").onchange = (e) => {
      if (e.target.files.length) choose(e.target.files);
      e.target.value = "";
    };
    $("file-drop").ondragover = (e) => e.preventDefault();
    $("file-drop").ondrop = (e) => {
      e.preventDefault();
      if (e.dataTransfer.files.length) choose(e.dataTransfer.files);
    };
    $("template").onclick = () => {
      const f = example();
      download(f, f.name);
    };
    $("try-inspect").onclick = () => choose([example()]);
    $("input-unit").onchange = $("time-unit").onchange = scan;
    $("fs").oninput = scan;
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (form.inert || !result || result.blockers.length || !profileReady(profile)) return;
      const signal = controller.signal;
      try {
        if (result.pairingWarning && !confirm(localized(result.pairingWarning + "\n已核对受试者及采集编号，确认仍要导入？"))) return;
        const input = confirmProfile({...result},profile);
        if (result.pairingWarning) input.pairingConfirmed = true;
        form.inert = true;
        const mode = python ? "off" : $("import-drift").value;
        const prepared = await correctDrift(input, mode, async (i,total) => {
          $("read-status").textContent = "正在校正基线并复检 " + (i+1) + "/" + total;
          await new Promise(resolve => setTimeout(resolve,0));
          signal.throwIfAborted();
        });
        if (signal.aborted) return;
        const unit = $("input-unit").value;
        modal.close();
        load(prepared, files, unit);
      } catch (error) {
        if (!signal.aborted) $("import-error").textContent = error.message;
      } finally {
        form.inert = false;
        if (!signal.aborted) $("read-status").textContent = "";
      }
    };
    if (files.length) choose(files, initial);
    else if (importing) $("confirm-import").hidden = true;
  } else {
    showSegments(current);
    render();
    const base = current.name.replace(/\.[^.]+$/, "");
    $("report-json").onclick = () =>
      download(
        new Blob([JSON.stringify(reportData(current), null, 2)], {
          type: "application/json",
        }),
        base + "_qc.json",
      );
    $("report-csv").disabled = !current.events.length;
    $("report-csv").onclick = () => {
      const cell = (v) =>
        String(v)
          .replace(/[\r\n\t]/g, " ")
          .replace(/^(\s*[=+@-])/, "'$1");
      const text = current.events
        .map((e) =>
          [e.onset, e.duration, cell(e.label), cell(e.source), e.triggerCode,
            e.sourceSample, e.sourceSamples, e.sourceOnset, e.sourceDuration].join("\t"),
        )
        .join("\n");
      download(
        new Blob(["\uFEFFonset\tduration\tlabel\tsource\ttrigger_code\tsource_sample_0based\tsource_samples\tsource_onset_s\tsource_duration_s\n", text], {
          type: "text/tab-separated-values",
        }),
        base + "_events.tsv",
      );
    };
  }
}

function kindLabel(kind) {
  return kind === "RESP" ? "RESP（呼吸）" : kind;
}
