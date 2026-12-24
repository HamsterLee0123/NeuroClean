import { extractWindows, score } from "./model/features.js";
import { weights } from "./model/detector-weights.js";

export function detectArtifacts(raw, fs) {
  const windows = extractWindows(raw, fs);
  const events = [];
  for (const type of fs < 80 ? ["blink"] : ["blink", "muscle"]) {
    let active = null;
    for (const { features, start, end } of windows) {
      const confidence = score(features, weights[type]);
      if (confidence < 0.5) {
        active = null;
      } else if (active) {
        active.end = end;
        active.confidence = Math.max(active.confidence, confidence);
      } else {
        active = { type, start, end, confidence };
        events.push(active);
      }
    }
  }
  return events.sort((a, b) => a.start - b.start);
}

// Common 10–20 sensor groups, not anatomical source localization.
function region(name) {
  const m = name
    .toUpperCase()
    .replace(/^EEG[ _:-]*/, "")
    .match(
      /^(FP|AF|FT|FC|CT|TP|CP|PO|F|T|C|P|O)(?:Z|\d+)(?:[-_ ](?:REF|LE|AVG|A1|A2|M1|M2))?$/,
    );
  if (!m) return "未定位";
  return {
    FP: "额区",
    AF: "额区",
    F: "额区",
    FC: "额中央",
    FT: "颞区",
    T: "颞区",
    CT: "颞区",
    TP: "颞区",
    C: "中央区",
    CP: "中央顶区",
    P: "顶区",
    PO: "枕区",
    O: "枕区",
  }[m[1]];
}

export function sharedEvents(byLead, record) {
  const { fs, names, types, channels } = record;
  const length = channels[0].length,
    step = Math.round(fs / 8),
    count = Math.ceil(length / step),
    events = [];
  const groups = new Map();
  types.forEach((type, i) => {
    if (type !== "EEG") return;
    const area = region(names[i]);
    if (!groups.has(area)) groups.set(area, []);
    groups.get(area).push(i);
  });
  for (const type of ["blink", "muscle"]) {
    const total = new Uint16Array(count),
      support = new Uint16Array(count),
      fraction = new Float64Array(count),
      areas = new Array(count);
    for (const [area, leads] of groups) {
      const bins = new Uint16Array(count);
      for (const i of leads)
        for (const e of byLead[i]) {
          if (e.type !== type) continue;
          const end = Math.ceil(Math.round(e.end * fs) / step);
          for (let j = Math.round((e.start * fs) / step); j < end; j++)
            bins[j]++;
        }
      for (let i = 0; i < count; i++) {
        total[i] += bins[i];
        if (bins[i] < 2) continue;
        const share = bins[i] / leads.length;
        if (share > fraction[i]) {
          fraction[i] = share;
          support[i] = bins[i];
          areas[i] = area;
        } else if (share === fraction[i]) {
          areas[i] += " / " + area;
          support[i] += bins[i];
        }
      }
    }
    for (let i = 0; i < count; ) {
      if (support[i] < 2) {
        i++;
        continue;
      }
      const start = i;
      let peak = i;
      while (i < count && support[i] >= 2) {
        if (
          fraction[i] > fraction[peak] ||
          (fraction[i] === fraction[peak] && total[i] > total[peak])
        )
          peak = i;
        i++;
      }
      events.push({
        type,
        start: (start * step) / fs,
        end: Math.min(length, i * step) / fs,
        peak: (peak * step) / fs,
        hits: total[peak],
        area: areas[peak],
        support: support[peak],
        share: fraction[peak],
      });
    }
  }
  return events.sort((a, b) => a.start - b.start);
}
