import { eventTime, groupDecisionEvents, summarizeCleaning, buildExportManifest, eventOutcomeText, humanRowSummary, evidenceChips } from "./workbench-review.js";
import {presets, plan, profileAudit} from "./profile.js";
import {openProfile,profileResult} from "./profile-ui.js";
import { apiSettings } from "./api-settings.js";
import { openCopilot } from "./copilot-ui.js";
import { setupLanguage, localized } from "./i18n.js";
import { filterProblem, nextInput } from "./preprocess.js";
import { correctDrift, driftOptions, trend } from "./drift.js";
import {reviewSpatial, laneOf, labelOf, ocularText, showEvidence} from "./spatial.js";
import { setupPython } from "./python-ui.js";
import { labels as decisionLabels, outcomes, inspectAudit, explainUnchanged, explain } from "./audit.js";
import restingEDF from "./assets/S001R02.js";
import { nsr } from "./auto-clean.js";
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
import { inspect, qualityAt } from "./quality.js";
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
  if (config.emgOnly) return "EMG 参考回归（实验性）";
  if (config.mode === "auto" && config.emgRegression) return "眼电清洗 + EMG 参考回归";
  if (config.mode === "auto" && !config.branch) return "眼电清洗";
  if (config.mode === "auto") return config.branch === "NC-auto-Mix"
    ? "眼电清洗" : "历史局部去噪";
  if (config.mode === "eog") return config.byEvent ? "眨眼事件 EOG 回归" : "多通道 EOG 回归";
  if (config.mode === "ica")
    return (
      (config.mne ? "ICA  MNE " + config.mne : "浏览器 FastICA") +
      "  排除 IC " +
      (config.exclude || []).join("、")
    );
  if (config.mode === "review") return "CNN-F  已确认 " + config.segments.length + " 段";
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
    .join(" + ") + (config.scope ? " · EEG #" + (config.scope.channel + 1) + " · " + nice(config.scope.start) + "–" + nice(config.scope.end) + " s" : "");
}
function stepName(config) {
  return (config.profile ? config.profile.study+"  " : "") + methodName(config) + (config.mode === "targeted" ? "  "+config.strength+"%" : "");
}

// A step keeps its input, never a second copy of its output. The next
// step's input is that output. Keep this stack outside worker payloads.
let steps = [];
let studyConfig = null;
let regressionMode = "eog";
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
function settings(targetMode = "auto") {
  const config = {
    mode: targetMode === "ecg" ? "targeted" : targetMode,
    strength: targetMode === "auto" ? "adaptive" : Number($("strength").value),
  };
  if (targetMode === "auto") config.branch = "NC-auto-Mix";
  if (targetMode === "eog") {
    config.strength = 100;
    config.byEvent = $("eog-fit").value === "events";
  }
  if (targetMode === "ica") config.fullRank = $("ica-size").value === "full";
  if (targetMode === "ecg") config.lagged = $("ecg-method").value === "lag";
  if (config.mode === "targeted") {
    config.targets = targetMode === "ecg" ? ["ecg"] : all("#target-list input:checked").map(
      (input) => input.value,
    );
    if (targetMode === "targeted" && $("mark-scope").value !== "")
      config.scope = manual[$("mark-scope").value];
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
let workbenchActive = false;
let stacked = true;
let displayMode = "both";
let focusLeads = null;
let groupedEvents = [], lastSummaryLog;
let activeEventTab = "all";
let selectedEventId = null;
let selectedEventEntry = null;
let eventLimit = 30;

function setTools(open) {
  $("process-panel").hidden = !open;
  $("process-toggle").setAttribute("aria-expanded",String(open));
}
$("process-toggle").onclick = () => setTools($("process-panel").hidden);
$("only-review").onchange = renderGroupedEvents;
function enterWorkbench(compactHero = true) {
  workbenchActive = true;
  setTools(innerWidth >= 1024);
  $("welcome-stage").hidden = true;
  $("workbench-stage").hidden = false;
  $("assistant").hidden = false;
  if (compactHero) setHeroCompact(true);
  draw();
}
function setHeroCompact(compact) {
  document.body.classList.toggle("hero-compact", compact);
}
function setDrawer(open) {
  document.body.classList.toggle("drawer-open", open);
  $("drawer-backdrop").hidden = !open;
  $("drawer-toggle").setAttribute("aria-expanded", String(open));
}
function clearFocus(redrawNow = true) {
  focusLeads = null;
  $("focus-banner").hidden = true;
  if (redrawNow) draw();
}
function setDisplayMode(next, redrawNow = true) {
  displayMode = next;
  if (next !== "both") $("wave-difference").setAttribute("aria-pressed", "false");
  if ($("lead-source")) $("lead-source").value = next;
  for (const btn of all("[data-display]")) {
    const active = btn.dataset.display === next;
    btn.classList.toggle("selected", active);
    btn.setAttribute("aria-pressed", String(active));
  }
  if (redrawNow) draw();
}
function outputSignals() {
  return clean ?? (steps.length || record.drift || record.beforeECG ? record.channels : null);
}
let changeIndex = 0;
function compareWindow(signals) {
  const visible = Boolean(signals.clean) && view !== "spectrum";
  $("compare-bar").hidden = !visible;
  for (const btn of all("[data-display]")) {
    const needClean = btn.dataset.display !== "raw";
    btn.disabled = needClean && !signals.clean;
    const effective = signals.clean ? displayMode : "raw";
    const active = btn.dataset.display === effective;
    btn.classList.toggle("selected", active);
    btn.setAttribute("aria-pressed", String(active));
  }
  $("wave-changes").hidden = !visible;
  $("lead-panel").classList.toggle("overlay", visible && displayMode === "both");
  const diff = visible && $("wave-difference").getAttribute("aria-pressed") === "true";
  $("wave-difference").hidden = !visible || (displayMode !== "both" && !diff);
  $("wave-difference").textContent = diff ? "关闭差值" : "差值";
  const compare = $("compare-ecg").checked || $("compare-drift").checked;
  all(".output-title").forEach(el => el.textContent = diff ? "移除信号（原始 − 清洗后）" : comparisonLabels()[1]);
  if (!visible) return;
  signals.difference = diff;
  signals.displayMode = displayMode;
  const audit = compare ? null : auditLog;
  $("wave-jump").hidden = !audit?.ranges?.length;
  signals.summarize = text => {
    $("wave-jump").title = text;
  };
}
$("wave-difference").onclick = () => {
  const b = $("wave-difference");
  const next = b.getAttribute("aria-pressed") !== "true";
  if (next && displayMode !== "both") setDisplayMode("both", false);
  b.setAttribute("aria-pressed", String(next));
  draw();
};
$("wave-jump").onclick = () => {
  const ranges = auditLog?.ranges;
  if (!ranges?.length) return;
  const target = ranges[changeIndex++ % ranges.length];
  setDisplayMode("both", false);
  $("wave-difference").setAttribute("aria-pressed","true");
  clearFocus(false);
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
  if (steps.length) return ["上步输出","本步输出"];
  return [record.drift ? "基线校正后" : record.beforeECG ? "心电校正后" : "原始信号","清洗后"];
}
function setComparison() {
  changeIndex = 0;
  $("wave-difference").setAttribute("aria-pressed","false");
  const [input,output] = comparisonLabels();
  all(".input-title").forEach(el => el.textContent = input);
  all(".output-title").forEach(el => el.textContent = output);
  const nextMode = $("compare-drift").checked ? "clean" : "both";
  setDisplayMode(nextMode, false);
  $("cardiac-state").hidden = !!steps.length || !record.beforeECG;
  $("drift-state").hidden = !!steps.length || !record.drift;
  $("overlay-note").textContent = steps.length ? "色带基于上一步输出" : record.drift ? "色带基于基线校正后的输入" :
    record.beforeECG ? "色带基于心电校正后的输入" : "色带沿用原始信号标记";
  if (record.beforeECG) {
    const c = record.cardiac;
    $("cardiac-status").textContent = c.name + "  已校正 " + c.changed + "/" + c.leads.length +
      " 路 EEG  仅切换显示，分析与导出不变";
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
      if ($("workspace-page").hidden || !workbenchActive) return;
      const multiple = view !== "spectrum" && record.channels.length > 1;
      const multi = multiple && (stacked || !!focusLeads);
      const comparison = document.querySelector('[data-display="both"]');
      const en = document.documentElement.lang === "en";
      const label = multi ? (en ? "Overlay" : "叠加对比") : (en ? "Stacked" : "上下对比");
      if (comparison.textContent !== label) comparison.textContent = label;
      $("lead-toggle").hidden = !multiple;
      $("lead-toggle").textContent = multi ? "多通道" : "单通道";
      $("lead-toggle").title = multi ? "切换到单通道" : "切换到多通道";
      $("lead-toggle").setAttribute("aria-pressed", String(multi));
      $("channel").closest("label").hidden = multi;
      $("lead-tools").hidden = !multi;
      $("lead-pages").hidden = !multi || !!focusLeads;
      $("lead-panel").hidden = !multi;
      document.querySelector(".plots").hidden = multi;
      if ($("wave-axis-wrap")) $("wave-axis-wrap").hidden = multi || view === "spectrum";
      const signals = $("compare-ecg").checked
        ? { record: { ...record, channels: record.beforeECG }, clean: record.beforeDrift?.channels ?? record.channels }
        : $("compare-drift").checked
        ? { record: { ...record, channels: record.beforeDrift.channels }, clean: record.channels, baselineComparison:true }
        : { record, clean };
      $("display-mean-control").hidden = view === "spectrum" || (!multi && record.types[channel] !== "EEG");
      signals.demean = !$("display-mean-control").hidden && $("display-mean").checked;
      $("artifact-control").hidden = view !== "wave";
      const marks = view === "wave" && $("show-artifacts").checked;
      $("mark-caption").hidden = !marks;
      if (marks) signals.manual = manual;
      compareWindow(signals);
      if (multi) {
        $("axis-hint").hidden = true;
        drawLeads({
          ...signals,
          channel,
          offset,
          span: windowSeconds,
          review: syncReview,
          detection: reviewingChannel(),
          markArtifacts: marks,
          focusLeads,
          displayMode: signals.clean ? displayMode : "raw",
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
        shared: marks ? syncReview?.events : [],
        events: marks ? syncReview?.byLead[channel] ?? [] : [],
        eventIndex: reviewingChannel() ? eventIndex : -1,
        displayMode: signals.clean ? displayMode : "raw",
      });
    });
}
let channelEvents = [];
let eventIndex = -1;
const eventCache = new WeakMap();
let syncReview = null;
// Manual annotations are separate from detector evidence and automatic cleaning.
let manual = [];
function fillRange() {
  pause();
  $("mark-lead").value = String(channel);
  $("mark-start").value = Number(offset.toFixed(6));
  $("mark-end").value = Math.min(duration(), Number((offset + windowSeconds).toFixed(6)));
}
$("mark-window").onclick = fillRange;
$("manual-tools").ontoggle = () => {
  if ($("manual-tools").open) fillRange();
};
function showMarkedWave() {
  pause();
  clearFocus(false);
  stacked = true;
  $("show-artifacts").checked = true;
  document.querySelector('[data-view="wave"]').click();
}
function locateMark(m) {
  showMarkedWave();
  chooseLead(m.channel);
  offset = eventTime(m) - windowSeconds / 2;
  timeline();
  if (innerWidth < 1024) setTools(false);
}
function showMarks(selected) {
  const scope = $("mark-scope");
  scope.options.length = 1;
  $("manual-list").replaceChildren();
  for (const [index, m] of manual.entries()) {
    const title = record.names[m.channel] + " · " + m.start.toFixed(3) + "–" + m.end.toFixed(3) + " s";
    const row = document.createElement("div");
    const jump = document.createElement("button"), remove = document.createElement("button");
    jump.type = remove.type = "button";
    jump.textContent = title + " · " + m.type.toUpperCase();
    jump.translate = false;
    jump.onclick = () => locateMark(m);
    remove.textContent = "×";
    remove.setAttribute("aria-label", "移除标注 " + title);
    remove.onclick = () => {
      const active = manual[scope.value];
      manual.splice(index,1);
      showMarks(active);
      if (!manual.length) picked.delete("manual");
      if (active === m) { setTargets([]); picked.delete("targeted"); }
      redrawConfig();
      draw();
    };
    row.append(jump, remove);
    $("manual-list").append(row);
    const option = new Option(jump.textContent, String(index));
    option.translate = false;
    scope.add(option);
    if (selected === m) scope.value = String(index);
  }
  updateMarkExport();
}
function updateMarkExport() {
  $("sync-save").disabled = !syncReview || syncReview.index < 0 ||
    !(manual.length || syncReview.warnings.length || syncReview.byLead.some(list=>list.length));
}
$("manual-form").onsubmit = e => {
  e.preventDefault();
  const start = $("mark-start").valueAsNumber, end = $("mark-end").valueAsNumber;
  const i = Number($("mark-lead").value);
  if (start < 0 || end > duration() || !(end > start) || record.types[i] !== "EEG")
    return notify("请核对 EEG 导联和起止时间。");
  const mark = {channel:i, start, end, type:$("mark-type").value};
  manual.push(mark);
  showMarks(mark);
  pick("manual");
  setTargets([]);
  picked.delete("targeted");
  redrawConfig();
  locateMark(mark);
};
function showDetection() {
  showMarkedWave();
  $("channel-review").open = true;
  if (innerWidth < 1024) { setTools(false); setDrawer(true); }
  $("channel-review").scrollIntoView({block:"nearest"});
};
function tcnResult(source) {
  pause();
  const fs = source.fs, raw = source.channels[channel];
  const size = Math.round(2 * fs);
  if (fs < 125 || raw.length < size || record.types[channel] !== "EEG")
    return notify("请选择不少于 2 秒、采样率至少 125 Hz 的 EEG 导联。");
  const first = Math.max(0, Math.min(raw.length - size, Math.round((offset + windowSeconds / 2 - 1) * fs)));
  const risk = qualityAt(source.qc[channel], first/fs, (first+size)/fs);
  const estimate = risk > 1 ? null : nsr(raw, fs, first);
  return "TCN · " + record.names[channel] + " · " + nice(first/fs) + "–" + nice((first+size)/fs) + " s\n" +
    (estimate ? "EOG NSR " + estimate.eog.toFixed(1) + " dB · EMG NSR " + estimate.emg.toFixed(1) + " dB" : "信号质量不足，无法估计") +
    "\n实验性估计，不改变波形。";
}
function showTCN(text) {
  const panel = $("tcn-result");
  panel.textContent=text;
  panel.hidden = false;
  if (innerWidth < 1024) { setTools(false); setDrawer(true); }
  panel.scrollIntoView({block:"nearest"});
};

async function scanLeads(source) {
  const byLead = source.channels.map(() => []);
  const eeg = source.types.flatMap((t, i) => (t === "EEG" ? [i] : []));
  const state = (syncReview = {
    controller: new AbortController(),
    byLead,
    waveMarks: byLead.map(() => []),
    warnings: [],
    eeg,
    events: [],
    index: -1,
  });
  $("sync-prev").disabled = $("sync-next").disabled = true;
  $("sync-save").disabled = true;
  $("sync-names").textContent = "";
  $("ocular-note").hidden = $("hf-warning").hidden = true;
  $("sync-physio").replaceChildren();
  all("[data-lane]").forEach(lane => lane.classList.remove("current"));
  $("sync-map").hidden = $("event-strip").hidden = $("sync-lab").hidden = true;
  $("event-strip").querySelector("strong").textContent = source.segment ? "当前片段" : "全段共同事件";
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
    if (channel === i && reviewingChannel()) {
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
  state.waveMarks = byLead.map(list => list.filter(e => ["blink","muscle"].includes(laneOf(e))));
  $("hf-warning").hidden = !state.warnings.length;
  $("hf-warning").textContent = state.warnings.length + " 路存在持续高频噪声，可在「通道质检」检查电极。";
  if (reviewingChannel()) updateDetection();
  $("sync-prev").disabled = $("sync-next").disabled = !state.events.length;
  drawOverview($("event-strip"), state.events, duration(), e => {
    if (state !== syncReview) return;
    syncEvent(0, e);
    centerOnEvent(e);
  });
  $("sync-lab").hidden = !state.events.length || source.fs < 100 || duration() < 8;
  syncEvent(0);
  updateMarkExport();
  redrawConfig();
  updateMetrics();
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
    `${outside ? "窗外" : "共同事件"} ${state.index + 1}/${events.length}  ${labelOf(e)} ${e.start.toFixed(3)}–${e.end.toFixed(3)} s`;
  $("sync-names").textContent =
    `${e.area}组内初筛 ${Math.round(e.share * 100)}%  非概率`;
  syncMap();
  if (step) centerOnEvent(e);
}
function centerOnEvent(e) {
  pause();
  const time = eventTime(e);
  offset = time - windowSeconds / 2;
  if (reviewingChannel() && record.types[channel] === "EEG") {
    const local = channelEvents.findIndex(
      v => v.type === e.type && v.start <= time && time < v.end,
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
  $("ocular-note").hidden = true;
  $("ocular-note").dataset.laneType = event ? laneOf(event) : "";
  if (event?.emg) {
    const m = event.emg;
    const hit = localMuscle(event);
    $("sync-lab").textContent = "实验室复核 " + record.names[hit?.emg.lane === m.lane ? channel : m.i] + " ↗";
  } else {
    $("sync-lab").textContent = "实验室复核 ↗";
  }
  const panel = $("sync-physio");
  panel.parentElement.ontoggle = () => {
    if (!panel.parentElement.open) return;
    if (!event && reviewingChannel() && channelEvents[eventIndex]) {
      showEvidence(panel,record,channel,channelEvents[eventIndex]);
      return;
    }
    const hit = localMuscle(event);
    showEvidence(panel,record,channel,hit ? {...event,emg:hit.emg} : event,offset+windowSeconds/2);
  };
  panel.parentElement.ontoggle();
  showMontage($("sync-map"), record, syncReview.byLead, event, channel, (i) => {
    clearFocus(false);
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
            manual,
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

function reviewingChannel() {
  return view === "wave" && $("channel-review").open;
}
$("channel-review").ontoggle = () => {
  updateDetection();
  draw();
};
function updateDetection() {
  const unit = record.units[channel];
  all(".unit").forEach(
    (el) =>
      (el.textContent = view === "spectrum" ? "dB (" + unit + "²/Hz)" : unit),
  );
  $("channel-review").hidden = view !== "wave";
  $("review-lead").textContent = record.names[channel];
  if (!syncReview) {
    const pending = scanLeads(record);
    syncReview.ready = pending;
  }
  $("overlay-note").hidden = true;
  eventIndex = -1;
  if (!reviewingChannel()) return;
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
  $("blink-count").textContent = `疑似眨眼 ${blinkCount-pending} 处`;
  $("pending-count").textContent = `低频待核对 ${pending} 处`;
  const count = lane => channelEvents.filter(e=>laneOf(e)===lane).length;
  $("high-count").textContent = syncReview?.warnings.some(w => w.channel === channel)
    ? "高频待核对 " + count("high") + " 处（持续）" : "高频待核对 " + count("high") + " 处";
  $("protect-count").textContent = "节律保护 " + count("protect") + " 处";
  $("muscle-count").textContent =
    record.fs < 80
      ? "肌电需 ≥ 80 Hz"
      : `疑似肌电 ${count("muscle")} 处`;
  $("prev-event").disabled = $("next-event").disabled = !channelEvents.length;
  $("event-status").textContent = isReference
    ? "请选择 EEG 通道"
    : channelEvents.length
      ? ""
      : "本通道未检出标记";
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
    `${index + 1}/${channelEvents.length}  ${label} ${event.start.toFixed(2)}–${event.end.toFixed(2)} s`;
}

function stepEvent(step) {
  pause();
  const count = channelEvents.length;
  if (!count) return;
  $("show-artifacts").checked = true;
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
  $("filter-options").disabled = busy;
  const note = $("filter-note");
  note.classList.toggle("invalid", !!problem && !!(config.highpassHz != null || config.lowpassHz != null || config.notchHz));
  note.textContent = note.classList.contains("invalid") ? problem
    : config.highpassHz && record.drift?.hz ? "此记录已做过高通，请核对是否需要再次滤波。"
    : config.highpassHz >= 0.5 ? "可能削弱慢波和 ERP。"
    : config.highpassHz === 0.1 ? "首尾约 10 秒可能受滤波影响。" : "";
}
function updateDriftControls() {
  $("drift-panel").hidden = !!steps.length;
  $("drift-locked").hidden = !steps.length;
  const selection = $("drift-select").value;
  const pending = selection !== (record.drift?.mode ?? "off");
  $("drift-select").disabled = busy;
  $("drift-note").textContent = clean && pending ? "应用后会清除当前去噪结果。" : "";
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
    stats = "均值 "+value("meanUv")+" μV  斜率 "+value("slopeUvPerSec")+" μV/s";
  } else if (!d && record.types[channel]==="EEG") {
    const t = trend(record.channels[channel],record.fs);
    stats = "均值 "+display(t.meanUv)+" μV  斜率 "+display(t.slopeUvPerSec)+" μV/s";
  }
  $("drift-stats").textContent = record.names[channel]+"  "+stats;
  if (d) $("drift-status").textContent = d.label+"  "+d.leads.length+" 路已校正"+
    (d.skipped.length ? "  "+d.skipped.length+" 路跳过" : "")+
    "  检测及去噪基于校正后输入，切换对比不影响导出";
}

async function changeDrift(selection) {
  if (busy || steps.length || selection === (record.drift?.mode ?? "off")) return;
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
// A draft never becomes a recommendation just because the last option was cleared.
let custom = false, completedOrder = null;
const picked = new Set();
function pick(key, enabled = true) {
  custom = true;
  completedOrder = null;
  if (enabled) picked.add(key);
  else picked.delete(key);
}
function selectedPlan() {
  if (!custom) return [studyConfig ?? (record.fs < 125 || duration() < 8
    ? {mode:"observe"} : settings())];
  const list = [];
  const drift = $("drift-select").value;
  if (drift !== (record.drift?.mode ?? "off")) list.push({mode:"baseline",drift});
  const filter = filterSettings();
  if ([filter.highpassHz,filter.lowpassHz,filter.notchHz].some(v=>v!=null)) list.push(filter);
  for (const id of ["nc","tcn","manual"]) if (picked.has(id)) list.push({mode:id});
  for (const id of picked) {
    if (["eog","ecg","targeted"].includes(id)) list.push(settings(id));
    if (id === "mix") list.push(studyConfig ?? settings());
    if (id === "emg") list.push({mode:"auto",branch:"NC-auto-Mix",emgRegression:true,emgOnly:true,strength:"adaptive"});
  }
  if (picked.has("ica")) list.push(settings("ica"));
  return list;
}
const readOnly = c => ["nc","tcn","manual"].includes(c.mode);
function planLabel(c) {
  if (c.mode==="baseline") return $("drift-select").selectedOptions[0].textContent;
  if (c.emgOnly) return "EMG 参考回归（实验性）";
  if (c.mode==="auto") return "Mix-F 局部眼电校正";
  if (c.mode==="ica") return "ICA 分离与人工复核" + (c.fullRank ? " · 完整" : " · 快速");
  if (c.mode==="nc") return "NeuroClean 检测";
  if (c.mode==="tcn") return "TCN 辅助检测（实验性）";
  if (c.mode==="manual") return "复核手动标注";
  if (c.mode==="targeted" && !c.targets.length) return "指定伪迹片段处理";
  return stepName(c);
}
function planProblem(c) {
  if (c.mode==="filter") return filterProblem(c,record);
  if (c.mode==="targeted") return targetProblem(c,record);
  if (c.mode==="ica") return icaProblem(record);
  if (c.mode==="eog" && !record.types.includes("EOG")) return "需要同步 EOG 参考通道，请先在「通道质检」核对类型。";
  if (c.mode==="tcn" && (record.fs<125 || duration()<2 || record.types[channel]!=="EEG"))
    return "请选择不少于 2 秒、采样率至少 125 Hz 的 EEG 导联。";
  if (c.mode==="manual" && !manual.length) return "请先添加标注。";
  if (c.emgOnly && $("auto-emg-option").hidden) return "当前配置不支持 EMG 参考回归。";
  return "";
}
function renderPlan() {
  const list=selectedPlan(), onlyScan=custom && list.length>0 && list.every(readOnly);
  $("recommended-plan").hidden=custom;
  $("custom-plan").hidden=!custom;
  $("advanced-tools").inert=$("custom-plan").inert=busy;
  $("regression-pick").checked=picked.has(regressionMode);
  $("use-regression").hidden=regressionMode==="targeted";
  const mode=list[0]?.mode;
  $("plan-model").hidden=mode!=="auto";
  if (custom) {
    $("plan-order").replaceChildren(...(completedOrder ?? list.map(planLabel)).map(label=>{
      const li=document.createElement("li");
      li.textContent=label;
      return li;
    }));
  } else {
    $("plan-order").replaceChildren();
    const focus=studyConfig?.profile;
    const context=focus ? focus.band.join("–")+" Hz · " : "";
    $("recommendation").textContent=context+(mode==="observe" ? "仅识别和审核，保留原始波形。"
      : mode==="filter" ? studyConfig.notchHz+" Hz · 仅处理质检提示工频的 EEG"
      : "多通道定位 → 参考与空间证据 → TCN 强度复核 → Mix-F 局部试算 → 保真审核。证据不足时保留原样。");
  }
  const problem=completedOrder ? "已完成方案，可逐步撤销。" : !list.length ? "请选择处理步骤或恢复推荐方案。" : list.map(planProblem).find(Boolean);
  const scanning=list.some(c=>["auto","nc"].includes(c.mode) || c.profile?.eyeSync?.ok) && (!syncReview || syncReview.index<0);
  $("run").disabled=busy || !!problem || scanning;
  $("run").querySelector("span").textContent=busy ? "处理中…" : onlyScan ? "运行识别"
    : custom ? "执行所选处理" : mode==="observe" ? "仅识别与审核" : "智能清洗";
  $("review-note").textContent=problem || (scanning ? "正在扫描各路 EEG…" :
    clean && !onlyScan ? "运行将替换当前预览。" : "");
}

function redrawConfig() {
  const muscle = document.querySelector('#target-list input[value="muscle"]');
  const marked = manual[$("mark-scope").value]?.type === "muscle";
  muscle.disabled = !marked || record.fs < 80;
  if (muscle.disabled) muscle.checked = false;
  $("emg-policy").textContent = record.fs < 80 ? "肌电需 ≥ 80 Hz" : !marked
    ? "肌电仅限手动标注的肌电片段。"
    : "局部衰减约 25 Hz 以上的突发活动，可能影响真实脑电。";
  const eligible = record.fs>=125 && duration()>=8;
  $("mix-option").hidden = !eligible || (!!studyConfig && studyConfig.mode!=="auto");
  $("auto-emg-option").hidden = !!studyConfig || !record.types.includes("EMG") || !eligible;
  $("auto-emg").disabled = busy;
  const regConfig = settings(regressionMode);
  updateDriftControls();
  updateFilter();
  showWorkflow();

  const targeted = regConfig.mode === "targeted";
  all("[data-method]").forEach(button => {
    button.disabled = busy;
    button.setAttribute("aria-pressed", button.dataset.method === regressionMode);
  });
  $("target-range").hidden = regressionMode !== "targeted";
  $("target-options").hidden = !targeted;
  $("target-options").disabled = busy;
  $("target-list").hidden = $("target-legend").hidden = $("emg-policy").hidden = regressionMode === "ecg";
  $("ecg-option").hidden = $("ecg-model").hidden = regressionMode !== "ecg";
  $("eog-fit").disabled = $("ica-size").disabled = busy;
  $("lag-hint").hidden = !regConfig.lagged;
  const lags = metrics?.lags;
  $("lag-results").hidden = !lags || !regConfig.lagged || applied?.ecgChannel !== regConfig.ecgChannel;
  if (!$("lag-results").hidden) {
    const count = lags.filter(l => l.ms !== null).length;
    $("lag-results").querySelector("summary").textContent =
      "上次时延回归：处理 " + count + "/" + lags.length + " 路 EEG";
    $("lag-results").querySelector("div").textContent = lags.map(l =>
      l.name + " " + (l.ms === null ? "保留" : nice(l.ms) + " ms")
    ).join(" ｜ ");
  }

  $("research-plan").querySelector("span").textContent = studyConfig
    ? presets[studyConfig.profile.study][document.documentElement.lang === "en" ? 1 : 0] : "通用";
  $("research-plan").disabled = busy;
  $("report").disabled = busy || !outputSignals();
  $("undo").disabled = busy || !(clean || steps.length || record.drift || record.beforeECG);
  $("audit").disabled = $("assistant").disabled = busy;

  const regProblem = regressionMode==="targeted" && !regConfig.targets.length ? "" : planProblem(regConfig);
  $("eog-mode").hidden = $("eog-guide").hidden = regressionMode !== "eog";
  if (regressionMode === "eog") {
    $("eog-guide").textContent = regProblem || "";
  }
  $("ica-limit").textContent = icaProblem(record);
  for (const el of all(".strength-label,#strength,.range-ends"))
    el.hidden = regressionMode === "eog";
  $("target-error").textContent = targeted ? regProblem : "";
  $("target-error").hidden = !targeted || !regProblem;
  $("strength-value").textContent = regConfig.strength + "%";
  $("strength").style.setProperty("--pct", regConfig.strength + "%");

  renderPlan();
  if (!busy) {
    const matches = !!clean && (!!completedOrder || !custom ||
      JSON.stringify(applied?.sequence)===JSON.stringify(selectedPlan().map(planLabel)));
    const changed = !!clean && !matches;
    $("last-run").hidden = !changed;
    if (changed) {
      $("last-run").textContent = "当前波形仍显示上次处理结果（" + stepName(applied) + "），重新运行后更新。";
    }
    $("viewer").dataset.status = $("record-bar").dataset.status = (clean ? matches : outputSignals()) ? "ready" : "pending";
    const inputStatus = steps.length ? "已载入上步结果" : record.drift ? "基线已校正" : record.beforeECG ? "心电已校正" : "未处理";
    const outputStatus = applied?.mode === "observe" ? "仅审核" : applied?.mode === "filter" ? "已滤波" : metrics?.eogRegression ? (metrics.removed ? "已回归" : "未改动") : !auditLog ? "已完成" : auditLog.changed ? "已清洗" :
      record.drift ? "基线已校正" : "未改动";
    setStatus(!clean ? inputStatus : matches ? outputStatus : "参数已更改");
  }
  renderExportManifest();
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
    reviewingChannel() &&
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
function focusOnEvent(ev, preferredCh = null, zoomEog = true) {
  const en = document.documentElement.lang === "en";
  const entry = (preferredCh != null && ev.entries.find(e => e.ch === preferredCh)) || ev.primary;
  selectedEventId = ev.id;
  selectedEventEntry = entry;
  $("compare-ecg").checked = $("compare-drift").checked = false;
  setComparison();
  if (view !== "wave") document.querySelector('[data-view="wave"]').click();
  const leads = [...ev.channels.slice(0, 6), ...ev.referenceLeads.slice(0, 2)].filter((v, i, a) => a.indexOf(v) === i);
  if (zoomEog && leads.length > 1) {
    focusLeads = leads;
    stacked = true;
    $("focus-text").textContent = en
      ? `Event zoom  ${ev.start.toFixed(2)}–${ev.end.toFixed(2)} s`
      : `选中 ${ev.start.toFixed(2)}–${ev.end.toFixed(2)} s`;
    $("focus-banner").hidden = false;
  } else {
    clearFocus(false);
    stacked = false;
  }
  chooseLead(entry.ch);
  pause();
  const targetSpan = Math.min(duration(), Math.max(2, Math.ceil((ev.end - ev.start + 1.2) * 2) / 2));
  const opts = [...$("window").options].map(o => Number(o.value));
  const bestIdx = opts.findIndex(v => v >= targetSpan);
  if (bestIdx >= 0) {
    $("window").selectedIndex = bestIdx;
    windowSeconds = opts[bestIdx];
  }
  offset = ev.peak - windowSeconds / 2;
  setDisplayMode("both", false);
  timeline();
  renderGroupedEvents();
  if (window.innerWidth < 1024) setDrawer(false);
  else {
    const item = $("grouped-events").querySelector(".selected");
    if (item) $("review-rail").scrollTop += item.getBoundingClientRect().top - $("review-rail").getBoundingClientRect().top - 12;
  }
}

function buildInlineEvidenceHtml(ev, entry, en) {
  const t = (zh, eng) => (en ? eng : zh);
  const { group, row } = entry;
  const leadName = record.names[group.ch];
  const plainSummary = humanRowSummary(row, leadName, en);
  const chips = evidenceChips(row, en);
  const rawDetail = explain(group, row, record);
  const techLines = rawDetail.split(/。/).map(s => s.trim()).filter(Boolean).map(s =>
    en ? localized(s).replace(/、/g, ", ") : s
  );
  const canLab = record.fs >= 100 && duration() >= 8;
  const rowsHtml = ev.entries.length > 1
    ? `<div class="ev-ch-list">${ev.entries.map(item => {
        const r = item.row;
        const active = item.ch === entry.ch;
        const status = r.changed
          ? (en ? `${r.strength ? r.strength + "%" : "Edited"}${r.modification ? " · " + r.modification.rmsUv.toPrecision(2) + " μV" : ""}`
            : `${r.strength ? r.strength + "%" : "已处理"}${r.modification ? " · " + r.modification.rmsUv.toPrecision(2) + " μV" : ""}`)
          : (en ? eventOutcomeText(r, true) : (decisionLabels[r.reason] || "未修改"));
        return `<button type="button" class="ev-ch-row ${active ? "active" : ""}" data-ev-id="${ev.id}" data-ev-ch="${item.ch}">
          <b>${html(item.name)}</b><span>${html(status)}</span>
        </button>`;
      }).join("")}</div>`
    : "";
  return `<div class="ev-inline">
    <p class="ev-plain">${html(plainSummary)}</p>
    ${rowsHtml}
    <div class="ev-detail-actions">
      ${ev.entries.length > 1 || focusLeads ? `<button type="button" class="outline-btn" data-ev-zoom="single">${t("单道细看", "Single channel")}</button>` : ""}
      <button type="button" class="text-btn" data-ev-ai="${ev.id}">${t("问科研助手", "Ask assistant")}</button>
      ${canLab ? `<button type="button" class="text-btn" data-ev-lab="${ev.id}">${t("实验室 ↗", "Lab ↗")}</button>` : ""}
    </div>
    <details class="ev-trials"><summary>${t("技术参数与依据", "Technical details")}</summary>
      ${chips.length ? `<div class="ev-chips">${chips.map(([k, v]) => `<span class="ev-chip"><i>${html(k)}</i><b>${html(v)}</b></span>`).join("")}</div>` : ""}
      <ul>${techLines.map(line => `<li>${html(line)}</li>`).join("")}</ul>
    </details>
  </div>`;
}

function renderGroupedEvents() {
  const en = document.documentElement.lang === "en";
  const t = (zh, eng) => (en ? eng : zh);
  const container = $("grouped-events");
  const tabs = $("event-tabs");
  const card = $("events-card");
  if (!groupedEvents.length) {
    card.hidden = true;
    tabs.hidden = true;
    return;
  }
  card.hidden = false;
  $("event-total").textContent = String(groupedEvents.length);
  tabs.hidden = false;
  const reviewList = groupedEvents.filter(e => e.needsReview);
  const filtered = $("only-review").checked ? reviewList : groupedEvents;
  $("tab-count-all").textContent = String(filtered.length);
  const modifiedList = filtered.filter(e => e.modified);
  const unmodifiedList = filtered.filter(e => !e.modified);
  $("tab-count-review").textContent = String(reviewList.length);
  $("tab-count-modified").textContent = String(modifiedList.length);
  $("tab-count-unmodified").textContent = String(unmodifiedList.length);
  for (const btn of all("[data-event-tab]")) {
    btn.setAttribute("aria-selected", String(btn.dataset.eventTab === activeEventTab));
  }
  const activeList = activeEventTab === "all" ? filtered
    : activeEventTab === "modified" ? modifiedList : unmodifiedList;
  const limit = Math.max(eventLimit, activeList.findIndex(e => e.id === selectedEventId) + 1);
  $("more-events").hidden = activeList.length <= limit;
  if (!activeList.length) {
    container.innerHTML = `<p class="ev-empty">${t("没有符合条件的事件。","No matching events.")}</p>`;
    return;
  }
  container.innerHTML = activeList.slice(0, limit).map(ev => {
    const selected = ev.id === selectedEventId;
    const badgeClass = ev.modified ? "mod" : "keep";
    const badgeText = ev.modified ? t("已修改","Edited") : t("未修改","Unchanged");
    const entry = selected ? (selectedEventEntry ?? ev.primary) : null;
    return `<div class="ev-item ${selected ? "selected" : ""}" data-ev-card="${ev.id}">
      <button type="button" class="ev-main" data-ev-pick="${ev.id}">
        <div class="ev-top">
          <span class="ev-time">${ev.start.toFixed(2)}–${ev.end.toFixed(2)} s</span>
          <span class="ev-kind">${html(ev.kindLabel)}</span>
          <span class="ev-badge ${badgeClass}">${badgeText}</span>
        </div>

        <div class="ev-tag">${ev.needsReview ? `<strong>${t("待复核","Review")}</strong>` : ""}${html(ev.tag)}</div>
      </button>
      ${selected && entry ? buildInlineEvidenceHtml(ev, entry, en) : ""}
    </div>`;
  }).join("");

  for (const btn of all("[data-ev-pick]", container)) {
    btn.onclick = () => {
      const id = Number(btn.dataset.evPick);
      if (id === selectedEventId) {
        selectedEventId = null;
        selectedEventEntry = null;
        clearFocus(true);
        renderGroupedEvents();
        return;
      }
      const ev = groupedEvents.find(e => e.id === id);
      if (ev) focusOnEvent(ev, null, true);
    };
  }
  for (const btn of all("[data-ev-ch]", container)) {
    btn.onclick = () => {
      const ev = groupedEvents.find(e => e.id === Number(btn.dataset.evId));
      if (ev) focusOnEvent(ev, Number(btn.dataset.evCh), false);
    };
  }
  const activeEv = groupedEvents.find(e => e.id === selectedEventId);
  if (activeEv) {
    const entry = selectedEventEntry ?? activeEv.primary;
    const zLinked = container.querySelector('[data-ev-zoom="linked"]');
    const zSingle = container.querySelector('[data-ev-zoom="single"]');
    const askAi = container.querySelector("[data-ev-ai]");
    const openLabBtn = container.querySelector("[data-ev-lab]");
    if (zLinked) zLinked.onclick = () => focusOnEvent(activeEv, entry.ch, true);
    if (zSingle) zSingle.onclick = () => focusOnEvent(activeEv, entry.ch, false);
    if (askAi) askAi.onclick = () => openAssistantModal(entry);
    if (openLabBtn) {
      openLabBtn.onclick = () => {
        if ($("viewer").classList.contains("expanded")) expand(false);
        chooseLead(entry.ch);
        centerOnEvent({ peak: (entry.row.start + entry.row.end) / 2, type: entry.row.type });
        navigate("lab", { peak: (entry.row.start + entry.row.end) / 2, start: entry.row.start, end: entry.row.end, type: entry.row.type });
      };
    }
  }
}

function renderExportManifest() {
  const en = document.documentElement.lang === "en";
  const t = (zh, eng) => (en ? eng : zh);
  const manifest = buildExportManifest({
    record,
    steps,
    applied,
    clean,
    grouped: groupedEvents,
    stepNameFn: c => en ? localized(stepName(c)) : stepName(c),
    en,
  });
  $("export-manifest").innerHTML = `
    <div><dt>${t("文件", "File")}</dt><dd>${html(manifest.source)}</dd></div>
    <div><dt>${t("范围", "Scope")}</dt><dd>${html(manifest.scope)}</dd></div>
    <div><dt>${t("基线", "Baseline")}</dt><dd>${html(manifest.baseline)}</dd></div>
    <div><dt>${t("已运行", "Applied")}</dt><dd>${html(manifest.methods)}</dd></div>
    <div class="${manifest.hasReview ? "manifest-warn" : ""}"><dt>${t("复核", "Review")}</dt><dd>${html(manifest.review)}</dd></div>`;
  const disabled = busy || !manifest.ready;
  $("save-toggle").disabled = disabled;
  $("save-toggle").classList.toggle("primary-btn", !disabled);
  $("save-toggle").classList.toggle("outline-btn", disabled);
  if (disabled) $("save-panel").hidePopover();
  $("export-bundle").disabled = disabled;
  $("export").disabled = disabled;
  $("report").disabled = disabled;
}

function showSummary() {
  const en = document.documentElement.lang === "en";
  $("audit").hidden = !auditLog;
  if (lastSummaryLog !== auditLog) {
    lastSummaryLog = auditLog;
    eventLimit = 30;
    $("events-card").open = false;
  }
  groupedEvents = groupDecisionEvents(auditLog, record, en);
  if (groupedEvents.length) {

    if (!groupedEvents.some(e => e.id === selectedEventId)) {
      selectedEventId = null;
      selectedEventEntry = null;
      activeEventTab = "all";
      $("only-review").checked = false;
    } else if (selectedEventEntry) {
      const ev = groupedEvents.find(e => e.id === selectedEventId);
      selectedEventEntry = ev?.entries.find(e => e.ch === selectedEventEntry.ch) ?? ev?.primary ?? null;
    }
  } else {
    selectedEventId = null;
    selectedEventEntry = null;
  }
  const summaryData = summarizeCleaning({
    record,
    clean,
    metrics,
    applied,
    auditLog,
    grouped: groupedEvents,
    syncReview,
    en,
  });
  const lastStep = clean && (steps.length || record.drift || record.beforeECG);
  $("summary-headline").textContent = (lastStep ? (en ? "Last step · " : "最后一步 · ") : "") + summaryData.headline;
  if (!clean && syncReview?.index >= 0 && !en) {
    const blinks = syncReview.events.filter(e => laneOf(e) === "blink").length;
    $("summary-headline").textContent = blinks ? "多通道同步检测到 " + blinks + " 处疑似眨眼" : "未检出多通道同步眨眼";
  }
  const results = $("scan-results");
  results.replaceChildren();
  results.hidden = true;
  if (!clean && syncReview?.index >= 0) {
    for (const [lane,label,color] of [["blink",en?"Possible blinks":"疑似眼电","#d76226"],["muscle",en?"Possible EMG":"疑似肌电","#8250c9"]]) {
      const hits = syncReview.waveMarks.flatMap((list,i) => list.filter(e => laneOf(e) === lane).map(e => ({e,i}))).sort((a,b) => a.e.start-b.e.start);
      if (!hits.length) continue;
      const button = document.createElement("button");
      button.className = "scan-link";
      button.style.setProperty("--marker", color);
      button.textContent = label;
      const count = document.createElement("span");
      count.textContent = new Set(hits.map(h=>h.i)).size + (en ? " channels" : " 个通道");
      button.append(count);
      button.onclick = () => {
        const {e,i} = hits.find(h => h.e.start >= offset + windowSeconds) ?? hits[0];
        if (innerWidth < 1024) setDrawer(false);
        $("show-artifacts").checked = true;
        document.querySelector('[data-view="wave"]').click();
        chooseLead(i);
        centerOnEvent(e);
      };
      results.append(button);
    }
    const frequencies = [...new Set(record.qc.flatMap(q=>q.lines))];
    if (frequencies.length) {
      const info = document.createElement("div");
      info.className = "scan-link";
      info.textContent = (en ? "Mains " : "工频干扰　") + frequencies.join(" / ") + " Hz";
      results.append(info);
    }
    results.hidden = !results.childElementCount;
  }
  document.querySelector(".summary-card h3").textContent = en ? (clean ? "Results" : "Initial scan") : (clean ? "处理结果" : "检测结果");
  const reviewCount = groupedEvents.filter(e => e.needsReview).length;
  const edited = summaryData.metrics?.[0];
  const detail = [];
  if (edited && edited.value !== "0 s") {
    const scope = auditLog ? edited.sub : summaryData.metrics[1]?.value;
    detail.push(en ? [scope, edited.value + " edited"].filter(Boolean).join(", ")
      : [scope, "共修改 " + edited.value.replace(" s", " 秒")].filter(Boolean).join("，"));
  }
  if (reviewCount) detail.push(en ? reviewCount + " to review" : reviewCount + " 处待复核");
  $("metrics-grid").hidden = !detail.length;
  $("metrics-grid").textContent = detail.join(en ? ". " : "。");
  $("drawer-badge").hidden = !reviewCount;
  $("drawer-badge").textContent = String(reviewCount);
  renderGroupedEvents();
  if (selectedEventId != null && focusLeads && !$("focus-banner").hidden) {
    const ev = groupedEvents.find(e => e.id === selectedEventId);
    if (ev) {
      $("focus-text").textContent = en
        ? `Event zoom  ${ev.start.toFixed(2)}–${ev.end.toFixed(2)} s`
        : `选中 ${ev.start.toFixed(2)}–${ev.end.toFixed(2)} s`;
    }
  }
  renderExportManifest();
}
function locateDecision(i,e) {
  clearFocus(false);
  stacked = false;
  $("compare-ecg").checked = $("compare-drift").checked = false;
  setComparison();
  document.querySelector('[data-view="wave"]').click();
  chooseLead(i);
  centerOnEvent({peak:(e.start+e.end)/2,type:e.type});
}
const showEvidenceLog = (log,source,ch,time) => inspectAudit(log,source,ch,time,dialog,locateDecision);
$("audit").onclick = () => showEvidenceLog(auditLog,record,channel,offset);
function openAssistantModal(focusEntry = null) {
  openCopilot({
    record, channel, time:offset+windowSeconds/2, offset, windowSeconds, dialog, download,
    pipeline: applied ? [...steps,{record,config:applied,metrics,log:auditLog}] : steps,
    output: clean ?? record.channels, locate:locateDecision, evidence:showEvidenceLog,
    openSettings: () => apiSettings(dialog),
    propose: draft => editPlan(draft),
    focusEntry,
  });
}
$("assistant").onclick = () => openAssistantModal(selectedEventEntry);
function showWorkflow() {
  const path = [];
  if (record.beforeECG) path.push("导入心电校正");
  if (record.drift) path.push(record.drift.label);
  for (const step of steps) path.push(stepName(step.config));
  if (applied) path.push(stepName(applied));
  $("workflow").hidden = !path.length && !auditLog;
  $("step-list").textContent = path.join(" → ");
  $("continue-step").hidden = !clean;
  $("continue-step").disabled = busy || $("drift-select").value !== (record.drift?.mode ?? "off");

}
$("continue-step").onclick = () => {
  if (busy || !clean) return;
  const next = nextInput(record, clean);
  steps = [...steps, { record, config:applied, metrics, log:auditLog }];
  if (applied.mode === "filter") {
    $("mains-hz").value = $("filter-high").value = $("filter-low").value = "";
    $("frequency-tools").open = false;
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
function exportReport() {
  if (!outputSignals() || busy) return;
  const pipeline = steps.map(({config,metrics,log}) => ({config,metrics,decisions:log}));
  if (applied) pipeline.push({config:applied,metrics,decisions:auditLog});
  const report = {
    schema:"NeuroClean-QC-1", exportedAt:new Date().toISOString(),
    input:reportData(record), manual, processing:applied, metrics, decisions:auditLog,
    pipeline, initialQC:steps[0]?.record.qc,
    analysisInput: steps.length ? "previousOutput" : record.drift ? "afterDrift" : record.beforeECG ? "afterECG" : "imported",
    notes:"本地研究报告，含原文件名和事件标签，请在共享前脱敏。通道索引从 0 开始，时间为本段秒数，加 origin 得原始时间。NSR 为 dB 估计，非概率。attempts 为分档试算，guard 记录已接受修改的上下文检查，rollback 未写入。局部指标含脑活动，1% 降幅等阈值仅供探索。参考指标改善不能证明污染已清除或脑信号完整保留。无真值时不能推断神经活动保留率。"
  };
  download(new Blob([JSON.stringify(report,null,2)],{type:"application/json"}),"NeuroClean-QC.json");
}
$("report").onclick = exportReport;
$("export-bundle").onclick = async () => {
  if (!outputSignals() || busy) return;
  await exportSignals();
  exportReport();
};
function metricText(x) {
  return x!==0 && Math.abs(x)<.1 ? x.toPrecision(2) : x.toFixed(1);
}
function showResearchAudit() {
  const box=$("research-audit");
  const step=applied ? {config:applied,metrics} : steps.at(-1) ?? record.drift?.review;
  const sync=step?.config.profile?.eyeSync ?? step?.config.studyConfig?.profile?.eyeSync;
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
  $("processing-history").open = false;
  drawOverview($("event-strip"), []);
  $("sync-map").replaceChildren();
  if (!sameSegment) steps = result?.steps ?? [];
  record = prepareRecord(next);
  clearDraft();
  $("emg-leads").textContent = record.names.filter((_, i) => record.types[i] === "EMG").join(" · ");

  $("tcn-result").hidden = true;
  if (!sameSegment) {
    $("channel-review").open = false;
    manual = result?.manual ?? [];
    $("mark-lead").replaceChildren(...record.names.flatMap((name,i) =>
      record.types[i] === "EEG" ? [new Option(name, String(i))] : []));
    const scope = result?.config?.scope;
    showMarks(scope && manual.find(m => m.start === scope.start && m.end === scope.end && m.channel === scope.channel));
  }
  $("lead-all").textContent = "全部 " + record.names.length + " 路";
  $("lead-scroll").scrollTop = 0;
  delete $("lead-plot").dataset.selected;
  if (!sameSegment) { stacked = true; $("display-mean").checked = false; clearFocus(false); }
  $("compare-ecg").checked = false;
  $("compare-drift").checked = !steps.length && !!record.drift && !result;
  driftOptions($("drift-select"), duration(), record.drift?.mode);
  $("drift-select").value = record.drift?.mode ?? "off";
  if (!sameSegment) {
    studyConfig = result?.config?.profile ? result.config : result?.config?.studyConfig ?? null;
    if (studyConfig) {
      const profile={...studyConfig.profile,recommended:true};
      studyConfig={...studyConfig,profile,mode:plan(record,profile).mode};
    }
    $("show-artifacts").checked = true;
  }
  setComparison();

  const count = countFlags(record);
  $("qc-summary").textContent = count ? count + " 路待核对" : "";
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
  regressionMode = applied?.mode === "targeted" && applied.targets.includes("ecg") ? "ecg"
    : ["targeted", "eog"].includes(applied?.mode) ? applied.mode
    : record.types.includes("EOG") ? "eog" : record.types.includes("ECG") ? "ecg" : "eog";
  resetTools();
  $("strength").value = applied && applied.mode !== "auto" ? applied.strength : 85;
  $("channel").innerHTML = record.names
    .map((n, i) => `<option value="${i}">${html(n)}</option>`)
    .join("");
  $("channel").value = String(channel);
  if (!sameSegment || view === "spectrum") document.querySelector('[data-view="wave"]').click();
  $("file-name").textContent = record.name;
  $("file-name").title = record.name;
  const seg = record.segment;
  $("switch-segment").hidden = true;
  $("switch-segment").onclick = null;
  $("file-state").textContent = seg
    ? `第 ${seg.number}/${seg.count} 段，起点 ${nice(record.origin)} s`
    : record.physionet ? "PhysioNet 实录"
    : record.sample
      ? "合成示例"
      : "本地文件";
  $("sample-rate").innerHTML = nice(record.fs) + " <small>Hz</small>";
  $("channel-count").innerHTML = record.names.length + " <small>路</small>";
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
    $("viewer").dataset.status = $("record-bar").dataset.status = "working";
    $("last-run").hidden = true;
    $("progress-line").firstElementChild.style.width = "0%";
  }
  $("reset").disabled = $("strength").disabled = value;
  $("export").disabled = $("export-bundle").disabled = value || !outputSignals();
  redrawConfig();
}
function createWorker() {
  return new Worker(new URL("./worker.js?v=9", import.meta.url), {
    type: "module",
    credentials: "same-origin",
  });
}

async function computeStep(source,config,scan,signal,progress) {
  if (config.mode==="ica") {
    setStatus("正在分离 ICA 成分…");
    return reviewICA(source,config,channel,offset,signal,dialog,ica=>
      tryWorker(createWorker,{ica},signal,progress));
  }
  let result;
  const payload = {
    record: { ...source, events: config.profile ? source.events.map(({onset,label,source})=>({onset,label,source})) : undefined, beforeECG: undefined, beforeDrift: undefined },
    config,
  };
  if (config.profile?.eyeSync?.ok) {
    const initial=steps[0]?.record ?? source;
    const raw=initial.beforeECG ?? initial.beforeDrift?.channels ?? initial.channels;
    payload.eyeInput={byLead:syncReview.byLead,original:raw===source.channels?null:raw};
  }
  if (config.mode==="auto") payload.scan=scan;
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
  return result;
}

// Stage the entire draft locally. Cancellation, a failed check or an abandoned
// ICA review must not publish earlier steps or create a partial history entry.
async function run(list) {
  if (busy || completedOrder || !list.length || list.some(planProblem)) return;
  const job = activeJob = new AbortController();
  const {signal} = job;
  pause();
  setProcessing(true);
  const history = [...steps];
  const labels = list.map(planLabel);
  const checks = [];
  let source = record, result, config, scan, scanInput, tcn;
  const advance = () => {
    if (!result) return;
    history.push({record:source,config,metrics:result.metrics,log:result.log});
    source = nextInput(source,result.clean);
    result = null;
  };
  const rescan = async () => {
    if (scanInput === source) return;
    scanInput = source;
    if (source === record) {
      await syncReview.ready;
      signal.throwIfAborted();
      const {byLead,events,warnings} = syncReview;
      scan = {byLead,events,warnings};
    } else {
      const byLead = source.channels.map(()=>[]), warnings=[];
      for (const [i,raw] of source.channels.entries()) {
        if (source.types[i]!=="EEG") continue;
        await new Promise(resolve=>setTimeout(resolve,0));
        signal.throwIfAborted();
        const hit = scanChannel(raw,source.fs);
        byLead[i] = hit.events;
        if (hit.muscleWarning!=null) warnings.push({channel:i,muscleCoverage:hit.muscleWarning});
      }
      scan = {byLead,warnings,events:reviewSpatial(source,byLead,sharedEvents(byLead,source))};
    }
  };
  try {
    for (const [i,item] of list.entries()) {
      signal.throwIfAborted();
      const progress = fraction => {
        if (signal.aborted) return;
        $("progress-line").firstElementChild.style.width = Math.round(100*(i+fraction)/list.length)+"%";
        setStatus((i+1)+"/"+list.length+" "+labels[i]);
      };
      progress(0);
      advance();
      if (item.mode==="baseline") {
        source = await correctDrift(source,item.drift,async (j,n)=>{
          progress(j/n);
          await new Promise(resolve=>setTimeout(resolve,0));
          signal.throwIfAborted();
        });
        continue;
      }
      if (item.mode==="nc" || item.mode==="auto") await rescan();
      if (readOnly(item)) {
        if (item.mode==="tcn") tcn=tcnResult(source);
        checks.push({mode:item.mode, count:item.mode==="manual"?manual.length:scan?.events.length, tcn:item.mode==="tcn"?tcn:undefined});
        continue;
      }
      config={...item};
      if (custom) config.sequence=labels;
      if (config.mode==="ica") config.strength=100;
      result=await computeStep(source,config,scan,signal,progress);
      signal.throwIfAborted();
      if (!result) return;
    }
    signal.throwIfAborted();
    if (custom && studyConfig?.profile && (source!==record || result)) {
      const p=studyConfig.profile;
      const review=profileAudit(record,result?.clean ?? source.channels,p,plan(record,p).events,
        {byLead:syncReview.byLead},true);
      const final=result ? {config,metrics:result.metrics} : history.at(-1);
      if (final) {
        final.config.studyConfig=studyConfig;
        final.metrics.profileAudit=review;
      } else if (source.drift) source.drift.review={config:{studyConfig},metrics:{profileAudit:review}};
    }
    if (custom && config) config.recognition=checks;
    if (source!==record) {
      steps=history;
      loadRecord(source,result ? {...result,config} : null,true);
      custom=true;
      completedOrder=labels;
      redrawConfig();
    } else if (result) {
      changeIndex=0;
      clean=result.clean;
      auditLog=result.log ?? null;
      metrics=result.metrics;
      applied=config;
      $("compare-ecg").checked=$("compare-drift").checked=false;
      setComparison();
      updateMetrics();
      draw();
    }
    if (checks.some(c=>c.mode==="nc")) showDetection();
    if (checks.some(c=>c.mode==="manual") && manual.length) locateMark(manual[$("mark-scope").value] ?? manual.at(-1));
    if (tcn) showTCN(tcn);
    if (result) {
      $("review-rail").scrollTop=0;
      if (innerWidth < 1024) setTools(false);
      await storeResult(source,result,config);
    } else notify(checks.length ? "已完成识别。" : "已更新基线。");
  } catch (error) {
    if (!signal.aborted) notify(error.message || "处理失败，请重试。");
  } finally {
    if (activeJob===job) {
      activeJob=null;
      setProcessing(false);
    }
  }
}

async function storeResult(source, result, config) {
  const message = result.metrics.eogRegression
    ? (result.metrics.removed ? "EOG 回归已修改波形，需复核" : "未修改输入")
    : !result.log ? "处理完成" : result.log.changed ? "波形已更新" :
    (source.drift ? "基线已校正，AI 未再修改  " : "未修改输入  ") +
    explainUnchanged(result.log, source.types.filter(t => t === "EEG").length).title;
  try {
    await saveEntry({ id: crypto.randomUUID(), time: Date.now(), record: source, steps, manual, ...result, config });
    notify(message + "，已保存。");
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
    affected: entry.log?.affected,
    changed: entry.log?.changed,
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
              `<div class="history-row"><i>${icon("file-wave")}</i><div class="history-copy"><b translate="no">${html(e.name)}</b><small>${e.drift ? html(e.drift)+" → " : ""}${e.previous ? html(e.previous)+" → " : ""}${html(stepName(e.config))}</small></div><div class="history-meta"><span>${e.channelCount} 路</span><small>${Number.isFinite(e.changed) ? (e.changed ? `修改了 ${e.affected} 路，共 ${e.changed} 个采样点` : "未修改") : ""}</small></div><time>${html(new Date(e.time).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }))}</time><button class="outline-btn" data-restore="${i}">查看结果</button></div>`,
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
            enterWorkbench(true);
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
function navigate(route, focus = null) {
  const example = route === "demo" || route === "conflict";
  let page = example ? "lab" : route === "research" ? "guide" : route;
  if (!["workspace", "python", "lab", "history", "guide"].includes(page))
    page = "workspace";
  pause();
  if (page === "python") {
    pythonPanel ??= setupPython(() => record, download,
      () => new Worker(new URL("./python-worker.js", import.meta.url)),
      String(new URL("./mne-engine.py", import.meta.url)),
      (files, accept) => showInspector({files, python:true, html, icon, dialog, download, read:readFiles,
        load: (d, checkedFiles) => accept(d.channelProfile, checkedFiles, d.pairingConfirmed)}));
    pythonPanel.refresh();
  }
  setDrawer(false);
  const titles = {
    python: ["<span>Python</span> / MNE", "生成本机 MNE 脚本，或在浏览器直接试用预处理、ICA 与分段时频分析。"],
    workspace: [
      "<span>EEG</span> 脑电工作台",
      "打开脑电记录，检查通道、开始清洗，核对波形后导出信号与报告。数据仅在本地处理。",
    ],
    lab: ["实验室", ""],
    history: ["处理记录", "本机自动保存最近 8 次处理结果，可随时重新打开。"],
    guide: ["使用指南", "3 分钟上手脑电清洗、复核与导出流程。"],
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
    const active = el.dataset.page === page;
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
    !["导入脑电文件", "通道质检", "ICA 成分复核", "决策日志", "科研助手", "研究场景保护", "API 设置", "API settings"].includes(title),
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
      <i class="sample-icon"></i><div><b>实录  闭眼静息</b><small>S001R02  64 路  160 Hz  无干净参考</small></div><span>61 s</span>${icon("arrow-right")}</button>
    <p class="dialog-text">Schalk (2009)  <a href="https://doi.org/10.13026/C28G6P" target="_blank" rel="noopener">PhysioNet EEGMMIDB 1.0.0</a>  <a href="https://opendatacommons.org/licenses/by/1-0/" target="_blank" rel="noopener">ODC-By 1.0</a></p>
    <p class="dialog-text">以下为含已知干净参考信号的合成 EEG，可用于比较降噪效果。</p>${samples.map((s) => `<button class="sample-choice ${record.sample === s.id ? "current" : ""}" data-sample="${s.id}"><i class="sample-icon"></i><div><b>${s.name}</b><small>${s.description}</small></div><span>${s.seconds} s</span>${icon("arrow-right")}</button>`).join("")}`,
  );
  all("[data-sample]").forEach(
    (b) =>
      (b.onclick = () => {
        $("modal").close();
        enterWorkbench(true);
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
  const suffix = steps.length ? "_pipeline" : applied?.mode === "filter" ? "_filtered" : applied?.emgOnly ? "_EMG-HP25-1" : applied?.branch === "NC-auto-Mix" ? "_NC-auto-Mix" : clean ? "_clean" : record.drift ? "_baseline" : "_ecg";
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
      enterWorkbench(true);
      loadRecord(d);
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
$("drawer-toggle").onclick = () => setDrawer(!document.body.classList.contains("drawer-open"));
$("drawer-close").onclick = $("drawer-backdrop").onclick = () => setDrawer(false);
$("exit-focus").onclick = () => clearFocus(true);
$("display-settings-btn").onclick = () => {
  const bar = $("display-settings-bar");
  bar.hidden = !bar.hidden;
  $("display-settings-btn").setAttribute("aria-expanded", String(!bar.hidden));
};
for (const btn of all("[data-display]")) {
  btn.onclick = () => {
    if (!btn.disabled) setDisplayMode(btn.dataset.display, true);
  };
}
for (const btn of all("[data-event-tab]")) {
  btn.onclick = () => {
    activeEventTab = btn.dataset.eventTab;
    renderGroupedEvents();
  };
}
function resetTools() {
  $("advanced-tools").open=false;
  for (const panel of all('#advanced-tools details[name]')) panel.open=false;
}
for (const panel of all('details[name="processing"]')) {
  panel.addEventListener("toggle", () => {
    if (panel.open) requestAnimationFrame(() => {
      if (panel.open) panel.scrollIntoView({block:"nearest"});
    });
  });
}
for (const id of ["regression-tools","target-tools"]) {
  $(id).ontoggle = () => {
    if (!$(id).open) return;
    const targeted = id === "target-tools";
    if (targeted) regressionMode = "targeted";
    else if (regressionMode === "targeted") regressionMode = record.types.includes("EOG") ? "eog" : "ecg";
    const pane = $("tool-regression");
    pane.querySelector(".mode-families").hidden = targeted;
    $(id).append(pane);
    redrawConfig();
  };
}
$("show-artifacts").onchange = draw;
function expand(on) {
  $("viewer").classList.toggle("expanded", on);
  $("expand").setAttribute("aria-expanded", String(on));
  $("expand").innerHTML = icon(on ? "minimize" : "expand");
  $("expand").setAttribute("aria-label", on ? "退出全屏波形" : "放大波形区");
  $("expand").title = on ? "退出全屏波形" : "放大波形区";
  $("viewer").scrollIntoView({ block: "start" });
  draw();
}
$("guides").innerHTML = [
  ["打开并核对通道", "把脑电文件拖到入口页（BrainVision 需一起选中 .vhdr、.vmrk 和 .eeg）。在顶栏点「通道质检」确认采样率、EOG 通道和坏道。"],
  ["开始清洗", "预览推荐清洗方案，点击「智能清洗」。修改进阶处理选项后，请核对顺序再执行。只选识别时不会清洗。"],
  ["对照波形与复核", "点右侧「检出片段」里的任意一条，波形会自动跳到对应时间并放大。切到「差值」可以直接检查删掉的是不是眼电。"],
  ["导出信号与报告", "核对完成后点右上角「导出」，确认已执行的步骤和待复核数量，一键保存清洗后的信号和 JSON 报告。"],
]
  .map(
    ([title, body]) =>
      `<article class="card guide-card"><h3>${title}</h3><p>${body}</p></article>`,
  )
  .join("");
setupResearch(download);
$("all-models").onclick = () => {
  navigate("research");
  $("model-table").scrollIntoView();
};
$("downstream").onclick = () => {
  navigate("research");
  $("study-findings").scrollIntoView();
};
icons();
all("[data-page]").forEach(b => {
  b.onclick = () => navigate(b.dataset.page);
});
document.querySelector(".brand").onclick = (e) => {
  e.preventDefault();
  navigate("workspace");
};
window.addEventListener("hashchange", () => navigate(location.hash.slice(1)));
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
  $("lab-samples").hidePopover();
  selectLabTab(route === "conflict" ? "guard-panel" : "review-section");
  $("lab-conflict").hidden = route === "conflict";

  if (route === "conflict") conflictRecord ??= prepareRecord(conflictDemo());
  $("lab-demo").textContent = example ? "返回当前记录" : "眨眼示例";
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
let activeExperiment = "rhythms";
$("experiment-tab").onclick = () => selectLabTab(activeExperiment);
function selectLabTab(id) {
  const experiment = !!$("experiment-tabs").querySelector(`[data-lab-tab="${id}"]`);
  if (experiment) activeExperiment = id;
  $("experiment-tabs").hidden = !experiment;
  $("experiment-tab").setAttribute("aria-selected", String(experiment));
  for (const btn of all("[data-lab-tab]")) {
    btn.setAttribute("aria-selected", String(btn.dataset.labTab === id));
  }
  for (const pane of all(".lab-tab-pane")) {
    pane.hidden = pane.id !== id;
  }
}
for (const btn of all("[data-lab-tab]")) {
  btn.onclick = () => selectLabTab(btn.dataset.labTab);
}
$("lab-conflict").onclick = () => {
  navigate("conflict");
  selectLabTab("guard-panel");
};
$("try-blink").onclick = () => {
  enterWorkbench(true);
  loadRecord(demo("blink"));
  navigate("workspace");
};
$("start-blink").onclick = () => {
  enterWorkbench(true);
  loadRecord(demo("blink"));
};
$("start-resting").onclick = () => {
  enterWorkbench(true);
  loadRecord(resting);
};
$("welcome-examples").onclick = showSamples;
$("file-menu").onclick = () => $("file-menu").hidePopover();
$("more-events").onclick = () => {
  eventLimit += 30;
  renderGroupedEvents();
};
$("hero-import").onclick = $("import").onclick = $("welcome-import").onclick = () => importFile();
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
for (const zone of [$("import"), $("welcome-import")]) {
  ["dragenter", "dragover"].forEach((n) =>
    zone.addEventListener(n, (e) => {
      e.preventDefault();
      zone.classList.add("drag");
    }),
  );
  zone.ondragleave = () => zone.classList.remove("drag");
  zone.ondrop = (e) => {
    e.preventDefault();
    zone.classList.remove("drag");
    if (e.dataTransfer.files.length) importFile([...e.dataTransfer.files]);
  };
}
$("examples").onclick = showSamples;
$("target-list").innerHTML = artifactTypes.filter(type => !["ecg","mains"].includes(type.id))
  .map(
    (type) =>
      `<label class="target-choice" title="${html(type.hint)}"><input type="checkbox" value="${type.id}" aria-label="${type.label}"><span>${type.label}</span></label>`,
  )
  .join("");
setTargets([]);
all("[data-method]").forEach(button => {
  button.onclick = () => {
    regressionMode = button.dataset.method;
    redrawConfig();
  };
});
$("advanced-tools").addEventListener("input", ({target:el}) => {
  custom=true;
  completedOrder=null;
  if (el.closest("#manual-form")) {
    pick("manual");
    redrawConfig();
    return;
  }
  if (el.dataset.pick) pick(el.dataset.pick,el.checked);
  if (el.id==="ica-size") {
    $("ica-pick").checked=true;
    pick("ica");
  }
  if (el.closest("#tool-regression")) {
    if (el.id==="mark-scope") setTargets([]);
    const include = regressionMode==="targeted" ? !!document.querySelector("#target-list :checked")
      : el.id!=="regression-pick" || el.checked;
    pick(regressionMode,include);
  }
  redrawConfig();
});
function clearDraft() {
  custom=false;
  completedOrder=null;
  picked.clear();
  for (const el of all("#advanced-tools input[type=checkbox]")) el.checked=false;
  $("mains-hz").value = $("filter-high").value = $("filter-low").value = "";
  $("mark-scope").value = "";
  $("drift-select").value = record.drift?.mode ?? "off";
  $("strength").value = 85;
  $("eog-fit").value = "all";
  $("ica-size").value = "quick";
  $("ecg-method").value = "sync";
  $("ecg-channel").value = record.names[record.types.indexOf("ECG")] ?? "";
}
$("restore-plan").onclick = $("reset").onclick = () => {
  clearDraft();
  resetTools();
  redrawConfig();
  notify("已恢复推荐方案。");
};
$("cancel-run").onclick = () => {
  if (!activeJob) return;
  activeJob.abort();
  activeJob = null;
  setProcessing(false);
  notify(clean ? "已取消，保留上次处理结果。" : "已取消，原始信号未改变。");
};
function editPlan(draft) {
  pause();
  const source = record;
  openProfile(record, draft ? null : studyConfig?.profile, dialog, config => {
    if (source !== record || busy) return;
    studyConfig = config;
    clearDraft();
    resetTools();
    redrawConfig();
  }, !!clean, draft);
}
$("research-plan").onclick = () => editPlan();
$("run").onclick = () => run(selectedPlan());
$("export").onclick = exportSignals;
$("lead-toggle").onclick = () => {
  if (focusLeads) clearFocus(false);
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
  if (e.key === "Escape") {
    if (document.body.classList.contains("drawer-open")) setDrawer(false);
    else if (!$("electrodes").open && $("viewer").classList.contains("expanded")) expand(false);
  }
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
new ResizeObserver(draw).observe($("lead-scroll"));
new ResizeObserver(draw).observe($("raw-plot"));
new ResizeObserver(draw).observe($("clean-plot"));
// Stay on the calm start screen until the user drops a file or chooses an example.
prepareRecord(resting);
navigate(location.hash.slice(1));

setupLanguage(()=>{draw();showResearchAudit();if(workbenchActive) showSummary();});
