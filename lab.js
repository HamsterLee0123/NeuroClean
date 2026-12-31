import { runBlinkStudy } from "./blink-study.js";
import { tryWorker } from "./engine.js";
import { labels } from "./audit.js";
import { fitEOG } from "./eog-regression.js";
import { eye2Preview } from "./eye2-view.js";
import { eyePreview } from "./eye-view.js";
import { mix } from "./model/mix.js";
import { curves } from "./model/mix-curves.js";
import { reviewSpatial, showEvidence, ocularText, muscleText } from "./spatial.js";
import { jointEvidence, correlation, trace } from "./joint.js";
import { setupSelective } from "./selective-view.js";
import { references, referenceList } from "./references.js";
import { showMontage } from "./montage.js";
import { sharedEvents, scanChannel } from "./detector.js";
import { waveScale, changes, sharedScale } from "./scale.js";
import { explainSummary } from "./research-assistant.js";
import {
  version,
  spectralWeight,
  bands,
  methods,
  resample,
  experiment,
  markers,
  review,
  cnn,
  powers,
} from "./preservation.js";

const el = (id) => document.getElementById("lab-" + id);
const fmt = (x, n = 2) => (Number.isFinite(x) ? x.toFixed(n) : "—");
const colors = ["#444362", "#3476b7", "#b46231", "#7152cb", "#008577"];
const reviews = new WeakMap();
const localServer =
  ["localhost", "127.0.0.1"].includes(location.hostname) &&
  location.protocol === "http:";
let session, studyController;
async function localPreprocess(body) {
  const r = await fetch("/api/preprocess", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(35000),
  });
  if (!r.ok) throw Error("本机服务不可用，请检查服务配置。");
  return r.json();
}
for (const [name, [low, high]] of Object.entries(bands))
  el("band").add(new Option(`${name} · ${low}–${high} Hz`, name));

const rms = (x,y) => Math.sqrt(x.reduce((s,v,i)=>s+(v-(y ? y[i] : 0))**2,0)/x.length);
const benchNames = ["带通", "Real-T", "Real-F", "Mix-T", "Mix-F"];

function drawBenchmark() {
  const kind = el("noise").value;
  const data = curves[kind];
  const dose = el("dose").selectedIndex;
  const palette = ["#3476b7","#90633b","#624899","#118072","#c23864"];
  const axis = [0, 1, 2, 3, 4];
  let svg = '<svg viewBox="0 0 420 238" role="img" aria-label="横轴为残留投影百分比，纵轴为五带平均绝对功率误差，单位分贝">';
  const top = Math.ceil(Math.max(...Object.values(data).flatMap(d => d.sweep.map(p => p[2]))));
  const X = r => 44 + r * 350, Y = e => 198 - 170*e/top;
  svg += '<text x="10" y="14">功率误差 (dB)</text><text x="180" y="234">残留投影 (%)</text>';
  for(const i of axis) {
    const x = X(i/4), y = Y(top*i/4);
    svg += `<path d="M44 ${y}H394 M${x} 28V198" stroke="#e3e1f0"/>
      <text x="${x}" y="215" text-anchor="middle">${25*i}</text>
      <text x="36" y="${y+4}" text-anchor="end">${top*i/4}</text>`;
  }
  const rows = ["BP","T","F","Mix-T","Mix-F"].map((key,i) => {
    const points = data[key].sweep;
    const point = dose < points.length ? points[dose] : data[key].matched[dose-points.length];
    const color = palette[i];
    svg += `<polyline fill="none" stroke="${color}" stroke-width="2" points="${points.map(([,a,b])=>X(a)+","+Y(b)).join(" ")}"/>`;
    const label = `<tr><th style="color:${color}">● ${benchNames[i]}</th>`;
    if (!point) return label + '<td colspan="4">未达到</td></tr>';
    const [strength,r,e,err] = point;
    svg += `<circle cx="${X(r)}" cy="${Y(e)}" r="4" fill="${color}"><title>${benchNames[i]} · ${fmt(100*r,1)}% · ${fmt(e)} dB</title></circle>`;
    return label + `<td>${fmt(strength*100,1)}%</td><td>${fmt(100*r,1)}%</td><td>${fmt(e)} dB</td><td>${fmt(err,3)}</td></tr>`;
  });
  el("curve").innerHTML = svg + "</svg>";
  el("benchmark").innerHTML = "<table><thead><tr><th>方法</th><th>强度</th><th>残留投影</th><th>功率误差</th><th>RRMSE</th></tr></thead><tbody>"+rows.join("")+"</tbody></table>";
  el("mix-note").textContent = kind === "EOG"
    ? "全强度下，混合训练改善了眼电重建。但无添加时 CNN-F 的 RRMSE 从 0.023 升至 0.145，存在误改风险。"
    : "全强度下，带通的肌电重建误差更低。CNN 只在 100 Hz 副本上估计校正量，高频污染可能残留。";
}
el("noise").onchange = el("dose").onchange = drawBenchmark;
drawBenchmark();

function signedValue(value) {
  if (!Number.isFinite(value)) return "—";
  if (Math.abs(value) < 0.005) return "0.00";
  return (value > 0 ? "+" : "") + fmt(value);
}
function bandChart(stats) {
  const band = el("band").value;
  const values = stats.map((s) => s.db[band]);
  const limit = Math.max(1, ...values.filter(Number.isFinite).map(Math.abs));
  el("bars").innerHTML = stats
    .map((s, i) => {
      const db = values[i];
      const width = Number.isFinite(db) ? (50 * Math.abs(db)) / limit : 0;
      return `<div><b>${s.method}</b><span><i class="${db < 0 ? "loss" : "gain"}" style="width:${width}%"></i></span>
      <output>${signedValue(db)}${Number.isFinite(db) ? " dB" : ""}</output></div>`;
    })
    .join("");
}
const peakNote = "括号内为相对当前输入的峰频差。— 表示未检出明显峰。8 秒数据采用 4 秒 Hann 窗，频点间隔 0.25 Hz。取比相距 1–2 Hz 的可用正频率邻带均值高至少 6 dB 的最突出局部峰。不同峰可能交替占优，频差不一定代表同一节律移动。Delta 可提示慢波活动，Alpha 和 Sigma 在 11–13 Hz 重叠，同一峰可能列入两行。确认睡眠纺锤波还要检查时长、波形和导联分布，单个谱峰不能判定睡眠阶段。";

function peakTable(stats) {
  const rows = Object.entries(bands).map(([name, [low, high]]) => {
    const cells = stats.map(({ peaks }) => {
      const peak = peaks[name];
      if (!peak) return "<td>—</td>";
      const shift = peak.shiftHz;
      const change = shift === null ? "" : " (" + signedValue(shift) + ")";
      return "<td>" + fmt(peak.hz) + change + "</td>";
    });
    return `<tr><th scope="row">${name} · ${low}–${high}</th>${cells.join("")}</tr>`;
  });
  return `<table><thead><tr><th>频带 · Hz</th>${stats.map(s => "<th>" + s.method + "</th>").join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
}

function matrix(stats) {
  const columns = [
    "方法",
    "RRMSE",
    "r",
    "ΔSNR",
    ...Object.keys(bands),
    "C",
    "R",
  ];
  return (
    "<table><thead><tr>" +
    columns.map((k) => "<th>" + k + "</th>").join("") +
    "</tr></thead><tbody>" +
    stats
      .map(
        (s, i) =>
          '<tr><th style="color:' +
          colors[i] +
          '">' +
          s.method +
          "</th>" +
          [s.rrmse, s.correlation, s.snrGain, ...Object.values(s.db), s.C, s.R]
            .map((v, j) => {
              const db = j >= 3 && j <= 7;
              return (
                '<td style="' +
                (db && Number.isFinite(v)
                  ? "background:rgba(" +
                    (v < 0 ? "105,80,194" : "228,135,76") +
                    "," +
                    Math.min(0.24, 0.02 + Math.abs(v) * 0.034) +
                    ")"
                  : "") +
                '">' +
                (db ? signedValue(v) : fmt(v, 3)) +
                "</td>"
              );
            })
            .join("") +
          "</tr>",
      )
      .join("") +
    "</tbody></table>"
  );
}
function scatter(stats) {
  const mx = Math.max(1, ...stats.map((s) => s.C || 0)),
    my = Math.max(1, ...stats.map((s) => s.R || 0));
  let svg =
    '<svg viewBox="0 0 380 174" role="img" aria-label="各方法原信号改动与眼电响应散点图" font-size="11" fill="#696681">';
  for (let i = 0; i <= 2; i++) {
    const x = 35 + i * 110,
      y = 136 - i * 58;
    svg +=
      '<path stroke="#deddeb" fill="none" d="M35 ' +
      y +
      "H255 M" +
      x +
      ' 20V136"/><text x="28" y="' +
      (y + 4) +
      '" text-anchor="end">' +
      fmt((i * my) / 2, 1) +
      '</text><text x="' +
      x +
      '" y="152" text-anchor="middle">' +
      fmt((i * mx) / 2, 1) +
      "</text>";
  }
  svg += '<text x="10" y="11">R</text><text x="264" y="151">C</text>';
  stats.forEach((s, i) => {
    if (s.C === null || s.R === null) return;
    svg +=
      '<g fill="' +
      colors[i] +
      '"><circle cx="' +
      (35 + (220 * s.C) / mx) +
      '" cy="' +
      (136 - (116 * s.R) / my) +
      '" r="5" stroke="white"><title>' +
      s.method +
      " · C " +
      fmt(s.C, 3) +
      " / R " +
      fmt(s.R, 3) +
      '</title></circle><circle cx="292" cy="' +
      (34 + 27 * i) +
      '" r="4"/><text x="302" y="' +
      (38 + i * 27) +
      '">' +
      s.method +
      "</text></g>";
  });
  return svg + "</svg>";
}

function blinkTable(study, html) {
  const { regression:r, methods, fs, reference, independent, test, funnel } = study;
  const names = {raw:"原始输入",BP:"带通",ICA:"ICA",EOG:"EOG 回归","NC-auto-Mix":"智能 Mix"};
  const keys = Object.keys(bands);
  const rows = Object.entries(methods).map(([name,m]) => {
    const label = "<th>" + (names[name] ?? name) + "</th>";
    if (!m) {
      const why = name === "ICA" ? "未确认 ICA 输出" : name === "EOG" ?
        (r.rank ? "拟合窗内本路 EEG 质检未通过" : "可靠眨眼不足 3 次或无可用参考") : study.skipped.join("、");
      return "<tr>" + label + '<td colspan="9">' + html(why) + "</td></tr>";
    }
    const values = [m.lockedUv,m.absR,m.peakToPeak,...keys.map(k=>m.db?.[k])];
    const ranges = m.ranges.slice(0,8).map(([a,b]) => fmt(a/fs,3)+"–"+fmt(b/fs,3)+" s");
    const coverage = fmt(100*m.coverage,3) + "%";
    const edits = m.changed ? "<details><summary>"+coverage+" · "+m.ranges.length+" 段</summary>" +
      (test.length ? "验证窗改动 "+m.changedEvents+"/"+test.length+"<br>" : "") +
      ranges.join("<br>") + (m.ranges.length > 8 ? "<br>完整范围见 JSON" : "") + "</details>" : "未修改";
    return "<tr>"+label+values.map((v,i)=>"<td>"+fmt(v,i===1?3:2)+"</td>").join("")+"<td>"+edits+"</td></tr>";
  }).join("");
  const reason = Object.entries(funnel.decisions).map(([k,n]) => (labels[k] ?? k)+" "+n).join(" · ");
  const excluded = r.excluded.map(e=>e.name+" "+e.reason).join("、");
  const info = [
    r.rank ? r.references.join("、")+" 拟合 "+r.train.length+" 次" : "未拟合回归",
    "本路验证 "+test.length+" 次",
    reference ? (independent ? "留出参考 " : "同源参考 ")+reference : "无合格评价参考",
    test.length && methods["NC-auto-Mix"] && "智能 Mix 改动 "+methods["NC-auto-Mix"].changedEvents+"/"+test.length+" 个验证窗",
    excluded && "排除 "+excluded,
    r.blocked?.length && "屏蔽 "+r.blocked.length+" 段参考异常",
  ].filter(Boolean).join(" · ");
  return "<p>"+html(info)+"</p>" +
    '<div class="lab-overflow"><table><thead><tr><th>方法</th><th>锁时峰 μV</th><th>EOG |r|</th><th>峰峰 μV</th><th>' +
    keys.join("</th><th>") + "</th><th>整段实际修改</th></tr></thead><tbody>"+rows+"</tbody></table></div>" +
    "<small>锁时峰取验证窗前 200 ms 校正基线后的平均波形在 ±250 ms 内的绝对峰。峰峰值与 5 Hz 低通 |r| 按事件平均，各频带为相对输入的功率变化（dB）。相关下降不能证明去噪有效或神经活动保真。缺失值记作 —。</small>" +
    "<small>范围相对本段起点，JSON 保存全部采样点区间，左闭右开。智能 Mix 全导联统计 · "+html(reason || "无候选事件")+"</small>";
}

export function openLab(
  record,
  channel,
  offset,
  { html, dialog, download, shared, createWorker, icaOutput, focus: initialFocus },
) {
  studyController?.abort();
  let regression;
  const key = (session = {}),
    fs = record.fs,
    n = Math.round(fs * 8);
  const max = (record.channels[0].length - n) / fs;
  const eeg = record.names
    .map((name, i) =>
      record.types[i] === "EEG"
        ? '<option value="' + i + '">' + html(name) + "</option>"
        : "",
    )
    .join("");
  el("name").textContent = record.name;
  document.getElementById("guard-demo").hidden = record.sample !== "conflict";
  const inputLabel = record.drift ? record.drift.label+"后输入" : record.beforeECG ? "心电校正后输入" : "原始输入";
  el("meta").textContent =
    record.format + " · " + fs + " Hz · " + record.names.length + " 路 · " + inputLabel;
  el("channel").innerHTML = eeg;
  el("channel").value =
    record.types[channel] === "EEG" ? channel : record.types.indexOf("EEG");
  el("results").hidden = true;

  el("engine").value = "browser";
  el("mode").value = "native";
  el("repair").value = "3";
  el("send").disabled = true;
  el("run").disabled = false;
  el("status").textContent = "";
  if (!reviews.has(record)) reviews.set(record, new Map());
  const cache = reviews.get(record);
  let runId = 0,
    answerId = 0;
  const pythonEnabled =
    localServer && !!document.querySelector('meta[name="local-mne"]');
  el("engine-wrap").hidden = !pythonEnabled;
  el("send").hidden = !explainSummary;
  if (explainSummary) {
    el("send").parentElement.querySelector("summary").textContent =
      "查看结构化摘要";
    el("api-hint").textContent = "请先确认服务和数据使用范围，再决定是否发送。";
  }
  function setStart(t) {
    el("start").max = el("slider").max = Math.max(0, max);
    el("start").value = el("slider").value = Math.min(
      Math.max(0, max),
      Math.max(0, t),
    );
  }
  setStart(offset);
  function invalidate() {
    studyController?.abort();
    runId++;
    answerId++;
    el("results").hidden = true;
    el("status").textContent = "参数已更改，点击运行对照。";
    el("run").disabled = false;
  }
  for (const id of ["channel", "filter", "mode", "engine", "start"])
    el(id).oninput = invalidate;
  el("slider").oninput = () => {
    el("start").value = el("slider").value;
    el("status").textContent = "松开滑块，更新同步波形。";
  };
  el("slider").onchange = () => run();
  for (const [name, step] of [
    ["prev", -8],
    ["next", 8],
  ])
    el(name).onclick = () => {
      setStart(Number(el("start").value) + step);
      run();
    };
  el("run").onclick = () => run();
  async function run(focus = null) {
    studyController?.abort();
    const id = ++runId;
    answerId++;
    el("results").hidden = true;
    if (fs < 100 || max < 0) {
      el("status").textContent =
        "实验需要至少 8 秒、采样率 ≥ 100 Hz 的 EEG。回到工作台选择其他记录，原有去噪仍可使用。";
      return;
    }
    if (!el("start").value || !el("start").checkValidity()) {
      el("status").textContent =
        "请选择 0 至 " + fmt(max, 3) + " 秒之间的起点。";
      return;
    }
    el("run").disabled = true;
    el("status").textContent = "正在计算两种极性和原记录的对照结果…";
    const ch = Number(el("channel").value),
      first = Math.round(el("start").value * fs),
      start = first / fs;
    const [lo, hi] = el("filter").value.split(",").map(Number),
      inject = el("mode").value === "pulse",
      engine = el("engine").value;
    const raw = record.channels[ch].slice(first, first + n),
      ref = record.reference?.[ch].slice(first, first + n);
    const title = record.names[ch],
      windowKey = [ch, first, lo, hi, engine, inject].join("/");
    try {
      let x, reference, py;
      if (engine === "python" && pythonEnabled) {
        const data = await localPreprocess({
          fs,
          signal: Array.from(raw),
          reference: ref ? Array.from(ref) : null,
          lo,
          hi,
        });
        x = Float64Array.from(data.x);
        reference = data.reference ? Float64Array.from(data.reference) : null;
        py = data.filtered;
      } else {
        x = resample(raw, fs);
        reference = ref ? resample(ref, fs) : null;
      }
      if (session !== key || id !== runId) return;
      const { waves, stats, truth, refPower } = experiment(
        x,
        reference,
        lo,
        hi,
        inject,
        py,
      );
      if (inject && stats[0].R === null)
        throw Error("中心两秒无有效能量，无法指定注入强度。请更换时间窗。");
      if (shared) await shared.ready;
      if (session !== key || id !== runId) return;
      if (!shared) {
        const warnings = [];
        const byLead = record.channels.map((x, i) => {
          if (record.types[i] !== "EEG") return [];
          const {events,muscleWarning} = scanChannel(x,fs);
          if (muscleWarning != null) warnings.push({channel:i, muscleCoverage:muscleWarning});
          return events;
        });
        shared = { byLead, warnings, events: reviewSpatial(record,byLead,sharedEvents(byLead,record)) };
      }
      const common = shared.events.filter(e => e.end > start && e.start < start + 8);
      const baseEvidence = jointEvidence(record,shared.byLead,ch,start,start+8);
      const evidence = inject ? [] : baseEvidence;
      const selective = setupSelective({raw, flags: shared.byLead[ch], fs, start, evidence, waves, truth, inject,
        base: inject ? "注入前记录" : truth ? "合成干净参考" : inputLabel});
      const inWindow = common.filter(e => e.peak >= start && e.peak < start + 8);
      const events = markers(raw, fs, shared.byLead[ch], start);
      const lanes = [
        ["疑似眼电", "#b55509"], ["疑似肌电", "#7541b8"],
        ["低频待查", "#426792"], ["振幅质控", "#62667a"],
        ["高频待查", "#b58101"], ["节律保护", "#087657"],
      ];
      for (const e of events) {
        e.lane = e.score === null ? 3 : e.ocular ? (e.ocular.supported ? 0 : 2) :
          e.emg?.lane === "protect" ? 5 : e.emg?.lane === "muscle" ? 1 : 4;
        e.label = e.lane === 3 ? (e.type === "异常振幅" ? "高振幅" : "疑似平直") : lanes[e.lane][0];
      }
      const candidateCount = events.filter(e => e.score !== null).length;
      const warning = shared.warnings?.find(w => w.channel === ch);
      const mixed = ["T","F"].map(kind => cnn(waves[0], kind, mix.models));
      const outputs = [...waves.slice(1), ...mixed,
        ...["mlp", "cnn", "unet"].map(k => cnn(waves[0], k))];
      const names = [...benchNames, "MLP", "1D-CNN", "U-Net"];
      const keys = Object.keys(bands);
      let eog, regressed, confirmed;
      if (!inject) {
        regression ??= fitEOG(record);
        const window100 = x => resample(x.subarray(first, first+n),fs);
        const refIndex = regression.primary;
        if (refIndex >= 0) eog = trace(window100(record.channels[refIndex]),100,"blink");
        outputs.unshift(waves[0]);
        names.unshift("输入");
        if (regression.indices.length) {
          regressed = window100(regression.correct(record.channels[ch]));
          outputs.push(regressed);
          names.push("多通道 EOG 回归");
        }
        if (icaOutput) {
          confirmed = window100(icaOutput[ch]);
          outputs.push(confirmed);
          names.push("ICA · 人工确认");
        }
        el("eog-note").textContent = [
          regression.indices.length ? "回归使用全段同步参考 " + regression.indices.map(i=>record.names[i]).join("、") + "。" : "没有可用的同步 EOG，未做回归。",
          eog ? "低频相关取 " + record.names[refIndex] + " 与本窗 EEG 的 5 Hz 低通波形。拟合参考相关下降不能证明神经保真。" : "",
          icaOutput ? "ICA 使用工作台已确认的结果。" : "在工作台确认 ICA 成分并移除后，可在此对照。",
        ].join("");
      } else el("eog-note").textContent = "注入只改变当前 EEG，未同步修改参考，跳过回归与 ICA 比较。";
      el("comparison").innerHTML = "<table><thead><tr><th>方法</th><th>差值 RMS (µV)</th><th>RRMSE</th>" +
        (eog ? "<th>EOG |r|</th>" : "") + "<th>" + keys.join("</th><th>") + "</th></tr></thead><tbody>" + outputs.map((y, i) => {
          const power = powers(y);
          const err = truth && rms(truth) > 1e-9 ? rms(y,truth)/rms(truth) : null;
          const r = eog && correlation(trace(y,100,"blink"),eog,0,y.length);
          const eogCell = eog ? "<td>" + fmt(r == null ? null : Math.abs(r),3) + "</td>" : "";
          return `<tr><th>${names[i]}</th><td>${fmt(rms(y,waves[0]),3)}</td><td>${fmt(err,3)}</td>` + eogCell + keys.map(k => {
            const base = stats[0].power[k];
            return "<td>" + (base > 1e-12 && power[k] > 1e-12 ? fmt(10*Math.log10(power[k]/base)) : "—") + "</td>";
          }).join("") + "</tr>";
        }).join("") + "</tbody></table>";
      let study;
      el("blink-study").hidden = inject;
      el("blink-results").replaceChildren();
      el("blink-status").textContent = "";
      el("blink-run").disabled = false;
      el("blink-run").onclick = async () => {
        studyController = new AbortController();
        const { signal } = studyController;
        const stale = () => signal.aborted || session !== key || runId !== id;
        const status = el("blink-status");
        el("blink-run").disabled = true;
        const progress = p => {
          if (!stale()) status.textContent = p < 1 ? "智能 Mix · "+Math.round(100*p)+"%" : "正在计算留出指标…";
        };
        progress(0);
        try {
          const { byLead, events, warnings } = shared;
          const input = { record:{...record,beforeECG:undefined,beforeDrift:undefined},
            scan:{byLead,events,warnings},ch,ica:icaOutput?.[ch] };
          const response = await tryWorker(createWorker,{study:input},signal,progress);
          if (stale()) return;
          study = response ?? await runBlinkStudy(input,progress);
          if (stale()) return;
          el("blink-results").innerHTML = blinkTable(study,html);
          status.textContent = study.test.length ? "" : "没有合格验证窗，仅报告整段修改范围。";
        } catch (error) {
          if (!stale()) status.textContent = error.message;
        } finally {
          if (!stale()) el("blink-run").disabled = false;
        }
      };
      // This arm uses the synchronized native recording, never the injected pulse.
      document.getElementById("eye-range").hidden=inject;
      document.getElementById("eye-live").hidden=inject;
      document.getElementById("eye-skip").hidden=!inject;
      const eye2Report = eye2Preview(record, ch, first, inject);
      const eyeReport=inject?null:eyePreview(record,ch,first,download);
      const overlaps = (local, group) =>
        local.type === (group.type === "blink" ? "疑似眼电" : "疑似肌电") &&
        Math.round((start + local.start) * fs) <= Math.round(group.peak * fs) &&
        Math.round((start + local.end) * fs) > Math.round(group.peak * fs);
      const history = cache.get(windowKey) || [];
      cache.set(windowKey, history);
      const decisions = events.map(() => null);
      for (const h of history) decisions[h.index] = h.to;
      let selected = focus
        ? events.findIndex(e => overlaps(e, focus))
        : Math.max(0, events.findIndex(e => inWindow.some(g => overlaps(e, g)))),
        topic = "delta",
        reviewed,
        summary;
      const base = inject ? "注入前记录" : truth ? "合成干净参考" : inputLabel;
      const notes =
        "统一到 100 Hz，" +
        (py
          ? "本机 MNE 重采样与 SciPy 滤波"
          : "浏览器加窗 sinc 重采样与双向滤波") +
        "。ΔSNR 为相对输入的信噪比增益（dB）。带通为二阶 Butterworth 高通和低通串联（" +
        lo +
        "–" +
        hi +
        " Hz），双向处理。CNN-T 用时域 MSE，CNN-F 另加五个频带的对数功率绝对差（λ = " +
        spectralWeight +
        "）。" +
        version +
        " 使用 BLINK、BREAD 实录，传统方法估计目标，缺少独立干净真值。训练时用 1 秒谱窗。本页用 Welch 4 秒 Hann 窗、50% 重叠。Delta / Theta / Alpha / Sigma / Beta 分别为 1–4 / 4–8 / 8–13 / 11–16 / 13–30 Hz。C = ‖D(x)−x‖/‖x‖，R = ‖D(x+a)−D(x−a)‖/(2‖a‖)。a 为第 3–5 秒局部 0 dB 模拟眼电脉冲。人工复核标记来自未注入的原信号。注入实验中的选择性去噪会重新检测模拟输入。检测分数未校准，不能视为概率。无有效分母时显示 —。";
      el("prev").disabled = first === 0;
      el("next").disabled = first + n >= record.channels[0].length;
      el("slider").value = start;
      el("slider").style.setProperty(
        "--pct",
        (max > 0 ? (100 * start) / max : 0) + "%",
      );
      el("scale").textContent =
        title + " · " + fmt(start) + "–" + fmt(start + 8) + " s";
      let difference = false;
      let showTruth = Boolean(truth);
      el("truth").onclick = () => {
        showTruth = !showTruth;
        traces();
      };
      const sourceNote =
        (inject
          ? "图中已加入正向模拟眼电，虚线为注入前信号。"
          : "上方分轨标注本路输入。") + "各行共享相同振幅标尺。";
      el("base").textContent = "频带功率相对" + base + " · dB";
      el("band-note").textContent =
        "中线为 0 dB，左减右增。" +
        (inject
          ? "基准是注入前的记录，可能含有原生伪迹。"
          : truth
            ? "越接近中线，该频段的功率越接近合成参考。"
            : "没有独立参考，只能比较变化，无法判断真实失真。");
      el("band").onchange = () => bandChart(stats);
      bandChart(stats);
      el("peaks").innerHTML = peakTable(stats);
      el("peak-note").textContent = peakNote;
      el("matrix").innerHTML = matrix(stats);
      el("plot").innerHTML = scatter(stats);
      el("methods").textContent = notes;
      const signed = (s) =>
        Number.isFinite(s.db.Delta)
          ? (s.db.Delta >= 0 ? "增加 " : "下降 ") +
            fmt(Math.abs(s.db.Delta)) +
            " dB"
          : "无法估计";
      const tips = {
        delta:
          "相对" +
          base +
          "，带通后的 Delta 功率" +
          signed(stats[1]) +
          "，CNN-T " +
          signed(stats[2]) +
          "，CNN-F " +
          signed(stats[3]) +
          "。低频变化可能同时涉及眼电和慢波，建议结合极性响应和对照波形复核。",
        compare:
          (truth
            ? "相对" +
              base +
              "，CNN-T / CNN-F 的 RRMSE 为 " +
              fmt(stats[2].rrmse, 3) +
              " / " +
              fmt(stats[3].rrmse, 3) +
              "。"
            : "没有独立参考，RRMSE 与 r 留空。选择眼电注入可做受控比较。") +
          "两者在原记录上的改动 C 为 " +
          fmt(stats[2].C, 3) +
          " / " +
          fmt(stats[3].C, 3) +
          "，极性响应 R 为 " +
          fmt(stats[2].R, 3) +
          " / " +
          fmt(stats[3].R, 3) +
          "。",
      };
      const [t, f] = stats.slice(2);
      if ([t.rrmse, f.rrmse, t.db.Delta, f.db.Delta].every(Number.isFinite)) {
        const error = f.rrmse - t.rrmse;
        const distortion = Math.abs(f.db.Delta) - Math.abs(t.db.Delta);
        if (
          error * distortion < 0 &&
          Math.abs(error) >= 0.001 &&
          Math.abs(distortion) >= 0.01
        ) {
          const winner = error < 0 ? "CNN-F" : "CNN-T";
          tips.compare +=
            " 本窗中 " +
            winner +
            " 的重建误差更小，但 Delta 绝对功率偏差反而大 " +
            fmt(Math.abs(distortion)) +
            " dB。单窗差异不能推断模型总体优劣。";
        }
      }
      el("summary").textContent = tips.compare;
      const stamp = (e) =>
        fmt(start + e.start, 3) + "–" + fmt(start + e.end, 3) + " s";
      const choice = (m) =>
        m === null ? "待复核" : m === 0 ? "保留原样" : methods[m];
      // The full-window reconstructions are independent of manual review.
      const useMix = () => el("weights").value === "mix";
      const uv = v => v > 0 && v < .001 ? "＜0.001" : v.toFixed(3);
      function traces() {
        const input = waves[0], selection = events[selected];
        const a = selection ? Math.min(input.length-1, Math.round(selection.start*100)) : 0;
        const b = selection ? Math.max(a+1, Math.round(selection.end*100)) : input.length;
        const preview = useMix() ? [input, waves[1], ...mixed] : waves;
        const residuals = preview.slice(2).map(y => input.map((v,j)=>v-y[j]));
        const deltaScale = waveScale(residuals, false).radius;
        let ys = inject || useMix() ? preview : [...preview, reviewed];
        const range = y => Math.max(...y.subarray(a,b)) - Math.min(...y.subarray(a,b));
        el("focus").textContent = (selection ? stamp(selection) : "整窗") + " · 输入峰峰值 " + fmt(range(input)) + " μV";
        if (difference)
          ys = ys.map((y, i) => (i ? waves[0].map((v, j) => v - y[j]) : y));
        el("diff").textContent = difference ? "返回处理波形" : "放大查看差值";
        el("source").textContent = difference
          ? "首行为输入，其余为输入减输出。各行独立缩放，标尺见左侧，不能直接比较高度。"
          : sourceNote;
        el("truth").hidden = !truth || inject || difference;
        el("truth").textContent = showTruth ? "隐藏干净参考" : "叠加干净参考";
        if (!difference && !showTruth) el("source").textContent += " CNN 行灰色虚线为输入。";
        if (!difference && showTruth && !inject)
          el("source").textContent += " 灰色虚线是合成干净参考。";
        // Bandpass removes DC. Keep it separate while sharing the input
        // origin across both CNNs, reviewed samples and the reference.
        const rows = truth && !difference ? [...ys, truth] : ys;
        const { centers, radius } = sharedScale(rows.filter((_,i)=>i!==1), !inject && !difference);
        const band = waveScale([ys[1]], !inject && !difference);
        centers.splice(1,0,band.centers[0]);
        const peak = Math.max(radius, band.radius);
        if (centers.some(Boolean))
          el("source").textContent += " 输入与 CNN 共用显示原点，带通单独居中。";
        const top = 6 + lanes.length * 26, height = top + ys.length * 70 + 32;
        let svg =
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 890 ' +
          height +
          '" role="img" aria-label="8 秒脑电对照" font-size="13" font-family="sans-serif">';
        for (let i = 0; i <= 8; i++)
          svg +=
            '<path stroke="#e5e3ef" d="M' +
            (81 + 97 * i) +
            " 5v" +
            (height - 37) +
            '"/><text text-anchor="middle" fill="#77738a" y="' +
            (height - 10) +
            '" x="' +
            (81 + 97 * i) +
            '">' +
            Number((start + i).toFixed(2)) +
            "</text>";
        lanes.forEach(([label,color], i) => {
          const y = 4 + i * 26;
          svg += `<text x="4" y="${y+14}" font-weight="600" fill="${color}">${label}</text>
            <rect x="81" y="${y}" width="776" height="18" rx="4" fill="#efeff6"/>`;
        });
        el("source").textContent += ` 点击本路色块定位，空白处正常保留。振幅质控仅提示，连续半秒窗合并。区域共同候选（其他导联也可能命中）共 ${common.length} 个，不叠加到本路。`;
        ys.forEach((y, j) => {
          const mid = top + 35 + j * 70;
          const unit = difference ? waveScale([y], false).radius : peak;
          if (difference)
            svg += `<text x="4" y="${mid+21}" fill="#66657e" font-size="11">±${Number(unit.toPrecision(4))} µV</text>`;
          const path = (a, center) =>
            Array.from(
              a,
              (v, i) =>
                fmt(81 + i * 0.97, 1) +
                "," +
                fmt(mid - ((v - center) * 30) / unit, 1),
            ).join(" ");
          svg +=
            '<path stroke="#e5e3ef" d="M81 ' +
            mid +
            'h776"/><text x="4" y="' +
            (mid + 4) +
            '" fill="' +
            colors[j] +
            '" font-weight="600">' +
            (j === 4
              ? "审核结果"
              : j === 0 && inject
                ? "模拟污染"
                : methods[j]) +
            "</text>";
          if (!difference && !showTruth && (j===2 || j===3))
            svg += `<polyline points="${path(input, centers[0])}" fill="none" stroke="#77738a" stroke-dasharray="3 3"/>`;
          if (showTruth && !difference)
            svg +=
              '<polyline points="' +
              path(truth, centers.at(-1)) +
              '" fill="none" stroke="#9490ac" stroke-dasharray="3 3"/>';
          svg +=
            '<polyline points="' +
            path(y, difference ? 0 : centers[j]) +
            '" fill="none" stroke="' +
            colors[j] +
            '" stroke-width="1.4"/>';
        });
        events.forEach((e, i) => {
          const color = lanes[e.lane][1], x = 81 + 97 * e.start;
          const width = Math.max(2, 97 * (e.end - e.start));
          if (selected === i)
            svg += `<rect x="${x}" y="${top}" width="${width}" height="${height-top-32}" fill="${color}" fill-opacity=".07" stroke="${color}" stroke-dasharray="4 3"/>`;
          svg += `<rect data-mark="${i}" x="${x}" y="${5+26*e.lane}" width="${width}" height="16" rx="2"
            fill="${color}" stroke="${selected === i ? "#221e3c" : "white"}" stroke-width="${selected === i ? 2 : 1}">
            <title>${e.label} · ${stamp(e)}</title></rect>`;
        });
        el("traces").innerHTML =
          svg +
          '<text x="4" y="' +
          (height - 10) +
          '" fill="#6c6687">' +
          (difference ? "时间 (s)" : "±" + Number(peak.toPrecision(6)) + " μV") + "</text></svg>";

        const applied = reviewed.some((v,j)=>v!==input[j]);
        const guidance = useMix() ? "此处展示 Mix-T 与 Mix-F 全窗候选。工作台仅用 Mix-F 局部试算眼电。" :
          inject ? "注入对照只读。" : applied ? "审核结果仅预览已选段，未写入工作台。" : "审核结果尚无改动。";
        el("preview-note").textContent = "CNN-T / CNN-F 显示整窗推理，差值小图共用 ±" + deltaScale + " μV。" + guidance;
        el("deltas").innerHTML = [2,3].map(i => {
          const y = preview[i], d = residuals[i-2];
          const error = truth ? rms(y,truth) - rms(input,truth) : null;
          const note = error == null ? "无干净参考，无法判断改善" :
            "全窗参考 RMSE 变化 " + (error > 0 ? "+" : "") + error.toFixed(3) + " μV";
          const points = Array.from(d,(v,j)=>j+","+fmt(32-30*v/deltaScale,2)).join(" ");
          const stats = changes(input, y, a, b);
          const change = !stats.count ? "逐点相同" : "差值 RMS " + uv(stats.rms) + " μV";
          return `<div><b style="color:${colors[i]}">${methods[i]}</b> ${selection?"选段":"全窗"}${change}
            <span>峰峰值 ${fmt(range(input))} → ${fmt(range(y))} μV</span>
            <svg viewBox="0 0 800 64" preserveAspectRatio="none" role="img" aria-label="${methods[i]} 输入减候选">
              <path d="M0 32H800" stroke="#d3cfea"/>
              ${selection ? `<rect x="${a}" width="${b-a}" height="64" fill="${colors[i]}" opacity=".13"/>` : ""}
              <polyline points="${points}" fill="none" stroke="${colors[i]}" stroke-width="1.2" vector-effect="non-scaling-stroke"/>
            </svg>
            <span class="${error>0 ? 'worse' : ''}">最大差值 ${uv(stats.peak)} μV · ${note}</span></div>`;
        }).join("");
      }
      function explain() {
        answerId++;
        tips.audit =
          "当前窗口共 " +
          candidateCount +
          " 个待辨别候选，另有 " + (events.length - candidateCount) + " 段振幅质控。已复核 " +
          decisions.filter((m) => m !== null).length +
          " 个候选。" +
          (events.length
            ? "先看峰峰值和邻近节律，再核对 EOG 等参考导联。疑似肌电与异常振幅不能直接按眼电修复。"
            : "未触发检测规则仍可能存在伪迹。");
        summary = {
          topic,
          baseline: base,
          lowHz: lo,
          highHz: hi,
          methods: stats.map((s) =>
            [
              s.rrmse,
              s.correlation,
              s.snrGain,
              ...Object.values(s.db),
              s.C,
              s.R,
            ].map((v) => (v === null ? null : Number(v.toFixed(4)))),
          ),
          counts: ["疑似眼电", "疑似肌电", "高振幅", "疑似平直", "低频待查", "高频待查", "节律保护"].map(
            (t) => events.filter((e) => e.label === t).length,
          ),
          reviewed: decisions.filter((m) => m !== null).length,
        };
        el("reply").textContent = tips[topic];
        el("kind").textContent = "本地规则";
        el("payload").textContent = JSON.stringify(summary);
        el("send").disabled = !explainSummary;
        for (const b of document.querySelectorAll("[data-topic]"))
          b.setAttribute("aria-pressed", b.dataset.topic === topic);
      }
      function redraw() {
        reviewed = review(waves, events, decisions);
        traces();
        explain();
        el("counter").textContent =
          events.filter((e,i) => e.score !== null && decisions[i] === null).length +
          " 待复核 · " + (events.length - candidateCount) + " 段质控";
        el("list").innerHTML =
          events
            .map(
              (e, i) =>
                '<button data-mark="' +
                i +
                '" aria-pressed="' +
                (i === selected) +
                '"><strong style="color:' + lanes[e.lane][1] + '">' +
                e.label +
                "</strong> " +
                stamp(e) +
                "<span>" +
                (e.score === null ? "仅提示" : choice(decisions[i])) +
                "</span></button>",
            )
            .join("") || "<p>此窗未检测到可疑区间。可切换导联或时间窗。</p>";
        const e = events[selected];
        const group = e
          ? (focus && !focus.local && overlaps(e, focus) ? focus : inWindow.find(g => overlaps(e, g)))
          : (focus?.local ? null : focus) || inWindow[0];
        const panel = el("physio");
        panel.parentElement.ontoggle = () => {
          if(panel.parentElement.open) showEvidence(panel,record,ch,e ? {ocular:e.ocular,emg:e.emg,peak:group?.peak,start:start+e.start,end:start+e.end} : group,start+4);
        };
        panel.parentElement.ontoggle();
        showMontage(el("map"), record, shared.byLead, group, ch, i => {
          el("channel").value = i;
          run(group);
        });
        el("evidence").textContent = inject
          ? "受控实验只读。切换到原记录后可审核标记。"
          : e
            ? "峰峰值 " +
              fmt(e.peak, 1) +
              " μV · " +
              (e.score === null
                ? "半秒峰峰值阈值（>150 或 <0.1 μV）"
                : (e.type === "疑似眼电" ? "低频起伏" : "高频能量") +
                  " · 逻辑回归事件峰值分数 " +
                  fmt(e.score, 3) +
                  "（阈值 0.5）")
            : group ? "此时本路未命中，可切换到着色电极复核。" : "";
        if (!inject && e?.emg)
          el("evidence").textContent += " · " + muscleText(e.emg) + "。展开证据查看 TCN。";
        if (!inject && e?.ocular) {
          const o = e.ocular;
          el("evidence").textContent += " · " + ocularText(o) +
            (o.supported ? "。仍需排查慢波。" : "。眼电证据不足，暂不建议修复。");
        }
        if (!inject && e?.score === null)
          el("evidence").textContent += " · " + e.windows + " 个质控窗。仅提示振幅，无法据此归因眼电或肌电。";
        if (e && selective.guard?.conflict.subarray(Math.round(e.start*100), Math.round(e.end*100)).some(Boolean))
          el("evidence").textContent += " · 与候选节律冲突，建议先查看移除分量。";
        if (warning && !inject)
          el("evidence").textContent += " 本路肌电命中覆盖 " + fmt(100 * warning.muscleCoverage,1) +
            "%，同时筛查短时爆发和连续宽频活动。请核查持续高频来源。";
        el("actions").hidden = useMix() || inject || e?.score == null;
        const removed = reviewed.reduce(
          (s, v, i) => s + (v - waves[0][i]) ** 2,
          0,
        );
        el("impact").textContent = inject
          ? ""
          : "本窗人工修复移除分量 RMS " +
            fmt(Math.sqrt(removed / 800)) +
            " μV。未审核处保留原样。重叠时保留优先。";
        if (!inject && e && e.score !== null) {
          const a = Math.round(e.start*100), b = Math.round(e.end*100);
          const delta = reviewed.slice(a,b).map((v,i)=>Math.abs(v-waves[0][a+i]));
          const selectedNote = decisions[selected] == null ? "选择方法后点击「预览此段」。" :
            "选段最大改动 " + Math.max(0,...delta).toFixed(3) + " µV。";
          el("impact").textContent = selectedNote + " " + el("impact").textContent;
        }
        if (useMix()) el("impact").textContent = "当前为 Mix 对照。切换 Real-T / Real-F 可复核历史方法，结果仅供预览。";
        el("undo").disabled = useMix() || !history.some(
          (a) => a.action === "审核" && !a.undone,
        );
      }
      function act(to, undo) {
        const from = decisions[selected];
        if (to === from) return;
        history.push({
          action: undo ? "撤销" : "审核",
          index: selected,
          range: stamp(events[selected]),
          type: events[selected].label,
          from,
          to,
          time: new Date().toISOString(),
        });
        decisions[selected] = to;
        redraw();
      }
      el("weights").onchange = redraw;
      el("diff").onclick = () => {
        difference = !difference;
        traces();
      };
      el("keep").onclick = () => act(0);
      el("apply").onclick = () => act(Number(el("repair").value));
      el("undo").onclick = () => {
        const last = history.findLast((a) => a.action === "审核" && !a.undone);
        if (last) {
          last.undone = true;
          selected = last.index;
          act(last.from, true);
        }
      };
      function log() {
        return (
          history
            .map(
              (h) =>
                "<p>" +
                html(new Date(h.time).toLocaleString()) +
                " · " +
                h.action +
                " · " +
                h.type +
                " " +
                h.range +
                " · " +
                choice(h.from) +
                " → " +
                choice(h.to) +
                "</p>",
            )
            .join("") || "尚无人工审核。"
        );
      }
      el("log").onclick = () =>
        dialog(
          "本窗审核记录",
          '<p class="dialog-text">' +
            html(title) +
            " · " +
            lo +
            "–" +
            hi +
            " Hz · " +
            engine +
            " · " +
            version +
            "<br>未审核区间保留原样。重叠时保留优先，其次按标记起点先后。修复为 100 Hz 窗口拼接，边缘 4 点余弦渐变，仍需复核。记录按窗口及参数保存在本次会话，切换文件前请导出。</p>" +
            log(),
        );
      for (const node of [el("list"), el("traces")])
        node.onclick = (e) => {
          const target = e.target.closest("[data-mark]");
          if (target) {
            selected = Number(target.dataset.mark);
            redraw();
            el("list").children[selected]?.scrollIntoView({ block: "nearest" });
          }
        };
      for (const b of document.querySelectorAll("[data-topic]"))
        b.onclick = () => {
          topic = b.dataset.topic;
          explain();
        };
      el("send").onclick = async () => {
        const call = ++answerId;
        el("send").disabled = true;
        el("kind").textContent = "正在请求…";
        try {
          const answer = await explainSummary(summary);
          if (key !== session || call !== answerId) return;
          el("kind").textContent = "模型解读 · 请复核";
          el("reply").textContent = answer;
        } catch {
          if (key === session && call === answerId) {
            el("kind").textContent = "API 不可用 · 本地规则";
            el("reply").textContent = tips[topic];
          }
        } finally {
          if (key === session && call === answerId)
            el("send").disabled = !explainSummary;
        }
      };
      const file = (ext, content, type) =>
        download(
          new Blob([content], { type: type + ";charset=utf-8" }),
          "NeuroClean_ch" +
            (ch + 1) +
            "_" +
            first +
            (inject ? "_pulse" : "_native") +
            "." +
            ext,
        );
      function report() {
        return {
          file: record.name,
          cardiac: record.cardiac,
          format: record.format,
          fs,
          segment: record.segment,
          origin: record.origin,
          channel: title,
          start,
          end: start + 8,
          engine,
          model: version,
          previewWeights: useMix() ? mix.version : version,
          lo,
          hi,
          inject,
          baseline: base,
          refPower,
          peakNote,
          selective: selective.report,
          eogRegressionRefs: regressed && regression.indices.map(i => record.names[i]),
          confirmedICA: !!confirmed,
          blinkValidation: study,
          experimentalEye: eyeReport,
          experimentalEye2: eye2Report,
          channelQuality: record.qc?.[ch] ?? null,
          references,
          bands,
          stats,
          notes,
          detectors:
            "眼电与肌电使用 BLINK 眨眼标注和 BREAD 任务弱标签分别训练的逻辑回归，阈值 0.5。眼电复核需 EOG |r| ≥ 0.65 或同区支持、额前成对同步且呈额前优势（仅双额导联时仅看同步），否则列为低频待查。额前优势按事件前后各扩 0.25 s、5 Hz 低通后的峰峰值中位数比较 Fp/AF 与 C/P/PO/O，两组各至少两路。用于空间复核和自动清洗筛查，未经独立验证。高频事件对照导联背景、宽带爆发、额颞位置、EMG 与稳定谱峰。TCN 按需显示，不决定颜色。半秒峰峰值 >150 或 <0.1 μV 仅作质控。",
          muscleLocalizationPaused: warning?.muscleCoverage ?? null,
          regionalEvents: common,
          events: events.map((e, i) => ({
            ...e,
            detectorLabel: e.type,
            type: e.label,
            interval: stamp(e),
            decision: e.score === null ? "仅提示" : choice(decisions[i]),
          })),
          history,
          methods,
        };
      }
      el("json").onclick = () =>
        file("json", JSON.stringify(report(), null, 2), "application/json");
      el("csv").onclick = () =>
        file(
          "csv",
          [
            "time_s,input_uV,bandpass_uV,CNN_T_uV,CNN_F_uV" +
              (inject ? ",before_injection_uV" : ",reviewed_uV") + ",selective_uV,gate_active" + (selective.paper ? ",paper_uV,paper_active" : "") +
              (selective.guard ? ",protected_uV,protected_active,rhythm_candidate,conflict,review_required" : "") + ",mix_CNN_T_uV,mix_CNN_F_uV" +
              (regressed ? ",EOG_regression_uV" : "") + (confirmed ? ",ICA_confirmed_uV" : ""),
            ...Array.from(x, (v, i) =>
              [
                start + i / 100,
                ...waves.map((w) => w[i]),
                inject ? v : reviewed[i],
                selective.output[i], selective.active[i],
                ...(selective.paper ? [selective.paper.output[i], selective.paper.active[i]] : []),
                ...(selective.guard ? [selective.guard.output[i],selective.guard.active[i],selective.guard.rhythm[i],selective.guard.conflict[i],selective.guard.review[i]] : []),
                mixed[0][i], mixed[1][i],
                ...(regressed ? [regressed[i]] : []), ...(confirmed ? [confirmed[i]] : []),
              ].join(","),
            ),
          ].join("\n"),
          "text/csv",
        );
      el("report").onclick = () => {
        const data = report();
        file(
          "html",
          '<!doctype html><meta charset="utf-8"><title>NeuroClean 研究报告</title><style>body{font:15px/1.7 sans-serif;color:#292946;max-width:960px;margin:40px auto;padding:10px;overflow-wrap:anywhere}h2{color:#514797}svg{max-width:100%}table{width:100%;border-collapse:collapse;font-size:12px}td,th{border:1px solid #dad8e5;padding:4px}tr,svg{break-inside:avoid}</style><h1>NeuroClean · 保真研究报告</h1><p>' +
            html(record.name) +
            " · " +
            html(record.format) +
            " · " +
            fs +
            " Hz · " +
            html(el("scale").textContent) +
            " · 原始起点 " +
            fmt(record.origin, 4) +
            " s · " +
            inputLabel + (inject ? " · 正向眼电注入" : "") +
            "</p><h2>同步波形</h2><p>" +
            html(el("source").textContent) +
            "</p>" +
            el("traces").innerHTML +
            "<h2>方法对照 · 相对" +
            base +
            "的频带功率变化（dB）</h2>" +
            matrix(stats) +
            (study ? "<h2>眨眼留出验证 · 整段记录</h2>" + blinkTable(study,html) : "") +
            "<h2>候选峰频 · Hz</h2>" + peakTable(stats) + "<p>" + peakNote + "</p>" +
            '<div style="max-width:500px">' +
            scatter(stats) +
            "</div><p>" +
            tips.delta +
            " " +
            tips.compare +
            "</p><h2>检测与审核</h2><p>" +
            data.detectors +
            tips.audit +
            "</p>" +
            data.events
              .map(
                (e) =>
                  "<p>" +
                  e.interval +
                  " · " +
                  e.label +
                  " · " +
                  fmt(e.peak, 1) +
                  " μV · " +
                  (e.score == null ? "振幅质控" : "事件峰值分数 " + fmt(e.score, 3)) +
                  " · " +
                  e.decision +
                  "</p>",
              )
              .join("") +
            log() +
            "<h2>选择性去噪实验</h2><p>" + data.selective.method + " · 自训阈值 0.5 · " +
            (data.selective.paper ? "论文 TCN 阈值 " + data.selective.paper.thresholdDb + " dB · " : "未开启论文对照 · ") + (data.selective.requireRegional ? "要求区域共同事件" : "单导联") +
            " · " + document.getElementById("gate-duration").textContent + "</p>" +
            document.getElementById("gate-traces").innerHTML +
            (data.selective.paper ? "<p>" + html(document.getElementById("gate-caution").textContent) + "</p>" : "") +
            document.getElementById("gate-windows").innerHTML.replaceAll("</small>", "</small> · ") + document.getElementById("gate-metrics").innerHTML +
            "<p>" + document.getElementById("gate-sampling").textContent + document.getElementById("gate-note").textContent + "</p>" +
            document.getElementById("gate-panel").querySelector("details").innerHTML +
            (selective.guard ? "<h2>节律保护 · " + html(document.getElementById("guard-title").textContent) +
              "</h2><p>" + html(document.getElementById("guard-summary").textContent) + "</p><p>" +
              html(document.getElementById("guard-warning").textContent) + "</p>" +
              document.getElementById("guard-content").innerHTML + "<style>.guard-key b:first-child{color:#c23d62}.guard-key b:nth-child(2){color:#b07019}.guard-key b:last-child{color:#13766c}details>*{display:block}</style>" : "") +
            "<h2>参数与局限</h2><p>" +
            notes +
            " 未审核区间保留。重叠时保留优先，拼接采用 4 点余弦渐变，仍可能引入边缘效应。各行指标针对整窗算法输出，不代表人工拼接结果。频带变化不能直接证明神经损伤。</p><h2>参考文献</h2>" + referenceList(true),
          "text/html",
        );
      };
      redraw();
      el("results").hidden = false;
      el("status").textContent = "";
    } catch (e) {
      if (key === session && id === runId)
        el("status").textContent =
          e.message + (engine === "python" ? " 可改用浏览器计算。" : "");
    } finally {
      if (key === session && id === runId) el("run").disabled = false;
    }
  }
  run(initialFocus);
}
