import { fitICA } from "./fastica.js";
import { calculateMetrics } from "./signal.js";

const $ = (id) => document.getElementById(id);
const eegIndices = (record) =>
  record.types.flatMap((t, i) => (t === "EEG" ? [i] : []));

export function icaProblem(record) {
  const n = eegIndices(record).length,
    size = record.channels[0].length;
  if (n < 2 || size < 10 * record.fs)
    return "ICA 至少需要 2 路 EEG 和 10 秒连续记录。请检查导联类型和记录时长。";
  return "";
}

export function fitWindow(record, offset) {
  const rows =
    eegIndices(record).length +
    Number(record.types.includes("EOG")) +
    Number(record.types.includes("ECG"));
  const n = record.channels[0].length;
  const length = Math.min(
    n,
    Math.max(Math.ceil(10 * record.fs), Math.floor(3000000 / rows)),
    Math.round(record.fs * 120),
  );
  const start = Math.max(
    0,
    Math.min(n - length, Math.round(offset * record.fs)),
  );
  return [start, start + length];
}

function plot(lines) {
  const lo = Math.min(...lines.map((a) => Math.min(...a))),
    hi = Math.max(...lines.map((a) => Math.max(...a)));
  return `<svg viewBox="0 0 540 66" aria-hidden="true">${lines.map((a, j) => `<polyline fill="none" stroke="${j ? "#c4476a" : "#57489c"}" stroke-width="1.2" points="${Array.from(a, (v, i) => ((539 * i) / (a.length - 1)).toFixed(1) + "," + (62 - (58 * (v - lo)) / (hi - lo || 1)).toFixed(1)).join(" ")}"/>`).join("")}</svg>`;
}

export async function reviewICA(
  record,
  config,
  channel,
  offset,
  signal,
  dialog,
  fitInWorker,
) {
  const started = performance.now(),
    indices = eegIndices(record);
  const [start, end] = fitWindow(record, offset);
  config.fit = [start / record.fs, end / record.fs];
  const slice = (i) => record.channels[i].slice(start, end);
  const body = {
    fs: record.fs,
    fullRank: config.fullRank,
    eeg: indices.map(slice),
  };
  for (const type of ["EOG", "ECG"]) {
    const index = record.types.indexOf(type);
    if (index >= 0) body[type.toLowerCase()] = slice(index);
  }
  const result = await fitInWorker(body);
  if (signal.aborted) return;
  const data = result ?? fitICA(body);
  const { unmix, bias, mixing, scores } = data;
  const seconds = (performance.now() - started) / 1000;
  const width = Math.round(record.fs * 5),
    length = record.channels[0].length;
  let first = Math.max(
    0,
    Math.min(length - width, Math.round(offset * record.fs)),
  );
  const rows = unmix.map((_, i) => {
    const refs = Object.entries(scores)
      .map(([k, v]) => k.toUpperCase() + " r " + v[i].toFixed(3))
      .join(" · ");
    return `<label><input type="checkbox" value="${i}"> IC ${i}　${refs}<div class="ic-source"></div></label>`;
  });
  dialog(
    "ICA 成分复核",
    `<div id="ica-review">
    <p>浏览器 FastICA · 1 Hz 高通拟合 ${config.fit.map((v) => v.toFixed(1)).join("–")} s · 有效秩 ${data.rank} · 拟合 ${unmix.length} 个成分。各成分独立缩放。关闭窗口可放弃本次拟合。</p>
    <p>${Object.keys(scores).length ? "r 为拟合窗内与首条参考的滤波相关系数（EOG 1–10 Hz，ECG 8–16 Hz，上限不超过采样率的 45%）。方向任意，高相关仍需复核。" : "没有可用的 EOG / ECG 参考，请勿仅凭波形推断伪迹类型。"}</p>
    <div class="lab-title"><button class="text-btn" id="ic-prev">← 前 5 秒</button><span id="ic-window"></span><button class="text-btn" id="ic-next">后 5 秒 →</button></div>
    <label id="ic-lead">预览导联 <select id="ic-channel"></select></label>
    <div id="ic-preview"></div>
    <strong>勾选要移除的成分</strong>
    <div id="ic-rows">${rows.join("")}</div>
    <button id="ic-apply" class="primary-btn" disabled>勾选后应用</button>
    </div>`,
  );
  const selector = $("ic-channel");
  for (const i of indices) selector.add(new Option(record.names[i], i));
  selector.value = indices.includes(channel) ? channel : indices[0];
  const selected = () =>
    Array.from(document.querySelectorAll("#ic-rows input:checked"), (e) =>
      Number(e.value),
    );
  function component(k, from, to) {
    const y = new Float64Array(to - from).fill(bias[k]);
    for (const [j, i] of indices.entries()) {
      const x = record.channels[i],
        w = unmix[k][j];
      for (let t = 0; t < y.length; t++) y[t] += w * x[t + from];
    }
    return y;
  }
  let sources;
  function previewSelection() {
    const preview = Number(selector.value),
      raw = record.channels[preview];
    const ids = selected();
    const recon = raw
      .slice(first, first + width)
      .map((v, t) =>
        ids.reduce(
          (y, k) => y - mixing[indices.indexOf(preview)][k] * sources[k][t],
          v,
        ),
      );
    $("ic-window").textContent =
      record.names[preview] + " · " + (first / record.fs).toFixed(1) + " s 起";
    $("ic-prev").disabled = first === 0;
    $("ic-next").disabled = first + width >= length;
    $("ic-preview").innerHTML =
      "紫色原始 · 红色重建预览" +
      plot([raw.slice(first, first + width), recon]);
    $("ic-apply").disabled = !ids.length || ids.length === unmix.length;
    $("ic-apply").textContent =
      ids.length === unmix.length
        ? "请至少保留一个成分"
        : ids.length
          ? "从整段排除 IC " + ids.join("、")
          : "勾选后应用";
  }
  function draw() {
    sources = unmix.map((_, i) => component(i, first, first + width));
    document.querySelectorAll(".ic-source").forEach((el, i) => {
      el.innerHTML = plot([sources[i]]);
    });
    previewSelection();
  }
  selector.onchange = $("ic-rows").onchange = previewSelection;
  $("ic-prev").onclick = () => {
    first = Math.max(0, first - width);
    draw();
  };
  $("ic-next").onclick = () => {
    first = Math.min(length - width, first + width);
    draw();
  };
  draw();
  const ids = await new Promise((resolve) => {
    $("modal").addEventListener("close", () => resolve(null), { once: true });
    $("ic-apply").onclick = () => {
      resolve(selected());
      $("modal").close();
    };
  });
  if (!ids) return null;
  config.exclude = ids;
  config.algorithm = "browser-fastica-1";
  config.rank = data.rank;
  config.components = unmix.length;
  const clean = record.channels.map((x) => x.slice());
  for (const k of ids) {
    const y = component(k, 0, length);
    for (const [j, i] of indices.entries()) {
      const row = clean[i],
        w = mixing[j][k];
      for (let t = 0; t < row.length; t++) row[t] -= w * y[t];
    }
  }
  return { clean, metrics: { ...calculateMetrics(record, clean), seconds } };
}
