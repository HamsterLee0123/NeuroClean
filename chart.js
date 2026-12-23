import { waveScale } from "./scale.js";
import { spectrum } from "./signal.js";
const gridColor = "#e9e6f1",
  mono = '11px "Liberation Mono", Consolas, monospace';
const compact = (n) => Number(n.toFixed(3)).toString();
export function drawCharts({
  record,
  clean,
  channel,
  view,
  offset,
  span,
  hover,
  events = [],
  eventIndex = -1,
}) {
  const series = [record.channels[channel], clean?.[channel]];
  const first = Math.min(series[0].length - 1, Math.floor(offset * record.fs));
  const end = Math.min(series[0].length, first + Math.round(span * record.fs));
  const spectral = view === "spectrum";
  const values = series.map(
    (v) =>
      v &&
      (spectral
        ? spectrum(v, record.fs, offset, span)
        : v.subarray(first, end)),
  );
  const control = document.getElementById("wave-axis");
  control.hidden = spectral;
  const voltage = record.units?.[channel] === "μV";
  const { centers, radius } = waveScale(
    values,
    !spectral && voltage && control.value === "auto",
  );
  const note = document.getElementById("axis-hint");
  note.hidden = !centers.some(Boolean);
  if (!note.hidden)
    note.textContent =
      "已按窗口居中 · 刻度为实际电压，两图同倍率。若偏移持续，请核对单位和参考电极。";
  const labels = centers.map((center) =>
    spectral
      ? ["40", "-20", "-80"]
      : [center + radius, center, center - radius].map((v) =>
          String(Number(v.toFixed(radius < 0.1 ? 4 : radius < 1 ? 2 : 1))),
        ),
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
    const yMax = spectral ? 40 : centers[index] + radius;
    const yMin = spectral ? -80 : centers[index] - radius;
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
    events.forEach((event, i) => {
      if (event.end <= offset || event.start >= offset + span) return;
      const x1 = left + w * Math.max(0, (event.start - offset) / span);
      const x2 = left + w * Math.min(1, (event.end - offset) / span);
      const color = event.type === "blink" ? "#d76226" : "#8250c9";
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
      ctx.fillText("运行去噪后查看信号", left + w / 2, top + h / 2 - 7);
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
      const msg = `${v[pos].toFixed(1)} ${spectral ? "dB/Hz" : (record.units?.[channel] ?? "μV")}`;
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
