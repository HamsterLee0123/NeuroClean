import {laneOf,labelOf} from "./spatial.js";
import { electrodeLayout, firstEndingAfter } from "./detector.js";

import { compactRows, positions } from "./electrodes.js";

// Per-lead predictions are immutable. Index each type once so exporting all
// regional peaks does not rescan the full recording for every event.
const lanes = new WeakMap();
export function peakLeads(byLead, event) {
  const hits = [];
  byLead.forEach((events, i) => {
    if (!lanes.has(events)) {
      lanes.set(events, {
        blink: events.filter((e) => e.type === "blink"),
        muscle: events.filter((e) => e.type === "muscle"),
      });
    }
    const lane = lanes.get(events)[event.type];
    const hit = lane[firstEndingAfter(lane, event.peak)];
    if (hit && hit.start <= event.peak) hits.push(i);
  });
  return hits;
}

const outline = `<svg viewBox="0 0 120 120" aria-hidden="true">
  <g fill="#fff" stroke="#9f96c5" stroke-width="1.4">
    <path d="M50 11L60 3L70 11 M10 52Q1 46 4 65Q6 77 11 70 M110 52Q119 46 116 65Q114 77 109 70"/>
    <circle cx="60" cy="61" r="52"/>
  </g>
  <path d="M60 9v104 M8 61h104" stroke="#ded9f2" stroke-dasharray="3 3"/>
</svg>`;

function sensorButton(lead, channel, select) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = lead.name;
  b.title = lead.name + " · " + lead.area + " · " + lead.status;
  if (lead.score != null) {
    if (lead.lane) b.dataset.type = lead.lane;
    b.style.background =
      "color-mix(in srgb,var(--hit) " +
      (20 + 160 * (lead.score - 0.5)) +
      "%,var(--tint))";
    b.style.color = lead.score >= 0.84 ? "white" : "#19142f";
    b.classList.add("hit");
  }
  b.setAttribute("aria-label", "查看 " + b.title);
  b.setAttribute("aria-pressed", lead.index === channel);
  b.onclick = () => select(lead.index);
  return b;
}

function drawHead(head, leads, channel, select, compact) {
  head.innerHTML = outline;
  head.setAttribute("role", "group");
  head.setAttribute("aria-label", "电极位置示意，点选切换导联");
  for (const lead of leads) {
    if (!lead.xy) continue;
    const b = sensorButton(lead, channel, select);
    const [x, y] = compact ? lead.compact : lead.xy;
    b.style.left = x + "%";
    b.style.top = y + "%";
    b.textContent = lead.id.replace("FP", "Fp").replace("Z", "z");
    head.append(b);
  }
}

function browse(leads, event, channel, select) {
  const dialog = document.getElementById("electrodes");
  const head = dialog.querySelector(".sensor-head");
  const search = dialog.querySelector("input");
  const region = dialog.querySelector("select");
  const hitsOnly = dialog.querySelector(".hits-only");
  const list = dialog.querySelector(".electrode-list");
  const placed = leads.filter((l) => l.xy).length;
  const hits = leads.filter((l) => l.score != null).length;
  dialog.dataset.type = event ? laneOf(event) : "";
  dialog.querySelector(".electrode-summary").textContent = event
    ? `${labelOf(event)} · ${event.peak.toFixed(3)} s · 初筛命中 ${hits}/${leads.length} 路 EEG`
    : `${leads.length} 路 EEG · 当前无共同事件`;
  dialog.querySelector(".placement").textContent =
    `按名称示意 ${placed} 路` +
    (placed < leads.length ? ` · ${leads.length - placed} 路仅列出` : "") +
    (event ? " · 深浅为单路事件最高分，非概率" : "");
  head.hidden = !placed;
  const choose = (i) => {
    dialog.close();
    select(i);
  };
  drawHead(head, leads, channel, choose, false);
  search.value = "";
  region.replaceChildren(new Option("全部区域", ""));
  for (const area of new Set(leads.map((l) => l.area)))
    region.add(new Option(area, area));
  hitsOnly.hidden = !event;
  hitsOnly.setAttribute("aria-pressed", "false");
  hitsOnly.textContent = "仅命中 " + hits;
  const items = leads.map((lead) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("aria-pressed", lead.index === channel);
    b.onclick = () => choose(lead.index);
    b.title = lead.name + " · " + lead.status;
    const name = document.createElement("strong");
    name.textContent = lead.name;
    const area = document.createElement("span");
    area.textContent = lead.area + (lead.xy ? "" : " · 无定位");
    const score = document.createElement("span");
    score.textContent =
      lead.score == null ? (event ? "未命中" : "—") : lead.score.toFixed(3);
    score.classList.toggle("hit", lead.score != null);
    b.append(name, area, score);
    return b;
  });
  list.replaceChildren(...items);
  const dots = [...head.querySelectorAll("button")];
  function filter() {
    const query = search.value.trim().toLowerCase();
    const only = hitsOnly.getAttribute("aria-pressed") === "true";
    let visible = 0,
      dot = 0;
    leads.forEach((lead, i) => {
      const matches =
        (!only || lead.score != null) &&
        (!region.value || lead.area === region.value) &&
        lead.name.toLowerCase().includes(query);
      items[i].hidden = !matches;
      if (lead.xy) dots[dot++].hidden = !matches;
      if (matches) visible++;
    });
    dialog.querySelector(".electrode-count").textContent = visible
      ? visible + " 路 · 点击切换波形"
      : "没有匹配导联，请调整筛选";
    list.scrollTop = 0;
  }
  search.oninput = region.onchange = filter;
  hitsOnly.onclick = () => {
    hitsOnly.setAttribute(
      "aria-pressed",
      hitsOnly.getAttribute("aria-pressed") !== "true",
    );
    filter();
  };
  filter();
  dialog.onclose = () => {
    head.replaceChildren();
    list.replaceChildren();
    search.oninput = region.onchange = hitsOnly.onclick = dialog.onclose = null;
  };
  dialog.showModal();
}

export function showMontage(
  root,
  record,
  byLead,
  event,
  channel,
  select,
  onOpen,
) {
  root.replaceChildren();
  const layout = electrodeLayout(record);
  const hits = new Set(event ? peakLeads(byLead, event) : []);
  const leads = [];
  record.types.forEach((type, index) => {
    if (type !== "EEG") return;
    const sensor = layout[index];
    const id = sensor?.id;
    const row = compactRows.findIndex((ids) => ids.includes(id));
    const compact =
      row < 0
        ? null
        : [
            50 +
              17 *
                (compactRows[row].indexOf(id) -
                  (compactRows[row].length - 1) / 2),
            51 + 16 * (row - 2),
          ];
    const lane = hits.has(index) ? lanes.get(byLead[index])[event.type] : null;
    const hit = lane?.[firstEndingAfter(lane, event.peak)];
    const score = hit?.confidence;
    const status =
      score != null
        ? labelOf(hit) + " · 最高分 " + score.toFixed(3)
        : event
          ? "未命中"
          : "无共同事件";
    leads.push({
      index,
      id,
      compact,
      xy: positions.get(id),
      area: sensor?.area ?? "未分区",
      name: record.names[index],
      score,
      lane: hit?.emg?.lane,
      status,
    });
  });
  const dense = leads.length > 12 || leads.some((l) => l.xy && !l.compact);
  root.hidden = !event && !dense;
  if (root.hidden) return;
  root.dataset.type = event ? laneOf(event) : "";
  root.classList.toggle("dense", dense);
  function open() {
    onOpen?.();
    browse(leads, event, channel, select);
  }
  if (leads.some((l) => l.xy)) {
    const head = document.createElement("div");
    head.className = "sensor-head";
    drawHead(head, leads, channel, select, !dense);
    root.append(head);
  }
  const info = document.createElement("div");
  info.className = "sensor-info";
  const title = document.createElement("strong");
  title.textContent = event
    ? (event.emg ? "高频初筛 " : event.area + " · 命中 ") + hits.size + "/" + leads.length + " 路 EEG"
    : leads.length + " 路 EEG";
  const names = document.createElement("div");
  names.className = "sensor-names";
  const ranked = leads.filter((l) => l.score != null);
  if (dense) ranked.sort((a, b) => b.score - a.score);
  for (const lead of ranked.slice(0, dense ? 3 : ranked.length))
    names.append(sensorButton(lead, channel, select));
  const expand = document.createElement("button");
  expand.className = "browse-electrodes";
  expand.type = "button";
  expand.textContent = "全部电极 ↗";
  expand.onclick = open;
  const caption = document.createElement("small");
  caption.textContent = event
    ? event.peak.toFixed(3) +
      " s · " +
      (dense ? "显示初筛高分导联" : "深浅为单路事件最高分，非概率")
    : "按名称或区域查找";
  info.append(title, names, caption, expand);
  root.append(info);
}
