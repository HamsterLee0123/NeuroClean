import {openProfile,profileResult} from "./profile-ui.js";
import { apiSettings } from "./api-settings.js";
import { openCopilot } from "./copilot-ui.js";
import { setupLanguage, localized } from "./i18n.js";
import { filterProblem, nextInput } from "./preprocess.js";
import { correctDrift, driftOptions, trend } from "./drift.js";
import {reviewSpatial, laneOf, labelOf, ocularText, showEvidence} from "./spatial.js";
import { setupPython } from "./python-ui.js";
import { labels as decisionLabels, outcomes, inspectAudit, explainUnchanged } from "./audit.js";
import restingEDF from "./assets/S001R02.js";
import { drawOverview } from "./event-strip.js";
import { showMontage, peakLeads } from "./montage.js";
import { icaProblem, reviewICA } from "./ica.js";
import { setupResearch } from "./research-view.js";
import { openLab } from "./lab.js";
import { exportEDF } from "./edf-export.js";
import { detectArtifacts, scanChannel, sharedEvents, electrodeLayout } from "./detector.js";
import { processRecord, tryWorker } from "./engine.js";
import { artifactTypes, targetProblem } from "./artifacts.js";
import { demo, samples, conflictDemo } from "./signal.js";
import { readRecording } from "./formats.js";
import { showInspector, countFlags, reportData } from "./inspector.js";
import { inspect } from "./quality.js";
import { icon, icons } from "./icons.js";
import { drawCharts, drawLeads } from "./chart.js";
const $ = (id) => document.getElementById(id),
  all = (s, root = document) => [...root.querySelectorAll(s)];
const html = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const nice = (n) => Number(n.toFixed(2)).toString();
const clock = (s) =>
  `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
function methodName(config) {
  if (config.mode==="observe") return "仅标记与审核";
  if (config.mode === "filter") {
    const { highpassHz: high, lowpassHz: low, notchHz } = config;
    const band = high && low ? high+"–"+low+" Hz 带通滤波"
      : high ? high+" Hz 高通" : low ? low+" Hz 低通" : "";
    return [band, notchHz && notchHz+" Hz 工频陷波"].filter(Boolean).join(" → ");
  }
  if (config.mode === "auto" && !config.branch) return "智能清洗 · 实验性";
  if (config.mode === "auto") return config.branch === "NC-auto-Mix"
    ? "Mix 眼电清洗（实验性）" : "NC-auto-2.4 · Real-F 历史结果";
  if (config.mode === "eog") return config.byEvent ? "眨眼事件 EOG 回归" : "多通道 EOG 回归";
  if (config.mode === "ica")
    return (
      (config.mne ? "ICA · MNE " + config.mne : "浏览器 FastICA") +
      " · 排除 IC " +
      (config.exclude || []).join("、")
    );
  if (config.mode === "review") return "CNN-F · 已确认 " + config.segments.length + " 段";
  if (config.mode !== "targeted")
    return { bandpass: "带通滤波", cnn: "1D-CNN", unet: "U-Net", mlp: "MLP",
      neural: "旧版 MLP", F: "CNN-F", T: "CNN-T" }[config.mode];
  return artifactTypes
    .filter((type) => config.targets.includes(type.id))
    .map((type) => {
      if (type.id === "mains") return `${config.mainsHz} Hz 工频`;
      if (type.id === "ecg") return `心电${config.lagged ? "时延" : "同步"}回归（${config.ecgChannel}）`;
      return type.label;
    })
    .join(" + ");
}
function stepName(config) {
  return (config.profile ? config.profile.study+" · " : "") + methodName(config) + (config.mode === "targeted" ? " · "+config.strength+"%" : "");
}

// A step keeps its input, never a second copy of its output. The next
// step's input is that output. Keep this stack outside worker payloads.
let steps = [];
let mode = "auto";
let auditLog = null;
const resting = await readRecording([
  new File([Uint8Array.from(atob(restingEDF), c => c.charCodeAt(0))], "S001R02.edf"),
]);
// The EDF pads 10-10 electrode labels with dots.
resting.names = resting.names.map(name => name.replace(/\.+$/, ""));
resting.physionet = true;
let record = resting,
  clean = null,
  metrics = null,
  applied = null,
  activeJob = null,
  busy = false,
  playing = false;
let windowSeconds = 5,
  offset = 0,
  channel = 0,
  view = "wave",
  hover = null,
  frame = 0,
  playTimer = 0,
  toastTimer = 0;
const duration = () => record.channels[0].length / record.fs;
function settings() {
  const config = {
    mode: mode === "ecg" ? "targeted" : mode,
    strength: mode === "auto" ? "adaptive" : Number($("strength").value),
  };
  if (mode === "auto") config.branch = "NC-auto-Mix";
  if (mode === "eog") {
    config.strength = 100;
    config.byEvent = $("eog-fit").value === "events";
  }
  if (mode === "ica") config.fullRank = $("ica-size").value === "full";
  if (mode === "ecg") config.lagged = $("ecg-method").value === "lag";
  if (config.mode === "targeted") {
    config.targets = mode === "ecg" ? ["ecg"] : all("#target-list input:checked").map(
      (input) => input.value,
    );
    if (config.targets.includes("ecg"))
      config.ecgChannel = $("ecg-channel").value;
  }
  return config;
}
function setTargets(ids) {
  all("#target-list input").forEach((input) => {
    input.checked = ids.includes(input.value);
  });
}
function notify(text) {
  $("toast").textContent = text;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 3200);
}
let stacked = true;
function outputSignals() {
  return clean ?? (steps.length || record.drift || record.beforeECG ? record.channels : null);
}
let changeIndex = 0;
function compareWindow(signals) {
  const visible = signals.clean && view !== "spectrum";
  $("wave-changes").hidden = !visible;
  const diff = visible && $("wave-difference").getAttribute("aria-pressed") === "true";
  $("wave-difference").textContent = diff ? "返回对比" : "查看差值";
  const compare = $("compare-ecg").checked || $("compare-drift").checked;
  all(".output-title").forEach(el => el.textContent = diff ? "差值 · 输入 − 输出" : comparisonLabels()[1]);
  if (!visible) return;
  signals.difference = diff;
  const audit = compare ? null : auditLog;
  $("wave-jump").hidden = !audit?.ranges?.length;
  signals.summarize = (text, changed) => {
    if (!changed && audit) {
      const skip = audit.skipped.find(s=>s.ch===channel);
      const reasons = new Set();
      for (const group of audit.groups) {
        if (group.ch !== channel) continue;
        for (const e of group.rows)
          if (e.start < offset+windowSeconds && e.end > offset && decisionLabels[e.reason] && e.reason !== "apply")
            reasons.add(decisionLabels[e.reason]);
      }
      text += " · " + record.names[channel] + "：" + (skip?.flags.join("、") || [...reasons].slice(0,2).join("、") || "本窗无校正记录");
    }
    $("wave-count").textContent = text;
  };
}
$("wave-difference").onclick = () => {
  const b = $("wave-difference");
  b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"));
  draw();
};
$("wave-jump").onclick = () => {
  const ranges = auditLog?.ranges;
  if (!ranges?.length) return;
  const target = ranges[changeIndex++ % ranges.length];
  $("wave-difference").setAttribute("aria-pressed","true");
  stacked = false;
  hover = null;
  chooseLead(target.ch);
  pause();
  offset = target.first/record.fs-windowSeconds/2;
  timeline();
};
function comparisonLabels() {
  if ($("compare-ecg").checked) return ["心电校正前","心电校正后"];
  if ($("compare-drift").checked) return ["基线校正前","基线校正后"];
  if (steps.length) return ["上一步输出","本步输出"];
  return [record.drift ? "基线校正后" : record.beforeECG ? "心电校正后" : "原始信号","去噪信号"];
}
function setComparison() {
  changeIndex = 0;
  $("wave-difference").setAttribute("aria-pressed","false");
  const [input,output] = comparisonLabels();
  all(".input-title").forEach(el => el.textContent = input);
  all(".output-title").forEach(el => el.textContent = output);
  const source = $("lead-source");
  source.value = $("compare-drift").checked ? "clean" : "both";
  source.options[1].text = "仅"+input;
  source.options[2].text = "仅"+output;
  $("cardiac-state").hidden = !!steps.length || !record.beforeECG;
  $("drift-state").hidden = !!steps.length || !record.drift;
  $("overlay-note").textContent = steps.length ? "色带基于上一步输出" : record.drift ? "色带基于基线校正后的输入" :
    record.beforeECG ? "色带基于心电校正后的输入" : "色带沿用原始信号标记";
  if (record.beforeECG) {
    const c = record.cardiac;
    $("cardiac-status").textContent = c.name + " · 已校正 " + c.changed + "/" + c.leads.length +
      " 路 EEG · 仅切换显示，分析与导出不变";
  }
  draw();
}
$("compare-ecg").onchange = () => {
  $("compare-drift").checked = false;
  setComparison();
};
$("compare-drift").onchange = () => {
  $("compare-ecg").checked = false;
  setComparison();
};
function draw() {
  if (!frame)
    frame = requestAnimationFrame(() => {
      frame = 0;
      if ($("workspace-page").hidden) return;
      const multiple = view !== "spectrum" && record.channels.length > 1;
      const multi = multiple && stacked;
      $("lead-tools").hidden = !multiple;
      $("lead-toggle").textContent = multi ? "单通道放大" : "多通道总览";
      $("lead-pages").hidden = !multi;
      $("lead-panel").hidden = !multi;
      document.querySelector(".plots").hidden = multi;
      const signals = $("compare-ecg").checked
        ? { record: { ...record, channels: record.beforeECG }, clean: record.beforeDrift?.channels ?? record.channels }
        : $("compare-drift").checked
        ? { record: { ...record, channels: record.beforeDrift.channels }, clean: record.channels, baselineComparison:true }
        : { record, clean };
      $("display-mean-control").hidden = view === "spectrum" || (!multi && record.types[channel] !== "EEG");
      signals.demean = !$("display-mean-control").hidden && $("display-mean").checked;
      compareWindow(signals);
      if (multi) {
        $("axis-hint").hidden = true;
        drawLeads({
          ...signals,
          channel,
          offset,
          span: windowSeconds,
          review: syncReview,
          detection: view === "detection",
          hover,
        });
        return;
      }
      $("lead-count").textContent =
        "第 " + (channel + 1) + " / " + record.names.length + " 路";
      drawCharts({
        ...signals,
        channel,
        view,
        offset,
        span: windowSeconds,
        hover,
        shared: syncReview?.events,
        events: view === "detection" ? channelEvents : [],
        eventIndex,
      });
    });
}
let channelEvents = [];
let eventIndex = -1;
const eventCache = new WeakMap();
let syncReview = null;
async function scanLeads(source) {
  const byLead = source.channels.map(() => []);
  const eeg = source.types.flatMap((t, i) => (t === "EEG" ? [i] : []));
  const state = (syncReview = {
    controller: new AbortController(),
    byLead,
    warnings: [],
    eeg,
    events: [],
    index: -1,
  });
  $("sync-prev").disabled =
    $("sync-next").disabled =
    $("sync-save").disabled =
      true;
  $("sync-names").textContent = "";
  $("ocular-note").hidden = $("hf-warning").hidden = true;
  $("sync-physio").replaceChildren();
  $("sync-map").hidden = $("event-strip").hidden = $("sync-lab").hidden = true;
  $("event-strip").querySelector("strong").textContent =
    source.segment ? "本段共同事件" : "全段共同事件";
  $("strip-end").textContent = nice(duration()) + " s";
  let j = 0;
  const next = () => {
    $("sync-info").textContent = "同步检查 EEG " + (j + 1) + " / " + eeg.length;
    return { raw: source.channels[eeg[j]], fs: source.fs, last: j === eeg.length - 1 };
  };
  const finishLead = ({events, muscleWarning}) => {
    const i = eeg[j++];
    if (muscleWarning != null) state.warnings.push({channel:i, muscleCoverage:muscleWarning});
    byLead[i] = events;
    eventCache.set(source.channels[i], events);
    if (channel === i && view === "detection") {
      updateDetection();
      draw();
    }
  };
  if (eeg.length && !source.sample) {
    await tryWorker(
      () => new Worker(new URL("./scan.js?v=3", import.meta.url), { type: "module" }),
      next(),
      state.controller.signal,
      (events, send) => {
        finishLead(events);
        if (j < eeg.length) send(next());
      },
    );
  }
  // Continue from the first unfinished channel if workers are unavailable.
  while (j < eeg.length && syncReview === state) {
    const { raw } = next();
    await new Promise(resolve => setTimeout(resolve, 0));
    if (syncReview !== state) return;
    finishLead(scanChannel(raw, source.fs));
  }
  if (syncReview !== state) return;
  state.events = reviewSpatial(source,byLead,sharedEvents(byLead,source));
  $("hf-warning").hidden = !state.warnings.length;
  $("hf-warning").textContent = "高频待查 · " + state.warnings.length + " 路持续报警，覆盖 ≥80%，分别复核局部爆发、连续宽频活动与眼电。";
  if (view === "detection") updateDetection();
  $("sync-save").disabled = !state.warnings.length && !byLead.some((list) => list.length);
  $("sync-prev").disabled = $("sync-next").disabled = !state.events.length;
  drawOverview($("event-strip"), state.events, duration(), e => {
    if (state !== syncReview) return;
    syncEvent(0, e);
    centerOnEvent(e);
  });
  $("sync-lab").hidden = !state.events.length || source.fs < 100 || duration() < 8;
  syncEvent(0);
  redrawConfig();
  draw();
}
function syncEvent(step, target) {
  const state = syncReview;
  if (!state) return;
  const { events, eeg } = state;
  if (!events.length) {
    const assigned = electrodeLayout(record).filter(Boolean).length;
    state.index = 0;
    syncMap();
    $("sync-info").textContent = "未发现区域共同事件";
    $("sync-names").textContent =
      `${assigned}/${eeg.length} 路 EEG 参与分区。未知或重复名称不计票，可在伪迹检测查看单路标记。`;
    return;
  }
  let next;
  if (target) next = events.indexOf(target);
  else if (step) {
    const current = events[state.index];
    const resume = state.outside && (step > 0 ? current.start >= offset + windowSeconds : current.end <= offset);
    next = resume ? state.index : (state.index + step + events.length) % events.length;
  } else {
    next = events.findIndex(e => e.end > offset);
    if (next < 0) next = events.length - 1;
  }
  const e = events[next];
  const outside = !step && !target && (e.end <= offset || e.start >= offset + windowSeconds);
  if (!step && state.index === next && state.outside === outside) return;
  state.outside = outside;
  state.index = next;
  for (const lane of all("[data-lane]")) {
    lane.classList.toggle("current", lane.dataset.lane === laneOf(e));
  }
  $("event-strip").style.setProperty("--peak", 100 * e.peak / duration() + "%");
  $("sync-info").textContent =
    `${outside ? "窗外" : "共同事件"} ${state.index + 1}/${events.length} · ${labelOf(e)} ${e.start.toFixed(3)}–${e.end.toFixed(3)} s`;
  $("sync-names").textContent =
    `${e.area}组内初筛 ${Math.round(e.share * 100)}% · 非概率`;
  syncMap();
  if (step) centerOnEvent(e);
}
function centerOnEvent(e) {
  pause();
  offset = e.peak - windowSeconds / 2;
  if (view === "detection" && record.types[channel] === "EEG") {
    const local = channelEvents.findIndex(
      v => v.type === e.type && v.start <= e.peak && e.peak < v.end,
    );
    if (local >= 0) highlightEvent(local);
    else {
      eventIndex = -1;
      $("event-status").textContent = "该共同事件在本路未命中";
    }
  }
  timeline();
}
function localMuscle(event) {
  return event?.emg && syncReview.byLead[channel].find(e =>
    e.type === "muscle" && e.start <= event.peak && event.peak < e.end);
}
function syncMap() {
  if (!syncReview || syncReview.index < 0) return;
  const event = syncReview.events[syncReview.index];
  $("ocular-note").hidden = !event;
  $("ocular-note").dataset.laneType = event ? laneOf(event) : "";
  if (event?.emg) {
    const m = event.emg;
    const evidence = m.lane === "muscle" ? m.support + " 路具有同区宽频爆发支持" :
      m.lane === "protect" ? "约 " + m.peak + " Hz 稳定峰，优先保留" : "肌电证据不足，保留复核";
    const hit = localMuscle(event);
    const selected = hit ? record.names[channel] + " · " + labelOf(hit) : "本路未命中";
    $("ocular-note").textContent = "峰时 " + event.peak.toFixed(3) + " s · " + evidence + "（" + record.names[m.i] + "） · 所选 " + selected;
    $("sync-lab").textContent = "复核 " + record.names[hit?.emg.lane === m.lane ? channel : m.i] + " ↗";
  } else {
    $("sync-lab").textContent = "复核此事件 ↗";
  }
  if(event?.ocular) $("ocular-note").textContent = ocularText(event.ocular) +
    (event.ocular.supported ? " · 仍需排查慢波" : " · 眼电证据不足，保留复核");
  const panel = $("sync-physio");
  panel.parentElement.ontoggle = () => {
    if (!panel.parentElement.open) return;
    if (!event && view === "detection" && channelEvents[eventIndex]) {
      showEvidence(panel,record,channel,channelEvents[eventIndex]);
      return;
    }
    const hit = localMuscle(event);
    showEvidence(panel,record,channel,hit ? {...event,emg:hit.emg} : event,offset+windowSeconds/2);
  };
  panel.parentElement.ontoggle();
  showMontage($("sync-map"), record, syncReview.byLead, event, channel, (i) => {
    chooseLead(i);
    if (event) centerOnEvent(event);
  }, pause);
}
$("sync-save").onclick = () => {
  const { byLead, events } = syncReview;
  const layout = electrodeLayout(record);
  const regional = events.map((e) => ({
    ...e,
    sourceOnset: (record.origin || 0) + e.start,
    peakLeads: peakLeads(byLead, e).map(i => record.names[i]),
  }));
  download(
    new Blob(
      [
        JSON.stringify(
          {
            fs: record.fs,
            origin: record.origin || 0,
            standard: record.standard || "auto",
            cardiac: record.cardiac,
            reviewed: applied?.segments ?? [],
            warnings: syncReview.warnings,
            regional,
            channels: record.names.map((name, i) => ({
              name,
              type: record.types[i],
              region: layout[i]?.area ?? null,
              events: byLead[i],
            })),
          },
          null,
          2,
        ),
      ],
      { type: "application/json" },
    ),
    "NeuroClean-artifacts.json",
  );
};
$("sync-lab").onclick = () => {
  const e = syncReview.events[syncReview.index];
  if (!e) return;
  if ($("viewer").classList.contains("expanded")) expand(false);
  const leads = peakLeads(syncReview.byLead, e);
  if (e.emg && localMuscle(e)?.emg.lane !== e.emg.lane) chooseLead(e.emg.i);
  else if (!leads.includes(channel) && leads.length) chooseLead(leads[0]);
  centerOnEvent(e);
  navigate("lab", e);
};
$("sync-prev").onclick = () => syncEvent(-1);
$("sync-next").onclick = () => syncEvent(1);

function updateDetection() {
  const active = view === "detection";
  const unit = record.units[channel];
  all(".unit").forEach(
    (el) =>
      (el.textContent = view === "spectrum" ? "dB (" + unit + "²/Hz)" : unit),
  );
  $("detections").hidden = !active;
  $("sync-review").hidden = record.channels.length === 1 && !active;
  if (!syncReview) {
    const pending = scanLeads(record);
    syncReview.ready = pending;
  }
  $("overlay-note").hidden = true;
  eventIndex = -1;
  if (!active) return;
  const raw = record.channels[channel];
  const isReference = record.types[channel] !== "EEG";
  if (!eventCache.has(raw) && syncReview && !isReference) {
    channelEvents = [];
    $("protect-count").textContent = $("high-count").textContent = $("pending-count").textContent = $("blink-count").textContent = $("muscle-count").textContent = "";
    $("event-status").textContent = "正在检测本路…";
    $("prev-event").disabled = $("next-event").disabled = true;
    return;
  }
  if (!eventCache.has(raw))
    eventCache.set(raw, isReference ? [] : detectArtifacts(raw, record.fs));
  channelEvents = eventCache.get(raw);
  $("overlay-note").hidden = !channelEvents.length;
  const blinkCount = channelEvents.filter(
    (event) => event.type === "blink",
  ).length;
  const pending = channelEvents.filter(e=>laneOf(e)==="uncertain").length;
  $("blink-count").textContent = `疑似眼电 ${blinkCount-pending} 处`;
  $("pending-count").textContent = `低频待查 ${pending} 处`;
  const count = lane => channelEvents.filter(e=>laneOf(e)===lane).length;
  $("high-count").textContent = syncReview?.warnings.some(w => w.channel === channel)
    ? "高频待查 " + count("high") + " 处 · 持续报警" : "高频待查 " + count("high") + " 处";
  $("protect-count").textContent = "节律保护 " + count("protect") + " 处";
  $("muscle-count").textContent =
    record.fs < 80
      ? "肌电需 ≥ 80 Hz"
      : `疑似肌电 ${count("muscle")} 处`;
  $("prev-event").disabled = $("next-event").disabled = !channelEvents.length;
  $("event-status").textContent = isReference
    ? "请选择 EEG 通道"
    : channelEvents.length
      ? "使用箭头定位"
      : "当前通道未标记";
  if (channelEvents.length) {
    const visible = channelEvents.findIndex(
      (event) => event.end > offset && event.start < offset + windowSeconds,
    );
    if (visible >= 0) highlightEvent(visible);
  }
}

function highlightEvent(index) {
  eventIndex = index;
  const event = channelEvents[index];
  const label = labelOf(event);
  $("event-status").textContent =
    `${index + 1}/${channelEvents.length} · ${label} ${event.start.toFixed(2)}–${event.end.toFixed(2)} s`;
}

function stepEvent(step) {
  pause();
  const count = channelEvents.length;
  if (!count) return;
  const next =
    eventIndex < 0
      ? step > 0
        ? channelEvents.findIndex((e) => e.start >= offset)
        : channelEvents.findLastIndex((e) => e.start < offset)
      : (eventIndex + step + count) % count;
  highlightEvent(next < 0 ? (step > 0 ? 0 : count - 1) : next);
  if (!syncReview?.events.length) syncMap();
  const event = channelEvents[eventIndex];
  offset = (event.start + event.end - windowSeconds) / 2;
  timeline();
}

$("prev-event").onclick = () => stepEvent(-1);
$("next-event").onclick = () => stepEvent(1);

function setStatus(text) {
  $("result-status").textContent = text;
}
function filterSettings() {
  const hz = id => $(id).value === "" && !$(id).validity.badInput ? null : $(id).valueAsNumber;
  return {
    mode: "filter", highpassHz: hz("filter-high"), lowpassHz: hz("filter-low"),
    notchHz: Number($("mains-hz").value) || null,
    method: "Butterworth HP then LP, notch Q=35, order 2 per pass, forward/backward, odd reflection (1 cycle per cutoff, 1 s notch, capped at N-1 samples)",
  };
}
function updateFilter() {
  const config = filterSettings();
  const problem = filterProblem(config,record);
  const pending = $("drift-select").value !== (record.drift?.mode ?? "off");
  $("filter-options").disabled = busy;
  $("filter-run").disabled = !!problem || pending || busy;
  const note = $("filter-note");
  note.classList.toggle("invalid", !!problem && !!(config.highpassHz != null || config.lowpassHz != null || config.notchHz));
  note.textContent = pending ? "请先应用基线设置或选回当前方式。" : problem || methodName(config);
}
$("filter-options").oninput = redrawConfig;
$("filter-run").onclick = () => run(filterSettings());
$("preprocess").ontoggle = $("drift-panel").ontoggle = e => {
  if (!e.target.open) {
    $("drift-select").value = record.drift?.mode ?? "off";
    redrawConfig();
  }
};
function updateDriftControls() {
  $("drift-panel").hidden = !!steps.length;
  $("drift-locked").hidden = !steps.length;
  const selection = $("drift-select").value;
  const pending = selection !== (record.drift?.mode ?? "off");
  $("drift-apply").disabled = busy || !pending;
  $("drift-select").disabled = $("drift-restore").disabled = busy;
  $("drift-restore").hidden = !record.drift;
  $("drift-note").textContent = (pending ? "尚未应用。 " : "") + ({
    off: "原样输入。大偏置请先核对单位、参考和量程。",
    dc: "逐路减去本段均值，不消除随时间变化的漂移。",
    linear: "逐路拟合并减去直线，含 DC。可能削弱真实慢变化。",
    hp01: "双向滤波，边缘约 10 秒需复核。可能改变慢电位和 ERP。",
    hp05: "双向滤波，边缘约 2 秒需复核。可能削弱慢波和 ERP。",
  })[selection] + (clean && pending ? " 应用后将清除当前去噪结果。" : "");
}

function showDriftStats() {
  const d = record.drift;
  const large = record.qc.filter((q,i)=>record.types[i]==="EEG" && Math.abs(q.mean)>1000).length;
  $("drift-mode").textContent = d?.label ?? (large ? large+" 路均值超 ±1 mV" : "未启用");
  const lead = d?.leads.find(l=>l.name===record.names[channel]);
  const display = (v) => Number(v.toFixed(3)).toString();
  const value = k => display(lead.before[k])+" → "+display(lead.after[k]);
  let stats = "不参与基线校正";
  if (lead) {
    stats = "均值 "+value("meanUv")+" μV · 斜率 "+value("slopeUvPerSec")+" μV/s";
  } else if (!d && record.types[channel]==="EEG") {
    const t = trend(record.channels[channel],record.fs);
    stats = "均值 "+display(t.meanUv)+" μV · 斜率 "+display(t.slopeUvPerSec)+" μV/s";
  }
  $("drift-stats").textContent = record.names[channel]+" · "+stats;
  if (d) $("drift-status").textContent = d.label+" · "+d.leads.length+" 路已校正"+
    (d.skipped.length ? " · "+d.skipped.length+" 路跳过" : "")+
    " · 检测及去噪基于校正后输入，切换对比不影响导出";
}

async function changeDrift(selection) {
  if (busy || steps.length || selection === (record.drift?.mode ?? "off")) return;
  if (clean && !confirm(localized("更改基线将清除当前去噪结果并重新检测。继续吗？"))) return;
  const job = new AbortController();
  activeJob = job;
  pause();
  setProcessing(true);
  try {
    const next = await correctDrift(record,selection,async (i,n)=>{
      setStatus("校正并复检 "+(i+1)+"/"+n);
      $("progress-line").firstElementChild.style.width = Math.round(100*i/n)+"%";
      await new Promise(resolve=>setTimeout(resolve,0));
      job.signal.throwIfAborted();
    });
    if (!job.signal.aborted) {
      loadRecord(next,null,true);
      notify(next.drift ? "已更新 AI 输入，正在重新检测伪迹。" : "已撤销基线校正，正在重新检测伪迹。");
    }
  } catch (error) {
    if (!job.signal.aborted) {
      activeJob = null;
      setProcessing(false);
      notify(error.message);
    }
  }
}
$("drift-select").onchange = redrawConfig;
$("drift-apply").onclick = () => changeDrift($("drift-select").value);
$("drift-restore").onclick = () => changeDrift("off");

function redrawConfig() {
  const config = settings();
  updateDriftControls();
  updateFilter();
  showWorkflow();
  const targeted = config.mode === "targeted";
  const ica = mode === "ica", automatic = mode === "auto";
  all("[data-method]").forEach(button => {
    button.disabled = busy;
    button.setAttribute("aria-pressed", button.dataset.method === mode);
  });
  $("target-options").hidden = !targeted;
  $("target-options").disabled = busy;
  $("target-list").hidden = $("target-legend").hidden = mode === "ecg";
  $("ecg-option").hidden = $("ecg-model").hidden = mode !== "ecg";
  $("eog-fit").disabled = $("ica-size").disabled = busy;
  $("lag-hint").hidden = !config.lagged;
  const lags = metrics?.lags;
  $("lag-results").hidden = !lags || !config.lagged || applied?.ecgChannel !== config.ecgChannel;
  if (!$("lag-results").hidden) {
    const count = lags.filter(l => l.ms !== null).length;
    $("lag-results").querySelector("summary").textContent =
      "上次时延回归 · 处理 " + count + "/" + lags.length + " 路 EEG";
    $("lag-results").querySelector("div").textContent = lags.map(l =>
      l.name + " " + (l.ms === null ? "证据不足，保留" : nice(l.ms) + " ms")
    ).join(" ｜ ");
  }
  $("review-card").hidden = !automatic || !!usePlan();
  const warnings = syncReview?.warnings || [];
  $("review-warning").hidden = !warnings.length;
  $("review-warning").textContent = warnings.length + " 路持续高频提示，请复核电极与设备噪声。";
  $("review-warning").title = warnings.map(w => record.names[w.channel]).join("、");
  const problem = $("drift-select").value !== (record.drift?.mode ?? "off") ? "请先应用基线设置或选回当前方式。" :
    mode === "eog" && !record.types.includes("EOG") ? "需要同步 EOG 参考，请先核对通道类型。" :
    ica ? icaProblem(record) : targeted ? targetProblem(config, record)
    : automatic && (!syncReview || syncReview.index < 0) ? "正在扫描各路 EEG…" : "";
  $("review-note").textContent = problem || (record.fs < 125 || duration() < 8
    ? "仅标记 · 自动清洗需 ≥125 Hz、至少 8 秒"
    : "");
  $("research-plan").disabled = busy || $("drift-select").value !== (record.drift?.mode ?? "off");
  $("report").disabled = busy || !outputSignals();
  $("undo").disabled = busy || !(clean || steps.length || record.drift || record.beforeECG);
  $("audit").disabled = $("assistant").disabled = busy;
  $("eog-mode").hidden = $("eog-guide").hidden = mode !== "eog";
  if (mode === "eog") {
    const r = metrics?.eogRegression;
    const guide = config.byEvent
      ? "优先用垂直 EOG。至少 3 次可靠眨眼，前半拟合，后半验证。仅处理事件前后各 0.5 秒。"
      : "全段联合回归，排除平直、削顶、大振幅或冗余的参考。";
    const fitted = r?.byEvent === config.byEvent
      ? " 已用 " + r.references.join("、") + (r.byEvent ? "，拟合 " + r.train.length + " 次，留出 " + r.test.length + " 次" : "") +
        "。" + (r.skipped?.length ? "拟合窗质检未通过，跳过 "+r.skipped.length+" 路 EEG。" : "") +
        r.excluded.map(e=>e.name+" "+e.reason+"。").join("") : "";
    $("eog-guide").textContent = problem || guide + "仅修改 EEG，可能同时移除与眼动同步的脑活动。" + fitted;
  }
  $("ica-guide").hidden = !ica;
  $("ica-limit").textContent = ica ? problem : "";
  for (const el of all(".strength-label,#strength,.range-ends"))
    el.hidden = ica || automatic || mode === "eog";
  const selected = artifactTypes.filter((type) =>
    config.targets?.includes(type.id),
  );
  $("target-guide").hidden = !selected.length;
  $("target-hints").innerHTML = selected
    .map((type) => `<li><b>${type.label}</b> · ${type.hint}</li>`)
    .join("");
  $("target-error").textContent = problem;
  $("target-error").hidden = !problem;
  $("strength-value").textContent = config.strength + "%";
  $("strength").style.setProperty("--pct", config.strength + "%");
  $("run").disabled = busy || Boolean(problem);
  const label = {
    auto: "运行 Mix 眼电清洗",
    eog: "运行 EOG 回归",
    ica: "拟合并复核 ICA",
    targeted: mode === "ecg" ? "运行心电回归" : "运行专项去噪",
  };
  $("run").querySelector("span").textContent = busy
    ? "正在处理…"
    : usePlan() ? "查看并运行研究计划" : label[config.mode];
  if (!busy) {
    const matches = applied?.profile ? usePlan() : applied?.mode === "filter" ? methodName(applied) === methodName(filterSettings()) :
      applied?.mode === config.mode &&
      (automatic || (ica ? !!applied.fullRank === config.fullRank : applied?.strength === config.strength)) &&
      (ica || methodName(applied) === methodName(config));
    const changed = !!clean && !matches;
    $("last-run").hidden = !changed;
    if (changed) {
      $("last-run").textContent = "当前显示与导出仍为上次结果（" + stepName(applied) + "）。再次运行后更新。";
    }
    $("viewer").dataset.status = (clean ? matches : outputSignals()) ? "ready" : "pending";
    const inputStatus = steps.length ? "已载入上一步输出" : record.drift ? "基线已校正" : record.beforeECG ? "心电已校正" : "等待处理";
    const outputStatus = applied?.mode === "observe" ? "仅标记与审核" : applied?.mode === "filter" ? "已滤波，待复核" : metrics?.eogRegression ? (metrics.removed ? "已回归，待复核" : "未修改输入") : !auditLog ? "处理完成" : auditLog.changed ? "已修改，待复核" :
      record.drift ? "仅基线校正" : "保留输入";
    setStatus(!clean ? inputStatus : matches ? outputStatus : "配置已修改");
  }
}
function timeline() {
  const max = Math.max(0, duration() - windowSeconds);
  offset = Math.max(0, Math.min(max, offset));
  $("zoom-in").disabled = $("window").selectedIndex === 0;
  $("zoom-out").disabled = $("window").selectedIndex === $("window").length - 1;
  $("timeline").max = max;
  $("timeline").value = offset;
  $("timeline").disabled = max === 0;
  $("play").disabled = max === 0;
  $("timeline").style.setProperty(
    "--pct",
    (max ? (100 * offset) / max : 0) + "%",
  );
  const common = syncReview?.events[syncReview.index];
  if (common) {
    const outside = common.end <= offset || common.start >= offset + windowSeconds;
    if (outside || syncReview.outside) syncEvent(0);
  }
  const strip = $("strip-position").style;
  strip.width = 100 * windowSeconds / duration() + "%";
  strip.left = 100 * offset / duration() + "%";
  const selected = channelEvents[eventIndex];
  if (
    view === "detection" &&
    selected &&
    (selected.end <= offset || selected.start >= offset + windowSeconds)
  ) {
    eventIndex = -1;
    $("event-status").textContent = "使用箭头定位";
  }
  $("clock").textContent = windowSeconds < 2 ? nice(offset) + " s" : clock(offset);
  $("timeline").setAttribute("aria-valuetext", nice(offset) + " 秒");
  $("total-clock").textContent = clock(duration());
  draw();
}
function pause() {
  playing = false;
  clearInterval(playTimer);
  $("play").innerHTML = icon("play");
  $("play").setAttribute("aria-label", "播放信号");
  $("play").title = "播放信号";
}
function showSummary() {
  $("clean-summary").hidden = !auditLog;
  if (!auditLog) return;
  const {groups, affected, changed, skipped, shared} = auditLog;
  const totals = auditLog.funnel?.outcomes;
  $("clean-outcomes").textContent = totals && groups.length
    ? "候选子段 · " + Object.entries(outcomes)
      .map(([key, title]) => title + " " + totals[key] + " 段").join(" · ")
    : "";
  const count = lane => shared.filter(e=>laneOf(e)===lane).length;
  const powers = groups.filter(g=>g.outputPower);
  const changes = Object.keys(auditLog.policy.bandsHz).map(k=>{
    const sum = get=>powers.reduce((a,g)=>a+get(g)[k],0);
    const db = 10*Math.log10((sum(g=>g.outputPower)+1e-10)/(sum(g=>g.guard.input)+1e-10));
    return k+" "+(db>0?"+":"")+metricText(db);
  });
  $("clean-power").textContent = powers.length ? "处理窗总功率变化（dB） · "+changes.join("　") : "";
  const rows = groups.flatMap(g=>g.rows);
  const attempts = rows.filter(e=>e.attempts);
  const evaluated = auditLog.tcn.reduce((n, frames) => n + frames.filter(w => "nsr" in w).length, 0);
  const held = rows.filter(e => e.reason === "localQC").length;
  $("clean-stages").textContent = auditLog.policy.localPolicy
    ? `整路跳过 ${skipped.length} 路 · 局部质检保留 ${held} 子段 · TCN 检查 ${evaluated} 窗 · CNN-F 试算 ${attempts.length} 子段`
    : `跳过 ${skipped.length} 路`;
  const counts = auditLog.policy.strengths?.map(s=>s+"% × "+attempts.filter(e=>e.strength===s).length);
  const detail = counts ? (attempts.length ? "子段强度 " + counts.join(" / ") +
    " · 试算未采用 " + attempts.filter(e=>!e.strength).length + " 段" : "") :
    "回退 " + groups.filter(g=>g.guard?.failed.length).length + " 组";
  const why = changed ? null : explainUnchanged(auditLog, record.types.filter(t => t === "EEG").length);
  $("clean-reasons").textContent = why
    ? [why.detail, "可按导联和时间查询原因，或在保真实验室预览整窗候选。"].filter(Boolean).join("。")
    : "1% 局部降幅是探索性门槛。局部指标包含脑活动，即使参考指标改善也可能残留伪迹。";
  const { id, denoiser, epoch } = auditLog.policy;
  $("clean-model").textContent = epoch
    ? id + " · " + (changed ? "已采用 " : attempts.length ? "仅试算 " : "未调用 ") + denoiser + " · 第 " + epoch + " 轮"
    : id;
  $("clean-count").textContent = changed
    ? `AI 修改 ${affected} 路 EEG · 共 ${changed.toLocaleString()} 个采样值` +
      (auditLog.funnel ? " · 占全部 EEG " + (100*auditLog.funnel.changedFraction).toPrecision(3) + "%" : "")
    : (record.drift ? "已校正基线，AI 未再修改 · " : "未修改输入波形 · ") + why.title;
  $("clean-notes").textContent =
    `共同标记 · 疑似眼电 ${count("blink")} / 低频待查 ${count("uncertain")} / 疑似肌电 ${count("muscle")} / 高频待查 ${count("high")} / 节律保护 ${count("protect")}${detail ? " · " + detail : ""}`;
}
function locateDecision(i,e) {
  stacked = false;
  $("compare-ecg").checked = $("compare-drift").checked = false;
  setComparison();
  document.querySelector('[data-view="wave"]').click();
  chooseLead(i);
  centerOnEvent({peak:(e.start+e.end)/2,type:e.type});
}
const showEvidenceLog = (log,source,ch,time) => inspectAudit(log,source,ch,time,dialog,locateDecision);
$("audit").onclick = () => showEvidenceLog(auditLog,record,channel,offset);
$("api-settings").onclick = () => apiSettings(dialog);
$("assistant").onclick = () => openCopilot({
  record, channel, time:offset+windowSeconds/2, offset, windowSeconds, dialog, download,
  propose:draft=>editPlan(draft),
  pipeline: applied ? [...steps,{record,config:applied,metrics,log:auditLog}] : steps,
  output: clean ?? record.channels, locate:locateDecision, evidence:showEvidenceLog,
});
function showWorkflow() {
  const path = [];
  if (record.beforeECG) path.push("导入心电校正");
  if (record.drift) path.push(record.drift.label);
  for (const step of steps) path.push(stepName(step.config));
  if (applied) path.push(stepName(applied));
  $("workflow").hidden = !path.length;
  $("step-list").textContent = path.join(" → ");
  $("continue-step").hidden = !clean;
  $("continue-step").disabled = busy || $("drift-select").value !== (record.drift?.mode ?? "off");
  $("step-hint").textContent = clean
    ? "直接运行会替换本步。要叠加处理，请先用此结果继续。"
    : steps.length ? "已重新质检。下一步将使用当前输出。" : "";
}
$("continue-step").onclick = () => {
  if (busy || !clean) return;
  const next = nextInput(record, clean);
  steps = [...steps, { record, config:applied, metrics, log:auditLog }];
  if (applied.mode === "filter") {
    $("mains-hz").value = $("filter-high").value = $("filter-low").value = "";
    $("preprocess").open = false;
  }
  loadRecord(next,null,true);
  notify("已使用当前输出，正在重新检测伪迹。");
};
$("undo").onclick = () => {
  if (busy) return;
  if (!clean && !steps.length) {
    if (record.drift) changeDrift("off");
    else if (record.beforeECG) {
      const {beforeECG, cardiac, ...source} = record;
      const qc = source.qc.map((q,i) => cardiac.leads.find(l=>l.name === source.names[i])?.inputQuality ?? q);
      loadRecord({...source, channels:beforeECG, qc}, null, true);
      notify("已撤销上一步。");
    }
    return;
  }
  // A committed output and its preview represent one operation, not two.
  const input = clean ? record : steps.at(-1).record;
  const remaining = clean ? steps : steps.slice(0,-1);
  const prior = remaining.at(-1);
  steps = remaining.slice(0,-1);
  if (prior) loadRecord(prior.record, {...prior,clean:input.channels},true);
  else loadRecord(input,null,true);
  notify("已撤销上一步。");
};
$("report").onclick = () => {
  const pipeline = steps.map(({config,metrics,log}) => ({config,metrics,decisions:log}));
  if (applied) pipeline.push({config:applied,metrics,decisions:auditLog});
  const report = {
    schema:"NeuroClean-QC-1", exportedAt:new Date().toISOString(),
    input:reportData(record), processing:applied, metrics, decisions:auditLog,
    pipeline, initialQC:steps[0]?.record.qc,
    analysisInput: steps.length ? "previousOutput" : record.drift ? "afterDrift" : record.beforeECG ? "afterECG" : "imported",
    notes:"本地研究报告，含原文件名和事件标签，请在共享前脱敏。通道索引从 0 开始，时间为本段秒数，加 origin 得原始时间。NSR 为 dB 估计，非概率。attempts 为分档试算，guard 记录已接受修改的上下文检查，rollback 未写入。局部指标含脑活动，1% 降幅等阈值仅供探索。参考指标改善不能证明污染已清除或脑信号完整保留。无真值时不能推断神经活动保留率。"
  };
  download(new Blob([JSON.stringify(report,null,2)],{type:"application/json"}),"NeuroClean-QC.json");
};
function metricText(x) {
  return x!==0 && Math.abs(x)<.1 ? x.toPrecision(2) : x.toFixed(1);
}
function showResearchAudit() {
  const box=$("research-audit");
  const step=applied ? {config:applied,metrics} : steps.at(-1);
  const sync=step?.config.profile?.eyeSync;
  $("eye-jump").hidden=!sync?.ok;
  const markers=$("eye-marker");
  markers.replaceChildren();
  $("eye-locate").onclick=null;
  if (sync?.ok) {
    const matches=new Map(step.metrics.profileAudit.eye.blinkMatches.map(b=>[b.index,b.coincident]));
    const list=document.createDocumentFragment();
    sync.events.forEach((e,i)=>{
      const tag=matches.get(i)?localized(" · 同时有 EEG 眼电标记"):"";
      list.append(new Option(e.onset.toFixed(3)+" s · "+e.type+(e.label!==e.type?" · "+e.label:"")+tag,i));
    });
    markers.append(list);
    $("eye-locate").onclick=()=>{
      document.querySelector('[data-view="wave"]').click();
      centerOnEvent({peak:sync.events[markers.value].onset});
      $("viewer").scrollIntoView({block:"nearest"});
    };
  }
  box.hidden=!step?.metrics?.profileAudit;
  box.textContent=box.hidden ? "" : profileResult(step.config,step.metrics.profileAudit);
}
function updateMetrics() {
  showResearchAudit();
  showSummary();
  const m = metrics,
    isDemo = !!record.reference;
  $("metric-name").textContent = isDemo ? "信噪比提升" : "移除分量 RMS";
  $("metric-unit").textContent = isDemo ? "dB" : "μV";
  $("snr-info").setAttribute(
    "aria-label",
    isDemo
      ? "相对于已知干净信号，计算 EEG 通道处理前后的信噪比差值。"
      : "仅计算 EEG 通道输入与处理结果之差的均方根值。",
  );
  $("metric-snr").textContent = m
    ? isDemo
      ? `${m.improvement >= 0 ? "+" : ""}${metricText(m.improvement)}`
      : metricText(m.removed)
    : "—";
  $("metric-rms").textContent = m ? metricText(m.attenuation) : "—";
  $("metric-time").textContent = applied?.mode === "review" ? "—" : m ? m.seconds.toFixed(2) : "—";
}
function prepareRecord(record) {
  if (!record.qc) {
    Object.assign(
      record,
      inspect({
        ...record,
        format: record.sample ? "合成示例" : "CSV",
        units: record.names.map(() => "μV"),
      }),
    );
  }
  return record;
}
function loadRecord(next, result = null, sameSegment = false) {
  activeJob?.abort();
  activeJob = null;
  busy = false;
  $("cancel-run").hidden = $("progress-line").hidden = true;
  pause();
  syncReview?.controller.abort();
  syncReview = null;
  drawOverview($("event-strip"), []);
  $("sync-map").replaceChildren();
  if (!sameSegment) steps = result?.steps ?? [];
  record = prepareRecord(next);
  $("lead-all").textContent = "全部 " + record.names.length + " 路";
  $("lead-scroll").scrollTop = 0;
  delete $("lead-plot").dataset.selected;
  if (!sameSegment) { stacked = true; $("display-mean").checked = false; }
  $("compare-ecg").checked = false;
  $("compare-drift").checked = !steps.length && !!record.drift && !result;
  driftOptions($("drift-select"), duration());
  $("drift-select").value = record.drift?.mode ?? "off";
  if (!sameSegment) {
    $("drift-panel").open = !steps.length && (!!record.drift || record.qc.some((q,i)=>record.types[i]==="EEG" && Math.abs(q.mean)>1000));
  }
  const filter = result?.config?.mode === "filter" ? result.config : null;
  if (!sameSegment || filter) {
    $("preprocess").open = !!filter || $("drift-panel").open;
    $("filter-high").value = filter?.highpassHz ?? "";
    $("filter-low").value = filter?.lowpassHz ?? "";
    $("mains-hz").value = filter?.notchHz ?? "";
  }
  setComparison();

  const count = countFlags(record);
  $("qc-summary").textContent =
    (count ? count + " 路建议复核" : "查看报告") +
    (record.events.length ? " · " + record.events.length + " 个事件" : "");
  $("inspect").classList.toggle("flagged", count > 0);
  clean = result?.clean ?? null;
  metrics = result?.metrics ?? null;
  applied = result?.config ?? null;
  auditLog = result?.log ?? null;
  if (sameSegment) {
    $("export").disabled = !outputSignals();
    $("strength").disabled = $("reset").disabled = false;
    showDriftStats();
    updateMetrics();
    updateDetection();
    redrawConfig();
    timeline();
    return;
  }
  offset = 0;
  const limit = Math.min(60, duration());
  const sizes = [0.5, 1, 2, 5, 10, 20, 30].filter((s) => s < limit);
  sizes.push(limit);
  $("window").replaceChildren(
    ...sizes.map((s) => new Option(nice(s) + " s / 窗", s)),
  );
  windowSeconds = Math.min(5, limit);
  $("window").value = windowSeconds;
  channel = Math.max(0, record.types.indexOf("EEG"));
  showDriftStats();
  hover = null;
  $("ecg-channel").innerHTML =
    '<option value="">选择心电通道</option>' +
    record.names
      .filter((_, i) => record.types[i] === "ECG")
      .map((name) => `<option value="${html(name)}">${html(name)}</option>`)
      .join("");
  const namedECG = record.names[record.types.indexOf("ECG")];
  $("ecg-channel").value = namedECG ?? "";
  $("ecg-method").value = applied?.lagged ? "lag" : "sync";
  $("eog-fit").value = applied?.byEvent ? "events" : "all";
  $("ica-size").value = applied?.fullRank ? "full" : "quick";
  if (applied?.mode === "targeted") {
    setTargets(applied.targets);
    if (applied.targets.includes("ecg"))
      $("ecg-channel").value = applied.ecgChannel;
  }
  mode = applied?.mode === "targeted" && applied.targets.includes("ecg") ? "ecg"
    : ["targeted", "ica", "eog"].includes(applied?.mode) ? applied.mode : "auto";
  $("expert-tools").open = mode !== "auto";
  $("strength").value = applied && mode !== "auto" ? applied.strength : 85;
  $("channel").innerHTML = record.names
    .map((n, i) => `<option value="${i}">${html(n)}</option>`)
    .join("");
  $("channel").value = String(channel);
  if (view === "spectrum") document.querySelector('[data-view="wave"]').click();
  $("file-name").textContent = record.name;
  $("file-name").title = record.name;
  const seg = record.segment;
  $("switch-segment").hidden = true;
  $("switch-segment").onclick = null;
  $("file-state").textContent = seg
    ? `第 ${seg.number}/${seg.count} 段 · 起点 ${nice(record.origin)} s`
    : record.physionet ? "PhysioNet 实录 · 闭眼静息"
    : record.sample
      ? "合成示例已加载"
      : "本地文件已加载";
  $("sample-rate").innerHTML = nice(record.fs) + " <small>Hz</small>";
  $("channel-count").innerHTML = record.names.length + " <small>ch</small>";
  $("duration").innerHTML = nice(duration()) + " <small>s</small>";
  $("export").disabled = !outputSignals();
  $("run").disabled = false;
  $("strength").disabled = false;
  $("reset").disabled = false;
  redrawConfig();
  updateMetrics();
  updateDetection();
  timeline();
}
let workerAvailable = true;
function setProcessing(value) {
  busy = value;
  $("cancel-run").hidden = $("progress-line").hidden = !value;
  if (value) {
    $("viewer").dataset.status = "working";
    $("last-run").hidden = true;
    $("progress-line").firstElementChild.style.width = "0%";
  }
  $("reset").disabled = $("strength").disabled = value;
  $("export").disabled = value || !outputSignals();
  redrawConfig();
}
function createWorker() {
  return new Worker(new URL("./worker.js?v=9", import.meta.url), {
    type: "module",
    credentials: "same-origin",
  });
}

async function run(config = settings()) {
  if (busy || (config.mode === "auto" && (!syncReview || syncReview.index < 0))) return;
  if (config.mode === "filter" && filterProblem(config,record)) return;
  if (config.mode === "ica") {
    if (icaProblem(record)) return;
    config.strength = 100;
  }
  if (config.mode === "targeted" && targetProblem(config, record)) {
    redrawConfig();
    return;
  }
  activeJob?.abort();
  const job = new AbortController();
  const signal = job.signal;
  activeJob = job;
  pause();
  setProcessing(true);
  setStatus("正在处理…");
  const source = record;
  const progress = (value) => {
    if (signal.aborted) return;
    const percent = Math.round(value * 100) + "%";
    $("progress-line").firstElementChild.style.width = percent;
    setStatus("处理中 " + percent);
  };
  let result;
  try {
    if (config.mode === "ica") {
      setStatus("正在分离 ICA 成分…");
      result = await reviewICA(source, config, channel, offset, signal, dialog, (ica) =>
        tryWorker(createWorker, { ica }, signal, progress),
      );
      if (signal.aborted) return;
      if (!result) {
        activeJob = null;
        setProcessing(false);
        return;
      }
    } else {
      const payload = {
        record: { ...source, events: config.profile ? source.events.map(({onset,label,source})=>({onset,label,source})) : undefined, beforeECG: undefined, beforeDrift: undefined },
        config,
      };
      if (config.profile?.eyeSync?.ok) {
        const initial=steps[0]?.record ?? source;
        const raw=initial.beforeECG ?? initial.beforeDrift?.channels ?? initial.channels;
        payload.eyeInput={byLead:syncReview.byLead,original:raw===source.channels?null:raw};
      }
      if (config.mode === "auto") {
        const {byLead, events, warnings} = syncReview;
        payload.scan = {byLead, events, warnings};
      }
      if (workerAvailable) {
        result = await tryWorker(createWorker, payload, signal, progress);
        if (signal.aborted) return;
        if (!result) workerAvailable = false;
      }
      if (!result) {
        setStatus("正在页面内处理…");
        result = await processRecord(payload, progress, async () => {
          // Yield between channels so the timeline can repaint and a new file
          // or example can cancel the previous run.
          await new Promise((resolve) => setTimeout(resolve, 0));
          if (signal.aborted)
            throw new DOMException("已取消处理", "AbortError");
        });
      }
      if (signal.aborted) return;
    }
    changeIndex = 0;
    $("lead-source").value = "both";
    $("wave-difference").setAttribute("aria-pressed","false");
    clean = result.clean;
    auditLog = result.log ?? null;
    if ($("compare-ecg").checked || $("compare-drift").checked) {
      $("compare-ecg").checked = $("compare-drift").checked = false;
      setComparison();
    }
    metrics = result.metrics;
    applied = config;
  } catch (error) {
    if (signal.aborted) return;
    activeJob = null;
    setProcessing(false);
    $("viewer").dataset.status = "pending";
    setStatus("处理失败");
    notify(error.message || "处理失败，请重试。");
    return;
  }
  activeJob = null;
  setProcessing(false);
  updateMetrics();
  draw();
  await storeResult(source, result, config);
}

async function storeResult(source, result, config) {
  const message = result.metrics.eogRegression
    ? (result.metrics.removed ? "EOG 回归已修改波形，需复核" : "未修改输入")
    : !result.log ? "处理完成" : result.log.changed ? "已修改，去噪效果需复核" :
    (source.drift ? "基线已校正，AI 未再修改 · " : "未修改输入 · ") +
    explainUnchanged(result.log, source.types.filter(t => t === "EEG").length).title;
  try {
    await saveEntry({ id: crypto.randomUUID(), time: Date.now(), record: source, steps, ...result, config });
    notify(message + "，已保存到处理记录。");
  } catch {
    notify(message + "。本地存储不可用，请导出报告。");
  }
  if (!$("history-page").hidden) renderHistory();
}

let database;
function openDB() {
  if (database) return database;
  database = new Promise((resolve, reject) => {
    const request = indexedDB.open("neuroclean-sessions", 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      const sessions = db.objectStoreNames.contains("sessions")
        ? request.transaction.objectStore("sessions")
        : db.createObjectStore("sessions", { keyPath: "id" });
      const summaries = db.createObjectStore("summaries", { keyPath: "id" });
      const cursor = sessions.openCursor();
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (row) {
          summaries.put(summary(row.value));
          row.continue();
        }
      };
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}
function summary(entry) {
  return {
    id: entry.id,
    time: entry.time,
    name: entry.record.name,
    channelCount: entry.record.names.length,
    drift: entry.record.drift?.label,
    previous: entry.steps?.map(s=>stepName(s.config)).join(" → "),
    config: entry.config,
  };
}
async function saveEntry(entry) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["sessions", "summaries"], "readwrite");
    const sessions = tx.objectStore("sessions"),
      summaries = tx.objectStore("summaries");
    sessions.put(entry);
    summaries.put(summary(entry));
    const request = summaries.getAll();
    request.onsuccess = () => {
      for (const stale of request.result
        .sort((a, b) => b.time - a.time)
        .slice(8)) {
        sessions.delete(stale.id);
        summaries.delete(stale.id);
      }
    };
    tx.oncomplete = resolve;
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}
async function storedData(storeName, id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const store = db.transaction(storeName).objectStore(storeName);
    const request = id ? store.get(id) : store.getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
let historyVersion = 0;
async function renderHistory() {
  const version = ++historyVersion,
    root = $("history-list");
  try {
    const list = (await storedData("summaries")).sort(
      (a, b) => b.time - a.time,
    );
    if (version !== historyVersion) return;
    root.innerHTML = list.length
      ? list
          .map(
            (e, i) =>
              `<div class="history-row"><i>${icon("file-wave")}</i><div class="history-copy"><b translate="no">${html(e.name)}</b><small>${e.drift ? html(e.drift)+" → " : ""}${e.previous ? html(e.previous)+" → " : ""}${html(stepName(e.config))} · ${e.channelCount} 路</small></div><time>${html(new Date(e.time).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }))}</time><button class="outline-btn" data-restore="${i}">查看结果</button></div>`,
          )
          .join("")
      : `<div class="empty-state">尚无处理记录。运行一次去噪后，结果会保存在这里。</div>`;
    all("[data-restore]", root).forEach(
      (button) =>
        (button.onclick = async () => {
          button.disabled = true;
          try {
            const entry = await storedData(
              "sessions",
              list[Number(button.dataset.restore)].id,
            );
            if (!entry) {
              await renderHistory();
              notify("该条记录已从本地存储移除。");
              return;
            }
            loadRecord(entry.record, entry);
            navigate("workspace");
            notify("已载入处理记录。");
          } catch {
            notify("无法读取此记录，请重试。");
          } finally {
            button.disabled = false;
          }
        }),
    );
  } catch {
    root.innerHTML =
      '<div class="empty-state">此浏览器无法读取本地记录。</div>';
  }
}
let pythonPanel;
$("engine").onchange = () => navigate($("engine").value === "python" ? "python" : "workspace");
function navigate(route, focus = null) {
  const example = route === "demo" || route === "conflict";
  let page = example ? "lab" : route === "research" ? "guide" : route;
  if (!["workspace", "python", "lab", "history", "guide"].includes(page))
    page = "workspace";
  pause();
  if (page === "workspace" || page === "python")
    $("engine").value = page === "python" ? "python" : "ai";
  if (page === "python") {
    pythonPanel ??= setupPython(() => record, download,
      () => new Worker(new URL("./python-worker.js", import.meta.url)),
      String(new URL("./mne-engine.py", import.meta.url)),
      (files, accept) => showInspector({files, python:true, html, icon, dialog, download, read:readFiles,
        load: (d, checkedFiles) => accept(d.channelProfile, checkedFiles, d.pairingConfirmed)}));
    pythonPanel.refresh();
  }
  const titles = {
    python: ["<span>Python</span> Engine", "生成本机 MNE 脚本，或通过 Pyodide 在浏览器处理。AI 工作台结果独立保留。"],
    workspace: [
      "<span>EEG</span> 智能去噪工作台",
      "本地分析多导联脑电，查看哪些片段被修改，哪些被保留。",
    ],
    lab: route === "conflict" ? ["慢波与眨眼", "合成示例 · 打开「节律保护」，检查第 4 秒附近的重叠区间。"] : example
      ? ["眨眼去噪对照", "点击额区和枕区电极，对比同一次合成眨眼。"]
      : ["保真实验室", "在同一段脑电上，对照带通滤波与两种 CNN 的节律变化。"],
    history: ["处理记录", "查看本地记录，恢复去噪参数和处理结果。"],
    guide: ["使用指南", "了解数据导入、伪迹检测和波形对比。"],
  };
  $("hero-actions").hidden = page !== "workspace" && !example;
  $("try-blink").hidden = $("hero-import").hidden = example;
  $("hero-study").hidden = !example;
  document.body.dataset.route = page;
  document.body.classList.toggle("demo", example);
  $("hero-title").innerHTML = titles[page][0];
  $("hero-description").textContent = titles[page][1];
  all(".page").forEach((el) => (el.hidden = el.id !== page + "-page"));
  all("[data-page]").forEach((el) => {
    const active = el.dataset.page === (page === "python" ? "workspace" : page);
    el.classList.toggle("active", active);
    if (active) el.setAttribute("aria-current", "page");
    else el.removeAttribute("aria-current");
  });
  const hash = "#" + (example || route === "research" ? route : page);
  if (location.hash !== hash) history.replaceState(null, "", hash);
  if (page === "lab") showLab(example, focus, route);
  window.scrollTo(0, 0);
  if (route === "research") {
    $("research-page").open = true;
    $("research-page").scrollIntoView();
  }
  updateJumpLinks();
  if (page === "history") renderHistory();
  if (page === "workspace") draw();
}
function dialog(title, body) {
  $("modal").classList.toggle(
    "pixel-dialog",
    !["导入 EEG 数据", "数据检查", "ICA 成分复核", "清洗决策记录", "科研助手", "研究配置", "API 设置","API settings"].includes(title),
  );
  $("modal-title").textContent = title;
  $("modal-body").innerHTML = body;
  icons($("modal-body"));
  if (!$("modal").open) $("modal").showModal();
}
function showSamples() {
  dialog(
    "选择示例数据",
    `<button class="sample-choice ${record.physionet ? "current" : ""}" data-sample="real">
      <i class="sample-icon"></i><div><b>实录 · 闭眼静息</b><small>S001R02 · 64 路 · 160 Hz · 无干净参考</small></div><span>61 s</span>${icon("arrow-right")}</button>
    <p class="dialog-text">Schalk (2009) · <a href="https://doi.org/10.13026/C28G6P" target="_blank" rel="noopener">PhysioNet EEGMMIDB 1.0.0</a> · <a href="https://opendatacommons.org/licenses/by/1-0/" target="_blank" rel="noopener">ODC-By 1.0</a></p>
    <p class="dialog-text">以下为含已知干净参考信号的合成 EEG，可用于比较降噪效果。</p>${samples.map((s) => `<button class="sample-choice ${record.sample === s.id ? "current" : ""}" data-sample="${s.id}"><i class="sample-icon"></i><div><b>${s.name}</b><small>${s.description}</small></div><span>${s.seconds} s</span>${icon("arrow-right")}</button>`).join("")}`,
  );
  all("[data-sample]").forEach(
    (b) =>
      (b.onclick = () => {
        $("modal").close();
        loadRecord(b.dataset.sample === "real" ? resting : demo(b.dataset.sample));
      }),
  );
}
function download(blob, name) {
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function csvCell(s) {
  return (
    '"' +
    String(s)
      .replace(/^(\s*[=+@-])/, "'$1")
      .replace(/"/g, '""') +
    '"'
  );
}
async function exportSignals() {
  const output = outputSignals();
  if (!output || busy) return;
  const data = record;
  const suffix = steps.length ? "_pipeline" : applied?.mode === "filter" ? "_filtered" : applied?.branch === "NC-auto-Mix" ? "_NC-auto-Mix" : clean ? "_clean" : record.drift ? "_baseline" : "_ecg";
  const tsv = $("export-type").value === "TSV";
  const sep = tsv ? "\t" : ",";
  const parts = [
    "\uFEFFtime_s" + sep + data.names.map(csvCell).join(sep) + "\n",
  ];
  const step = Math.max(256, Math.floor(80000 / output.length));
  $("export").disabled = true;
  try {
    if ($("export-type").value === "EDF+") {
      const blob = await exportEDF(data, output);
      if (record !== data || outputSignals() !== output) return;
      download(blob, data.name.replace(/\.[^.]+$/, "") + suffix + ".edf");
      notify("已导出 16 位 EDF+，记录时间为导出时间。");
      return;
    }
    for (let at = 0; at < output[0].length; at += step) {
      const rows = [];
      for (let i = at; i < Math.min(at + step, output[0].length); i++) {
        rows.push(
          (i / data.fs).toFixed(8) +
            sep +
            output
              .map((c, ch) =>
                data.triggerLabels?.[ch]?.[c[i]] != null
                  ? csvCell(data.triggerLabels[ch][c[i]])
                  : String(c[i]),
              )
              .join(sep) +
            "\n",
        );
      }
      parts.push(new Blob(rows));
      if (at + step < output[0].length) {
        await new Promise((r) => setTimeout(r, 0));
        if (data !== record || outputSignals() !== output) return;
      }
    }
    download(
      new Blob(parts, {
        type: tsv ? "text/tab-separated-values" : "text/csv;charset=utf-8",
      }),
      data.name.replace(/\.[^.]+$/, "") + suffix + "." + (tsv ? "tsv" : "csv"),
    );
    notify(
      data.events.length
        ? "信号已导出。事件表可在「数据检查」单独下载。"
        : "已导出全部通道，电压单位为 μV。",
    );
  } catch (error) {
    notify(error.message || "导出失败，请重试。");
  } finally {
    $("export").disabled = busy || !outputSignals();
  }
}
async function readFiles(files, options, signal) {
  const result = await tryWorker(
    () =>
      new Worker(new URL("./reader.js", import.meta.url), { type: "module" }),
    { files, options },
    signal,
    () => {},
  );
  if (signal.aborted) return;
  return result?.record ?? readRecording(files, options);
}
function importFile(files = [], current = null, initial = {}) {
  pause();
  showInspector({
    files,
    current,
    initial,
    html,
    dialog,
    icon,
    download,
    read: readFiles,
    load(d, selected, unit) {
      loadRecord(d);
      $("modal").addEventListener("close",()=>editPlan(),{once:true});
      if (d.segment) {
        // Keep the source files out of processing history and the denoising worker.
        const { number, count } = d.segment;
        const settings = {
          part: Math.min(number + 1, count),
          channelProfile: d.channelProfile,
          standard: d.standard,
          ecgName: d.cardiac?.name,
          unit,
        };
        $("switch-segment").hidden = false;
        $("switch-segment").onclick = () =>
          importFile(selected, null, settings);
        notify(`已载入第 ${number}/${count} 段，导出仅含本段。`);
      } else notify("检查完成，已载入 " + d.format + " 记录。");
    },
    go(ch, onset) {
      if (ch !== null) {
        $("channel").value = String(ch);
        $("channel").dispatchEvent(new Event("change"));
      } else {
        document.querySelector('[data-view="wave"]').click();
        offset = onset - windowSeconds / 2;
        timeline();
      }
      $("viewer").scrollIntoView({ block: "nearest" });
    },
  });
}
$("inspect").onclick = () => importFile([], record);
function expand(on) {
  $("viewer").classList.toggle("expanded", on);
  $("expand").setAttribute("aria-expanded", String(on));
  $("expand").innerHTML = icon(on ? "minimize" : "expand");
  $("expand").setAttribute("aria-label", on ? "收起信号视图" : "展开信号视图");
  $("expand").title = on ? "收起信号视图" : "展开信号视图";
  $("viewer").scrollIntoView({ block: "start" });
  draw();
}
$("guides").innerHTML = [
  [
    "准备 EEG 数据",
    "将连续记录和配套文件一起拖入工作台。支持 CSV、EDF、BDF、BrainVision、EEGLAB 等格式。CSV 可用 <code>time_s</code> 或 <code>time_ms</code> 标明时间。可选国际 10–20、10–10、10–5（仅匹配 10–10 子集）或其他布局。核对分区数、单位和通道类型后再导入。可在导入时或「基础预处理 → 基线校正」逐路去均值、去线性趋势或高通。校正以当前导入段为单位，重新质检后才检测。避免对慢波或 ERP 盲目高通。保真检查只比较基线校正之后的输入与去噪输出。同步心电电压请标为 ECG，通过心搏筛查后可在首次显示前校正。同步呼吸信号请标为 RESP，心率数值和光电脉搏波请标为 AUX。支持 32–2048 Hz，最多 256 路、单次处理 3200 万个采样值。BrainVision 超大记录可分段导入，点击「切换片段」继续处理。",
  ],
  [
    "可选滤波与连续处理",
    "在「基础预处理」设置高通、低通或工频陷波，点击「运行滤波」。滤波独立于去噪强度。复核波形后点击「用此结果继续」，重新检测后再运行下一步。直接试算其他方法会替换当前结果。点击「撤销处理」逐步返回。导出报告可查看处理顺序。",
  ],
  [
    "智能清洗 · 实验性",
    "工作台使用 Mix-F 试算疑似眼电。需强同步 EOG 支持（|r| ≥ 0.65），或同区支持、额前成对同步且占优。根据相对基线的绝对偏差估计双相事件范围。肌电只标注。与肌电或稳定谱峰重叠时保留原样。若仅有高频待查警报，需同步 EOG 支持，并额外检查高频包络变化（≤5%）。质检、TCN、节律和频带检查仍有效。比较 25%、50%、75%、100% 四档，在通过保护检查的候选中选择剩余眼电投影最小者。每次运行从工作台输入开始。阈值均属探索性设置。点击「查看决策依据」可按导联和时间复核。",
  ],
  [
    "多通道与共同事件",
    "时域默认叠放 8 路。选择「全部」可上下滚动浏览所有通道，点击波形放大单路。切换显示数量不影响导入、处理或导出。约每 125 ms 按电极名称分组，同组至少两路 EEG 同时命中同类伪迹才产生共同事件。点击眼电或肌电色条可定位相应事件，圆点标出所选事件的最大支持时刻，框线表示当前时间窗。按组内命中比例标出支持最强的传感器区域。全体 EEG 以 Cz 为共同参考时按原电极分组。未知或重复电极仅保留单路标记。密集电极图显示高分导联，点击「全部电极」可按名称、区域或命中状态查找。位置按常见电极名示意，无定位导联保留在列表。颜色表示事件分数，不能用于脑源定位。EOG、ECG 不计票。该规则尚未通过临床标注验证。全局色带提示复核时间，不代表每路都需要修复。",
  ],
  [
    "网页 ICA 复核",
    "展开「高级设置 → ICA 复核」，点击「拟合并复核 ICA」。浏览器在当前设备进行计算，至少需要 2 路 EEG 和 10 秒连续数据。快速模式最多分离 12 个成分，完整模式按有效秩分离。先在 1 Hz 高通副本上拟合，再切换预览导联查看原始波形与重建结果。结合成分波形和独立 EOG、ECG 参考判断，确认后才从整段 EEG 排除所选成分。短片段或记录中途电极移位可能让结果不可靠。",
  ],
  [
    "检查信号与指标",
    "「伪迹检测」用两个在 BLINK 和 BREAD 实录上训练的分类器标记原始信号中的疑似眨眼和肌电，分别以橙色和紫色显示。蓝色为低频待查，黄色为高频待查，绿色为节律保护。展开空间与生理证据可核对肌电分级和 TCN 噪信比。用箭头逐段核对标记，再决定是否写入修复。切换到频谱分析可查看功率谱密度。合成示例以已知参考信号计算信噪比提升，上传数据则显示移除分量的 RMS。RMS 衰减为处理前后均方根幅值的相对下降。",
  ],
  [
    "复核与保真实验",
    "点击「慢波冲突示例」查看合成眼电与慢周期重叠的情况。点击「复核此事件」进入保真实验室。优先保留当前命中导联，否则切换到首个命中导联。也可手动选择 EEG 通道与时间。实验单独使用原始记录中的 8 秒，不叠加工作台结果。选中时间线标记后可保留原样或预览修复。实验室的撤销仅影响预览。眼电注入使用模拟脉冲，只用于实验对照。在「门控研究」勾选论文 TCN，可对照同一标尺下的波形与实际处理区间。导出报告可保存当前窗口的图表和审核记录。",
  ],
  [
    "保存与研究使用",
    "CSV 和 TSV 保存相对秒数与所有通道。EDF+ 以 16 位量化保存信号和事件，记录时间为导出时间。点击「数据检查」可定位通道、事件，下载事件表和质量报告。最近 8 次手动处理结果保存在此浏览器，清除站点数据即可移除。此工具用于研究探索，模型尚未经临床验证，请结合实验条件复核可能的神经信号损失。",
  ],
]
  .map(
    ([title, body]) =>
      `<article class="card guide-card"><h3>${title}</h3><p>${body}</p></article>`,
  )
  .join("");
setupResearch(download);
$("open-research").onclick = $("all-models").onclick = () => {
  navigate("research");
  $("model-table").scrollIntoView();
};
$("downstream").onclick = () => {
  navigate("research");
  $("study-findings").scrollIntoView();
};
icons();
all("[data-page]").forEach(b => {
  b.onclick = () => {
    const page = b.dataset.page;
    navigate(page === "workspace" && $("engine").value === "python" ? "python" : page);
  };
});
document.querySelector(".brand").onclick = (e) => {
  e.preventDefault();
  navigate("workspace");
};
window.addEventListener("hashchange", () => navigate(location.hash.slice(1)));
$("profile").onclick = () =>
  dialog(
    "本地工作空间",
    `<p class="dialog-text">NeuroClean AI 在此浏览器内处理 EEG。手动运行去噪后，浏览器会在本机保存最近 8 条处理记录，包含信号。使用共享设备时，请在导出后清除站点数据。</p><button class="outline-btn" id="profile-history">查看处理记录 ${icon("arrow-right")}</button>`,
  );
$("modal-body").addEventListener("click", (e) => {
  if (e.target.closest("#profile-history")) {
    $("modal").close();
    navigate("history");
  }
});
$("close-dialog").onclick = () => $("modal").close();
$("modal").addEventListener("click", (e) => {
  if (e.target === $("modal")) {
    const r = $("modal").getBoundingClientRect();
    if (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    )
      $("modal").close();
  }
});
let blinkDemo, conflictRecord;
function showLab(example, focus, route) {
  $("lab-conflict").hidden = route === "conflict";

  if (route === "conflict") conflictRecord ??= prepareRecord(conflictDemo());
  $("lab-demo").textContent = example ? "返回当前记录 ↗" : "试用眨眼示例 ↗";
  $("lab-demo").onclick = () => navigate(example ? "lab" : "demo");

  if (route === "demo") blinkDemo ??= prepareRecord(demo("blink"));
  openLab(
    route === "conflict" ? conflictRecord : example ? blinkDemo : record,
    example ? 0 : channel,
    example ? 0 : focus ? focus.peak - 4 : offset,
    { html, dialog, download, focus, createWorker, shared: example ? null : syncReview,
      icaOutput: !example && applied?.mode === "ica" ? clean : null },
  );
}
$("try-conflict").onclick = $("lab-conflict").onclick = () => {
  navigate("conflict");
  document.querySelector('[data-jump="guard-panel"]').click();
};
$("try-blink").onclick = () => navigate("demo");
$("open-lab").onclick = () => navigate("lab");
$("hero-import").onclick = $("import").onclick = () => importFile();
function updateJumpLinks() {
  const links = all(".page:not([hidden]) [data-jump]:not([hidden])");
  if (!links.length) return;
  const bottom = scrollY + innerHeight >= document.documentElement.scrollHeight - 1;
  const active = !scrollY ? links[0] : bottom ? links.at(-1) :
    links.findLast(b => $(b.dataset.jump).getBoundingClientRect().top <= 70) ?? links[0];
  for (const b of links) {
    if (b === active) b.setAttribute("aria-current", "location");
    else b.removeAttribute("aria-current");
  }
}
window.addEventListener("scroll", updateJumpLinks, {passive:true});
for (const button of all("[data-jump]")) {
  button.onclick = () => {
    const target = $(button.dataset.jump);
    target.tabIndex = -1;
    target.focus({preventScroll:true});
    target.scrollIntoView({block:"start"});
  };
}
["dragenter", "dragover"].forEach((n) =>
  $("import").addEventListener(n, (e) => {
    e.preventDefault();
    $("import").classList.add("drag");
  }),
);
$("import").ondragleave = () => $("import").classList.remove("drag");
$("import").ondrop = (e) => {
  e.preventDefault();
  $("import").classList.remove("drag");
  if (e.dataTransfer.files.length) importFile([...e.dataTransfer.files]);
};
$("examples").onclick = showSamples;
$("target-list").innerHTML = artifactTypes.filter(type => !["ecg","muscle","mains"].includes(type.id))
  .map(
    (type) =>
      `<label class="target-choice" title="${html(type.hint)}"><input type="checkbox" value="${type.id}" aria-label="${type.label}"><span>${type.label}<small>${type.detail}</small></span></label>`,
  )
  .join("");
setTargets(["blink"]);
all("[data-method]").forEach(button => {
  button.onclick = () => {
    mode = button.dataset.method;
    if (mode === "auto") $("expert-tools").open = false;
    redrawConfig();
  };
});
$("expert-tools").ontoggle = () => {
  if (!$("expert-tools").open) {
    mode = "auto";
    redrawConfig();
  }
};
$("eog-fit").onchange = $("ica-size").onchange = $("target-options").onchange = redrawConfig;
$("strength").oninput = redrawConfig;
$("reset").onclick = () => {
  $("strength").value = 85;
  $("eog-fit").value = "all";
  $("ica-size").value = "quick";
  $("ecg-method").value = "sync";
  mode = "auto";
  $("drift-select").value = record.drift?.mode ?? "off";
  $("expert-tools").open = false;
  setTargets(["blink"]);
  $("mains-hz").value = $("filter-high").value = $("filter-low").value = "";
  redrawConfig();
  notify("已恢复默认去噪配置。");
};
$("cancel-run").onclick = () => {
  if (!activeJob) return;
  activeJob.abort();
  activeJob = null;
  setProcessing(false);
  notify(clean ? "已取消，保留上次处理结果。" : "已取消，原始信号未改变。");
};
function currentProfile() {
  return applied?.profile ?? steps.at(-1)?.config.profile;
}
function usePlan() {
  return !!currentProfile() && mode==="auto";
}
function editPlan(draft) {
  const source=record;
  pause();
  openProfile(record,draft?null:currentProfile(),dialog,async config=>{
    const scan=syncReview;
    if (scan?.index<0) {
      setStatus("正在扫描各路 EEG…");
      await scan.ready;
    }
    if (source!==record || scan!==syncReview || busy) return;
    mode="auto";
    $("expert-tools").open=false;
    run(config);
  },!!clean,draft);
}
$("research-plan").onclick=()=>editPlan();
$("run").onclick=()=>usePlan()?editPlan():run();
$("export").onclick = exportSignals;
$("lead-toggle").onclick = () => {
  stacked = !stacked;
  hover = null;
  draw();
};
$("lead-scroll").onscroll = draw;
$("lead-size").onchange = $("lead-source").onchange = draw;
function chooseLead(i) {
  $("channel").value = String(i);
  $("channel").dispatchEvent(new Event("change"));
}
for (const step of [-1, 1]) {
  $(step < 0 ? "lead-prev" : "lead-next").onclick = () => {
    const n = Number($("lead-size").value);
    if (!n) return;
    chooseLead((Math.floor(channel / n) + step) * n);
  };
}
$("lead-plot").onclick = (e) => {
  const plot = $("lead-plot");
  const row = Math.floor((e.offsetY - 4) / Number(plot.dataset.pitch));
  if (row < 0 || row >= Number(plot.dataset.rows)) return;
  stacked = false;
  hover = null;
  chooseLead(Number(plot.dataset.leads.split(",")[row]));
};
$("channel").onchange = () => {
  channel = Number($("channel").value);
  showDriftStats();
  syncMap();
  updateDetection();
  draw();
};
all("[data-view]").forEach(
  (b) =>
    (b.onclick = () => {
      view = b.dataset.view;
      if (view === "detection") stacked = true;
      updateDetection();
      all("[data-view]").forEach((x) => {
        x.classList.toggle("selected", x === b);
        x.setAttribute("aria-pressed", String(x === b));
      });
      draw();
    }),
);
$("expand").onclick = () => expand(!$("viewer").classList.contains("expanded"));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("electrodes").open && $("viewer").classList.contains("expanded"))
    expand(false);
});
const timeWindow = $("window");
function zoom(index) {
  pause();
  timeWindow.selectedIndex = index;
  const next = Number(timeWindow.value);
  offset += (windowSeconds - next) / 2;
  windowSeconds = next;
  timeline();
}
timeWindow.onchange = () => zoom(timeWindow.selectedIndex);
$("zoom-in").onclick = () => zoom(timeWindow.selectedIndex - 1);
$("zoom-out").onclick = () => zoom(timeWindow.selectedIndex + 1);
$("timeline").oninput = () => {
  pause();
  offset = Number($("timeline").value);
  timeline();
};
$("play").onclick = () => {
  if (playing) {
    pause();
    return;
  }
  const max = duration() - windowSeconds;
  if (max <= 0) return;
  if (offset >= max - 0.015) offset = 0;
  playing = true;
  $("play").innerHTML = icon("pause");
  $("play").setAttribute("aria-label", "暂停播放");
  $("play").title = "暂停播放";
  let previous = performance.now();
  playTimer = setInterval(() => {
    const now = performance.now();
    offset += (now - previous) / 1000;
    previous = now;
    if (offset >= max) {
      offset = max;
      pause();
    }
    timeline();
  }, 70);
};
$("display-mean").onchange = $("wave-axis").onchange = draw;
for (const canvas of all("canvas")) {
  canvas.onpointermove = (e) => {
    const rect = canvas.getBoundingClientRect();
    const left = Number(canvas.dataset.left);
    hover = (e.clientX - rect.left - left) / (rect.width - left - 8);
    draw();
  };
  canvas.onpointerleave = () => {
    hover = null;
    draw();
  };
}
new ResizeObserver(draw).observe($("lead-plot"));
new ResizeObserver(draw).observe($("raw-plot"));
new ResizeObserver(draw).observe($("clean-plot"));
loadRecord(record);
navigate(location.hash.slice(1));

setupLanguage(()=>{draw();showResearchAudit();});
