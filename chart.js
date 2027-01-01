import { localized } from "./i18n.js";
import {laneOf} from "./spatial.js";
const colorsByLane = {blink:"#d76226",uncertain:"#426792",muscle:"#8250c9",high:"#d69a0b",protect:"#15825e"};
const eventColor = e => colorsByLane[laneOf(e)];

import { waveScale, sharedScale, changes, displayTraces } from "./scale.js";
import { spectrum } from "./signal.js";
const gridColor = "#e9e6f1",
  mono = '11px "Liberation Mono", Consolas, monospace';
const amplitude = v => v === 0 ? "0" : Math.abs(v) < .001 ? v.toExponential(2) : Number(v.toFixed(3)).toString();
const compact = (n) => Number(n.toFixed(3)).toString();
export function drawCharts({
  record,
  clean,
  channel,
  view,
  offset,
  span,
  hover,
  manual = [],
  shared = [],
  events = [],
  eventIndex = -1,
  baselineComparison = false, difference = false, demean = false, displayMode = "both", summarize,
}) {
  const series = [record.channels[channel], clean?.[channel]];
  const first = Math.min(series[0].length - 1, Math.floor(offset * record.fs));
  const end = Math.min(series[0].length, first + Math.round(span * record.fs));
  const spectral = view === "spectrum";
  const rawBlock = document.getElementById("raw-plot")?.closest(".plot-block");
  const cleanBlock = document.getElementById("clean-plot")?.closest(".plot-block");
  const mode = spectral || difference || !clean ? "both" : displayMode;
  if (rawBlock && cleanBlock) {
    rawBlock.hidden = mode === "clean";
    cleanBlock.hidden = mode === "raw";
  }
  let values = series.map(
    (v) =>
      v &&
      (spectral
        ? spectrum(v, record.fs, offset, span)
        : v.subarray(first, end)),
  );
  if (summarize) {
    const [input, output] = values, stats = changes(input, output);
    const unit = record.units?.[channel] ?? "μV";
    summarize(stats.count
      ? `本窗修改 ${stats.count} / ${input.length} 点  差值 RMS ${amplitude(stats.rms)} ${unit}  最大 ${amplitude(stats.peak)} ${unit}`
      : "本窗逐点相同  修改 0 点", stats.count);
    if (difference) values[1] = Float64Array.from(input, (v,i)=>v-output[i]);
  }
  const control = document.getElementById("wave-axis");
  if (!spectral) values = displayTraces(values, demean, difference);
  control.hidden = spectral || demean;
  const voltage = record.units?.[channel] === "μV";
  const auto = !demean && !spectral && voltage && control.value === "auto";
  // Always share the Y-axis scale between input and output on the same channel
  // so toggling between raw / cleaned / overlay never rescales tiny differences.
  const { centers, radius } = difference ? waveScale([values[0]], auto) : baselineComparison ? waveScale(values,auto) : sharedScale(values,auto);
  if (difference) centers.push(0);
  const scales = [radius, difference ? waveScale([values[1]],false).radius : radius];
  const note = document.getElementById("axis-hint");
  note.hidden = true;
  const labels = centers.map((center,index) =>
    spectral
      ? ["40", "-20", "-80"]
      : [center + scales[index], center, center - scales[index]].map(amplitude),
  );
  values.forEach((v, index) => {
    const canvas = document.getElementById(index ? "clean-plot" : "raw-plot");
    const width = canvas.clientWidth,
      height = canvas.clientHeight;
    if (width < 40 || height < 30) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 3);
    if (
      canvas.width !== Math.round(width * ratio) ||
      canvas.height !== Math.round(height * ratio)
    ) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.font = mono;
    const yMax = spectral ? 40 : centers[index] + scales[index];
    const yMin = spectral ? -80 : centers[index] - scales[index];
    const left = Math.max(
        32,
        ...labels.flat().map((s) => Math.ceil(ctx.measureText(s).width) + 10),
      ),
      right = 8,
      top = 6,
      bottom = height - 18,
      w = width - left - right,
      h = bottom - top;
    canvas.dataset.left = left;
    const yCoord = (y) => top + h * (1 - (y - yMin) / (yMax - yMin));
    ctx.fillStyle = index ? "#fffbfc" : "#fbfbfe";
    ctx.fillRect(left, top, w, h);
    // Align both plots to the same raw-signal intervals. Separate colored
    // rails keep overlapping blink and muscle predictions distinguishable.
    if (!spectral) shade(ctx, shared, offset, span, left, w, top, h, false);
    if (!spectral) manualBands(ctx,manual,channel,offset,span,left,w,top,h);
    events.forEach((event, i) => {
      if (event.end <= offset || event.start >= offset + span) return;
      const x1 = left + w * Math.max(0, (event.start - offset) / span);
      const x2 = left + w * Math.min(1, (event.end - offset) / span);
      const color = eventColor(event);
      ctx.fillStyle = color + (eventIndex === i ? "35" : "1c");
      ctx.fillRect(x1, top, x2 - x1, h);
      ctx.fillStyle = color;
      ctx.fillRect(x1, event.type === "blink" ? top : bottom - 3, x2 - x1, 3);
    });
    ctx.lineWidth = 0.6;
    ctx.strokeStyle = gridColor;
    ctx.beginPath();
    const divisions = Math.max(1, Math.min(5, Math.floor(w / 84)));
    for (let i = 0; i <= divisions * 5; i++) {
      const x = left + (w * i) / (divisions * 5);
      ctx.moveTo(x, top);
      ctx.lineTo(x, bottom);
    }
    for (let i = 0; i <= 8; i++) {
      const y = top + (h * i) / 8;
      ctx.moveTo(left, y);
      ctx.lineTo(width - right, y);
    }
    ctx.stroke();
    if (!spectral && record.events?.length) {
      ctx.save();
      ctx.strokeStyle = "#b47538";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      let last = -1;
      for (const e of record.events) {
        if (e.onset < offset) continue;
        if (e.onset >= offset + span) break;
        const x = left + (w * (e.onset - offset)) / span;
        if (x - last < 2) continue;
        last = x;
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, bottom);
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.strokeStyle = "#dbd7e7";
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(left, top + h / 2);
    ctx.lineTo(width - right, top + h / 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#716f8c";
    ctx.font = mono;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let k = 0; k < 3; k++) {
      ctx.fillText(labels[index][k], left - 7, top + (h * k) / 2);
    }
    const freqMax = Math.min(80, record.fs / 2);
    const xRange = spectral ? freqMax : span;
    ctx.textBaseline = "top";
    for (let i = 0; i <= divisions; i++) {
      ctx.textAlign = i === 0 ? "left" : i === divisions ? "right" : "center";
      const x = left + (w * i) / divisions,
        t = (spectral ? 0 : offset) + (xRange * i) / divisions;
      ctx.fillText(
        compact(t) + (i === divisions ? (spectral ? " Hz" : " s") : ""),
        x,
        bottom + 5,
      );
    }
    if (!v) {
      ctx.font = "12px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(localized("运行去噪后查看信号"), left + w / 2, top + h / 2 - 7);
      return;
    }
    const count = spectral
      ? Math.min(
          v.length,
          Math.floor((freqMax / (record.fs / 2)) * (v.length - 1)) + 1,
        )
      : v.length;
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, w, h);
    ctx.clip();
    ctx.beginPath();
    for (let j = 0; j < count; j++) {
      const x = left + (w * j) / Math.max(1, count - 1),
        y = yCoord(v[j]);
      if (j === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = index ? "#c74f71" : "#6366a7";
    ctx.lineWidth = index ? 1.25 : 1.05;
    ctx.lineJoin = "round";
    ctx.stroke();
    if (spectral) {
      ctx.lineTo(left + w, bottom);
      ctx.lineTo(left, bottom);
      ctx.closePath();
      ctx.fillStyle = index ? "#c74f711a" : "#6366a71a";
      ctx.fill();
    }
    ctx.restore();
    if (hover != null && hover >= 0 && hover <= 1) {
      const x = left + hover * w,
        pos = Math.round((count - 1) * hover),
        y = Math.min(bottom, Math.max(top, yCoord(v[pos])));
      ctx.strokeStyle = "#8b83a5";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = index ? "#c74f71" : "#6366a7";
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, Math.PI * 2);
      ctx.fill();
      const msg = `${amplitude(v[pos])} ${spectral ? "dB/Hz" : (record.units?.[channel] ?? "μV")}`;
      const tw = ctx.measureText(msg).width + 10,
        tx = Math.max(left, Math.min(width - tw, x + 6));
      ctx.fillStyle = "#30294d";
      ctx.fillRect(tx, top + 2, tw, 16);
      ctx.fillStyle = "#fff";
      ctx.textAlign = "left";
      ctx.fillText(msg, tx + 5, top + 5);
    }
  });
}

function manualBands(ctx, marks, channel, offset, span, left, width, top, height) {
  for (const m of marks) {
    if (m.channel !== channel || m.end <= offset || m.start >= offset + span) continue;
    const x = left + width * Math.max(0, (m.start - offset) / span);
    const end = left + width * Math.min(1, (m.end - offset) / span);
    ctx.fillStyle = "#be367422";
    ctx.fillRect(x, top, end - x, height);
    ctx.fillStyle = "#be3674";
    ctx.fillRect(x, top, end - x, 3);
  }
}

function shade(ctx, events, offset, span, left, w, top, height, local) {
  for (const e of events) {
    if (e.start >= offset + span) break;
    if (e.end <= offset) continue;
    const x = (Math.max(0, e.start - offset) * w) / span;
    const width = Math.min(w, ((e.end - offset) * w) / span) - x;
    const color = eventColor(e);
    ctx.fillStyle = color + (local ? "36" : "19");
    ctx.fillRect(left + x, top, width, height);
    ctx.fillStyle = color + (local ? "dd" : "66");
    ctx.fillRect(
      left + x,
      top + (e.type === "blink" ? 0 : height - 3),
      width,
      3,
    );
  }
}

// Page over channel indices only. Never slice the stored record for display.
export function drawLeads({
  record,
  clean,
  channel,
  offset,
  span,
  hover,
  review,
  detection,
  manual = [],
  markArtifacts = false,
  focusLeads = null,
  displayMode = "both",
  difference = false, demean = false, summarize,
}) {
  const el = (id) => document.getElementById("lead-" + id);
  const total = record.names.length;
  const focused = Array.isArray(focusLeads) && focusLeads.length > 0;
  const all = !focused && el("size").value === "all";
  const size = focused ? focusLeads.length : all ? total : Number(el("size").value);
  const canvas = el("plot"), scroll = el("scroll");
  const available = Math.max(160, scroll.clientHeight - 26);
  const pitch = Math.max(size > 8 ? 36 : 42, Math.floor(available / Math.max(2,size)));
  const visible = all ? Math.min(total,Math.max(1,Math.floor(available / pitch))) : size;
  const scrolling = all && total > visible;
  scroll.tabIndex = scrolling ? 0 : -1;

  el("track").style.height = scrolling ? (total * pitch + 26) + "px" : "";
  let start = focused ? 0 : Math.floor(channel / size) * size;
  if (scrolling) {
    start = Math.max(0, Math.min(total - visible, Math.round(scroll.scrollTop / pitch)));
    const outside = channel < start || channel >= start + visible;
    if (outside && canvas.dataset.selected !== String(channel)) {
      start = Math.min(total - visible, Math.max(0, channel - Math.floor(visible / 2)));
      scroll.scrollTop = start * pitch;
    }
    canvas.dataset.selected = channel;
  } else {
    delete canvas.dataset.selected;
  }
  const end = focused ? focusLeads.length : Math.min(total, start + visible);
  const leads = focused ? [...focusLeads] : Array.from({ length: end - start }, (_, i) => start + i);
  if (detection && !all && !focused)
    for (const type of ["EOG", "ECG"]) {
      const i = record.types.indexOf(type);
      if (i >= 0 && !leads.includes(i)) leads.push(i);
    }
  const rows = leads.length;
  const eeg = record.types.filter((t) => t === "EEG").length;
  el("count").textContent = focused
    ? `事件联动  ${rows} 路`
    : (scrolling ? "上下滚动  " : "") + `${start + 1}–${end} / ${total} 路  ${eeg} EEG`;
  el("prev").disabled = focused || all || start === 0;
  el("next").disabled = focused || all || end === total;
  if (el("source")) el("source").hidden = true;
  const source = difference ? "clean" : clean ? displayMode : "raw";
  el("clean").hidden = source === "raw";
  el("panel").querySelector(".trace-label").hidden = source === "clean";
  const width = canvas.clientWidth, height = pitch * rows + 26;
  const left = width < 450 ? 65 : 96,
    w = width - left - 8,
    ratio = Math.min(devicePixelRatio || 1, 2);
  Object.assign(canvas.dataset, {
    left,
    pitch,
    start,
    rows,
    leads: leads.join(","),
  });
  canvas.setAttribute(
    "aria-label",
    leads.map((i) => record.names[i]).join("  "),
  );
  if (
    canvas.width !== Math.round(width * ratio) ||
    canvas.height !== height * ratio
  ) {
    canvas.style.height = height + "px";
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  if (w < 10) return;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.textBaseline = "middle";
  ctx.font = mono;
  const divisions = Math.max(1, Math.min(5, Math.floor(w / 80)));
  for (let i = 0; i <= divisions; i++) {
    const x = left + (i * w) / divisions;
    ctx.fillStyle = gridColor;
    ctx.fillRect(x, 4, 1, height - 26);
    ctx.fillStyle = "#676481";
    ctx.textAlign = i === 0 ? "left" : i === divisions ? "right" : "center";
    ctx.fillText(
      compact(offset + (span * i) / divisions) + (i === divisions ? " s" : ""),
      x,
      height - 10,
    );
  }
  const from = Math.floor(offset * record.fs),
    to = from + Math.round(span * record.fs);
  const showShading = detection || focused || markArtifacts;
  if (showShading && review)
    shade(ctx, review.events, offset, span, left, w, 4, rows * pitch, false);
  let edited = 0, changed = 0;
  for (const [idx, i] of leads.entries()) {
    const y = 4 + pitch * (idx + 0.5);
    if (showShading && review)
      shade(
        ctx,
        review.byLead[i],
        offset,
        span,
        left,
        w,
        y - pitch / 2,
        pitch,
        true,
      );
    manualBands(ctx,manual,i,offset,span,left,w,y-pitch/2,pitch);
    let series = [
      record.channels[i].subarray(from, to),
      clean?.[i].subarray(from, to),
    ];
    const count = clean && changes(...series).count;
    if (count) {edited++; changed+=count;}
    if (difference) {
      series[1] = Float64Array.from(series[0],(v,j)=>v-series[1][j]);
      series[0] = null;
    }
    const centered = demean && record.types[i] === "EEG";
    if (!difference) series = displayTraces(series, centered, false);
    // Keep a unified Y-axis scale for the channel whenever cleaned data exists,
    // so switching between raw, cleaned and overlay never exaggerates small changes.
    const { centers, radius } = difference ? waveScale(series, false) :
      clean ? sharedScale(series, !centered) :
      waveScale([series[0], null], !centered);
    ctx.textAlign = "left";
    ctx.fillStyle = i === channel ? "#ebe7fa" : "#f8f7fb";
    ctx.fillRect(0, y - pitch / 2, left - 4, pitch - 2);
    ctx.fillStyle = i === channel ? "#5235a2" : "#373454";
    ctx.font = "bold 13px sans-serif";
    ctx.fillText(record.names[i], 5, y - 7, left - (clean ? 28 : 13));
    if (clean) {
      ctx.fillStyle = count ? "#b13264" : "#696580";
      ctx.fillText(count ? "Δ" : "＝", left - 22, y - 7);
    }
    ctx.font = mono;
    ctx.fillStyle = "#696580";
    ctx.fillText(
      record.types[i] + " ±" + compact(radius) + (record.units[i] || ""),
      5,
      y + 8,
      left - 12,
    );
    ctx.fillStyle = gridColor;
    ctx.fillRect(left, y, w, 1);
    series.forEach((v, j) => {
      if (!v || (!j && source === "clean") || (j && source === "raw")) return;
      if (source === "both" && j && !count) return;
      const scale = (pitch / 2 - 3) / radius;
      const overlay = source === "both" && j;
      if (overlay) {
        // Only draw the output over changed intervals. The rail stays visible
        // when a genuine correction is smaller than one vertical pixel.
        ctx.save();
        ctx.beginPath();
        ctx.fillStyle = "#c4476a";
        for (let k=0; k<v.length;) {
          if (series[0][k]===v[k]) { k++; continue; }
          const first = k;
          while (k<v.length && series[0][k]!==v[k]) k++;
          const x = left + first*w/v.length;
          const width = Math.max(1,(k-first)*w/v.length);
          ctx.fillRect(x,y-pitch/2+4,width,2);
          ctx.rect(x,y-pitch/2,width,pitch);
        }
        ctx.clip();
        ctx.setLineDash([5,3]);
      }
      ctx.lineWidth = j ? 1.8 : 1.35;
      ctx.strokeStyle = j ? "#c42b58" : "#394f86";
      ctx.beginPath();
      // Draw each pixel's range so narrow peaks survive time zoom-out.
      if (v.length > w * 2) {
        for (let x = 0; x < w; x++) {
          let min = Infinity,
            max = -Infinity;
          for (
            let t = Math.floor((x * v.length) / w),
              stop = Math.floor(((x + 1) * v.length) / w);
            t < stop;
            t++
          ) {
            min = Math.min(min, v[t]);
            max = Math.max(max, v[t]);
          }
          ctx.lineTo(left + x, y - (max - centers[j]) * scale);
          ctx.lineTo(left + x, y - (min - centers[j]) * scale);
        }
      } else
        for (let t = 0; t < v.length; t++)
          ctx.lineTo(
            left + (t * w) / Math.max(1, v.length - 1),
            y - (v[t] - centers[j]) * scale,
          );
      ctx.stroke();
      if (overlay) ctx.restore();
    });
  }
  if (summarize) {
    summarize(edited ? `本窗改动 ${edited}/${rows} 路  ${changed} 点` :
      "本窗无改动", changed);
  }
  ctx.fillStyle = "#b47538";
  for (const e of record.events || []) {
    if (e.onset >= offset + span) break;
    if (e.onset >= offset)
      ctx.fillRect(left + ((e.onset - offset) * w) / span, 4, 1, height - 26);
  }
  if (hover != null && hover >= 0 && hover <= 1) {
    ctx.fillStyle = "#55488588";
    ctx.fillRect(left + hover * w, 4, 1, height - 26);
  }
}
