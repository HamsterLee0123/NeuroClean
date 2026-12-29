import { measureMuscle, muscleBackground } from "./muscle.js";
import { compactRows, positions } from "./electrodes.js";
import { extractWindows, score } from "./model/features.js";
import { realDetector } from "./model/real-detector.js";

export function detectArtifacts(raw, fs) {
  return scanChannel(raw, fs).events;
}

export function scanChannel(raw, fs) {
  const windows = extractWindows(raw, fs);
  const events = [];
  function collect(type, threshold = null) {
    let active = null;
    for (const { features, start, end } of windows) {
      const confidence = score(features, realDetector[type].weights);
      if (confidence < 0.5 || (threshold != null && Math.expm1(features[4]) <= threshold)) {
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
  collect("blink");
  const eyeCount = events.length;
  if (fs >= 80) collect("muscle");
  // Sustained high-band activation cannot reliably localize muscle bursts.
  // An exploratory abstention rule, not an estimate of true contamination.
  const seconds = raw.length / fs;
  const coverage = events.reduce((s,e) =>
    s + (e.type === "muscle" ? e.end - e.start : 0), 0) / seconds;
  const saturated = seconds >= 8 && coverage >= .8;
  if (events.length > eyeCount) {
    const baseline = muscleBackground(windows, seconds);
    if (saturated) {
      // In an almost continuous alarm, localize only excursions above background.
      events.length = eyeCount;
      collect("muscle", baseline.threshold);
    }
    // Long alarms can contain genuine sustained muscle activity. Assess each
    // second separately, retaining the original above-background bursts.
    const bursts = events.slice(eyeCount);
    measureMuscle(raw, fs, baseline, bursts);
    if (saturated) {
      for (let i = 0; i + 8 <= windows.length; i += 8) {
        const block = windows.slice(i, i + 8);
        const start = block[0].start, end = block[7].end;
        if (bursts.some(e => e.start < end && e.end > start)) continue;
        const scores = block.map(w => score(w.features, realDetector.muscle.weights));
        if (scores.some(v => v < 0.5)) continue;
        const e = { type: "muscle", start, end, confidence: Math.max(...scores) };
        measureMuscle(raw, fs, baseline, [e]);
        if (e.emg.sustained) events.push(e);
      }
    }
  }
  return {
    events: events.sort((a,b) => a.start - b.start),
    muscleWarning: saturated ? coverage : null,
  };
}

// Both local and regional events of a single type are sorted and disjoint.
export function firstEndingAfter(events, t) {
  let lo = 0, hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (events[mid].end <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// Common 10–20 sensor groups, not anatomical source localization.
const regions = {
  FP: "额区", AF: "额区", F: "额区", FC: "额中央",
  FT: "颞区", T: "颞区", CT: "颞区", TP: "颞区",
  C: "中央区", CP: "中央顶区", P: "顶区", PO: "枕区", O: "枕区",
};

export function electrodeLayout({ names, types, standard = "auto" }) {
  if (standard === "other") return names.map(() => null);
  const labels = names.map((name, i) => types[i] === "EEG"
    ? name.trim().toUpperCase().replace(/^EEG[ _:-]*/, "").replace(/\s*[-_]\s*/g, "-")
    : null);
  // Only interpret Cz as the common reference for a consistent montage.
  const commonCz = labels.every(s => s === null || s.endsWith("-CZ"));
  const seen = new Set();
  return labels.map(label => {
    if (!label) return null;
    const name = (commonCz ? label.slice(0, -3) : label)
      .replace(/[- ](?:REF|LE|AVG|A1|A2|M1|M2)$/, "");
    const id = ({ T3: "T7", T4: "T8", T5: "P7", T6: "P8" })[name] || name;
    if (standard === "10-20" && !compactRows.some(row => row.includes(id))) return null;
    if (["10-10", "10-5"].includes(standard) && !positions.has(id)) return null;
    const match = id.match(/^([A-Z]+)(Z|[1-9]\d?)$/);
    const area = match && regions[match[1]];
    if (!area || seen.has(id)) return null;
    seen.add(id);
    return { id, area };
  });
}

export function sharedEvents(byLead, record) {
  const { fs, channels } = record;
  const length = channels[0].length,
    step = Math.round(fs / 8),
    count = Math.ceil(length / step),
    events = [];
  const groups = new Map();
  electrodeLayout(record).forEach((sensor, i) => {
    if (!sensor) return;
    const { area } = sensor;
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
