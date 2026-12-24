import { calculateMetrics } from "./signal.js";

const $ = (id) => document.getElementById(id);
export const localICA =
  location.protocol === "http:" &&
  ["localhost", "127.0.0.1"].includes(location.hostname) &&
  !!document.querySelector('meta[name="local-mne"]');
const eegIndices = (record) =>
  record.types.flatMap((t, i) => (t === "EEG" ? [i] : []));

export function icaProblem(record) {
  if (!localICA) return "需启动本机 MNE 服务。请用源码包按下方说明运行。";
  const n = eegIndices(record).length,
    size = record.channels[0].length;
  if (n < 2 || n > 128 || size < 10 * record.fs)
    return "本机 ICA 需要 2–128 路 EEG 和至少 10 秒连续记录。";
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
    Math.floor(3000000 / rows),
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
) {
  const started = performance.now(),
    indices = eegIndices(record);
  const [start, end] = fitWindow(record, offset);
  config.fit = [start / record.fs, end / record.fs];
  const slice = (i) => Array.from(record.channels[i].subarray(start, end));
  const body = {
    fs: record.fs,
    eeg: indices.map(slice),
  };
  for (const type of ["EOG", "ECG"]) {
    const index = record.types.indexOf(type);
    if (index >= 0) body[type.toLowerCase()] = slice(index);
  }
  const response = await fetch("/api/ica", {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok)
    throw Error(
      typeof data.detail === "string"
        ? data.detail
        : "ICA 拟合失败，请检查通道与采样率。",
    );
  if (signal.aborted) return;
  const { unmix, bias, mixing, scores } = data;
  const seconds = (performance.now() - started) / 1000;
  const preview = indices.includes(channel) ? channel : indices[0];
  const raw = record.channels[preview],
    width = Math.round(record.fs * 5);
  let first = Math.max(
    0,
    Math.min(raw.length - width, Math.round(offset * record.fs)),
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
    <p>MNE ${data.version} · 拟合 ${config.fit.map((v) => v.toFixed(1)).join("–")} s · 有效秩 ${data.rank} · 拟合 ${unmix.length} 个成分。勾选要从整段 EEG 排除的成分。各成分独立缩放。</p>
    <p>${Object.keys(scores).length ? "r 为成分与首条同类参考导联的滤波相关系数。正负方向任意，高相关仍需复核。" : "没有可用的 EOG / ECG 参考，请勿仅凭波形推断伪迹类型。"}</p>
    <div class="lab-title"><button class="text-btn" id="ic-prev">← 前 5 秒</button><span id="ic-window"></span><button class="text-btn" id="ic-next">后 5 秒 →</button></div>
    <div id="ic-preview"></div>
    <div id="ic-rows">${rows.join("")}</div>
    <button id="ic-apply" class="primary-btn" disabled>勾选后应用</button>
    </div>`,
  );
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
  function draw() {
    const ids = selected();
    const sources = unmix.map((_, i) => component(i, first, first + width));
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
    $("ic-next").disabled = first + width >= raw.length;
    $("ic-preview").innerHTML =
      "紫色原始 · 红色重建预览" +
      plot([raw.slice(first, first + width), recon]);
    document
      .querySelectorAll(".ic-source")
      .forEach((el, i) => (el.innerHTML = plot([sources[i]])));
    $("ic-apply").disabled = !ids.length || ids.length === unmix.length;
    $("ic-apply").textContent =
      ids.length === unmix.length
        ? "请至少保留一个成分"
        : ids.length
          ? "从整段排除 IC " + ids.join("、")
          : "勾选后应用";
  }
  $("ic-rows").onchange = draw;
  $("ic-prev").onclick = () => {
    first = Math.max(0, first - width);
    draw();
  };
  $("ic-next").onclick = () => {
    first = Math.min(raw.length - width, first + width);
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
  config.mne = data.version;
  const clean = record.channels.map((x) => x.slice());
  for (const k of ids) {
    const y = component(k, 0, raw.length);
    for (const [j, i] of indices.entries()) {
      const row = clean[i],
        w = mixing[j][k];
      for (let t = 0; t < row.length; t++) row[t] -= w * y[t];
    }
  }
  return { clean, metrics: { ...calculateMetrics(record, clean), seconds } };
}
