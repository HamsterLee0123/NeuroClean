import { electrodeLayout, firstEndingAfter } from "./detector.js";

// Schematic locations only. Do not interpolate voltages or infer missing positions.
const rows = [
  ["FP1", "FPZ", "FP2"],
  ["F7", "F3", "FZ", "F4", "F8"],
  ["T7", "C3", "CZ", "C4", "T8"],
  ["P7", "P3", "PZ", "P4", "P8"],
  ["O1", "OZ", "O2"],
];

// Per-lead predictions are immutable. Index each type once so exporting all
// regional peaks does not rescan the full recording for every event.
const lanes = new WeakMap();
export function peakLeads(byLead, event) {
  const hits = [];
  byLead.forEach((events, i) => {
    if (!lanes.has(events)) {
      lanes.set(events, {
        blink: events.filter(e => e.type === "blink"),
        muscle: events.filter(e => e.type === "muscle"),
      });
    }
    const lane = lanes.get(events)[event.type];
    const hit = lane[firstEndingAfter(lane, event.peak)];
    if (hit && hit.start <= event.peak) hits.push(i);
  });
  return hits;
}

export function showMontage(root, record, byLead, event, channel, select) {
  root.replaceChildren();
  root.hidden = !event;
  if (!event) return;
  const layout = electrodeLayout(record);
  const hits = peakLeads(byLead, event);
  const count = record.types.filter(t => t === "EEG").length;
  const head = document.createElement("div");
  head.className = "sensor-head";
  head.setAttribute("role", "group");
  head.setAttribute("aria-label", "电极位置示意，点选切换导联");
  head.innerHTML = `<svg viewBox="0 0 120 120" aria-hidden="true">
    <g fill="#fff" stroke="#9f96c5" stroke-width="1.6">
      <path d="M50 11L60 3L70 11 M10 52Q1 46 4 65Q6 77 11 70 M110 52Q119 46 116 65Q114 77 109 70"/>
      <circle cx="60" cy="61" r="52"/>
    </g>
    <path d="M60 9v104 M8 61h104" stroke="#ded9f2" stroke-dasharray="3 3"/>
  </svg>`;
  root.dataset.type = event.type;
  const info = document.createElement("div");
  info.className = "sensor-info";
  const title = document.createElement("strong");
  title.textContent = event.area + " · 命中 " + hits.length + "/" + count + " 路 EEG";
  const names = document.createElement("div");
  names.className = "sensor-names";
  const button = (i, label) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    const lane = lanes.get(byLead[i])[event.type];
    const score = hits.includes(i) ? lane[firstEndingAfter(lane,event.peak)].confidence : null;
    b.title = record.names[i] + (score == null ? " · 未命中" : " · 命中事件最高分 " + score.toFixed(3));
    if (score != null) {
      b.style.background = "color-mix(in srgb,var(--hit) " + (20+80*(score-.5)*2) + "%,var(--tint))";
      b.style.color = score >= .84 ? "white" : "#19142f";
    }
    b.setAttribute("aria-label", "查看 " + b.title);
    b.setAttribute("aria-pressed", i === channel);
    b.classList.toggle("hit", hits.includes(i));
    b.onclick = () => select(i);
    return b;
  };
  layout.forEach((sensor, i) => {
    if (!sensor) return;
    const row = rows.findIndex(list => list.includes(sensor.id));
    if (row < 0) return;
    const b = button(i, sensor.id.replace("FP", "Fp").replace("Z", "z"));
    b.style.left = 50 + 17 * (rows[row].indexOf(sensor.id) - (rows[row].length - 1) / 2) + "%";
    b.style.top = 51 + 16 * (row - 2) + "%";
    head.append(b);
  });
  for (const i of hits) names.append(button(i, record.names[i]));
  const caption = document.createElement("small");
  const unmapped = count - layout.filter(Boolean).length;
  caption.textContent = event.peak.toFixed(3) + " s · " +
    (head.childElementCount > 1 ? "深浅为单路事件最高分，非概率" : "点名称切换导联") +
    (unmapped ? " · " + unmapped + " 路未参与分区" : "");
  info.append(title, names, caption);
  if (head.childElementCount > 1) root.append(head);
  root.append(info);
}
