import { electrodeLayout } from "./detector.js";
import { zeroPhase } from "./artifacts.js";

// Zero-lag Pearson correlation. A flat signal supplies no evidence.
export function correlation(x, y, a, b) {
  let sx = 0,
    sy = 0;
  for (let i = a; i < b; i++) {
    sx += x[i];
    sy += y[i];
  }
  const mx = sx / (b - a),
    my = sy / (b - a);
  let xx = 0,
    yy = 0,
    xy = 0;
  for (let i = a; i < b; i++) {
    const dx = x[i] - mx,
      dy = y[i] - my;
    xx += dx * dx;
    yy += dy * dy;
    xy += dx * dy;
  }
  return xx > 1e-10 && yy > 1e-10 ? xy / Math.sqrt(xx * yy) : null;
}

export function trace(raw, fs, type) {
  if (type === "blink") return zeroPhase(raw, fs, 5);
  const low = zeroPhase(raw, fs, 25);
  return zeroPhase(
    low.map((v, i) => Math.abs(raw[i] - v)),
    fs,
    8,
  );
}

// Keep the global timeline separate from the evidence for one particular lead.
// Split at peer boundaries: the winning region can change within a global event.
export function jointEvidence(record, byLead, ch, start, end) {
  const { fs, channels, types, names } = record;
  const layout = electrodeLayout(record);
  const area = layout[ch]?.area;
  const group = layout.flatMap((s, i) =>
    area && s?.area === area && i !== ch ? [i] : [],
  );
  const origin = Math.round(start * fs);
  const stop = Math.min(channels[ch].length, Math.round(end * fs));
  const rows = [];
  for (const type of ["blink", "muscle"]) {
    const intervals = (i) =>
      byLead[i].filter(
        (e) => e.type === type && e.start < end && e.end > start,
      );
    const local = intervals(ch);
    if (!local.length) continue;
    const ref = types.indexOf(type === "blink" ? "EOG" : "EMG");
    const cache = new Map();
    function get(i) {
      if (!cache.has(i))
        cache.set(i, trace(channels[i].subarray(origin, stop), fs, type));
      return cache.get(i);
    }
    const peers = group.flatMap((i) => intervals(i).map((e) => ({ ...e, i })));
    for (const e of local) {
      const left = Math.max(e.start, start),
        right = Math.min(e.end, end);
      const hits = peers.filter((p) => p.start < right && p.end > left);
      const cuts = [
        ...new Set([
          left,
          right,
          ...hits.flatMap((p) => [
            Math.max(left, p.start),
            Math.min(right, p.end),
          ]),
        ]),
      ].sort((a, b) => a - b);
      for (let j = 1; j < cuts.length; j++) {
        const from = cuts[j - 1],
          to = cuts[j];
        const a = Math.max(0, Math.round((from - 0.25) * fs) - origin);
        const b = Math.min(
          stop - origin,
          Math.round((to + 0.25) * fs) - origin,
        );
        const r = (i) => correlation(get(ch), get(i), a, b);
        const others = hits
          .filter((p) => p.start < to && p.end > from)
          .map((p) => ({ index: p.i, name: names[p.i], r: r(p.i) }));
        const values = others
          .map((p) => p.r)
          .filter(Number.isFinite)
          .sort((x, y) => x - y);
        const n = values.length;
        const spatial = n ? (values[(n - 1) >> 1] + values[n >> 1]) / 2 : null;
        const reference =
          ref < 0 ? null : { index: ref, name: names[ref], r: r(ref) };
        const refR = reference?.r;
        const strongRef =
          Number.isFinite(refR) &&
          (type === "blink" ? Math.abs(refR) : refR) >= 0.65;
        const supported =
          strongRef ||
          (spatial >= 0.65 &&
            !(Number.isFinite(refR) && Math.abs(refR) < 0.25));
        rows.push({
          start: from,
          end: to,
          type,
          area,
          eventMax: e.confidence,
          others,
          spatial,
          reference,
          supported,
        });
      }
    }
  }
  return rows.sort((a, b) => a.start - b.start);
}

// Lab review only. Compare the same low-pass window across electrodes.
// Regional synchrony alone can reflect shared neural rhythms.
export function ocularReview(record, rows, start, end) {
  const {fs, channels} = record;
  const hits = rows.filter(r => r.type === "blink" && r.start < end && r.end > start);
  const layout = electrodeLayout(record);
  const a = Math.max(0, Math.round((start - .25) * fs));
  const b = Math.round((end + .25) * fs);
  function amplitude(pattern) {
    const values = [];
    layout.forEach((sensor,i) => {
      if (!sensor || !pattern.test(sensor.id)) return;
      const y = trace(channels[i].subarray(a,b),fs,"blink");
      const range = Math.max(...y) - Math.min(...y);
      if (range >= .1) values.push(range);
    });
    if (values.length < 2) return null;
    values.sort((x,y) => x-y);
    return (values[(values.length-1)>>1] + values[values.length>>1])/2;
  }
  const front = amplitude(/^(FP|AF)[Z0-9]/);
  const back = amplitude(/^(C|P|PO|O)[Z0-9]/);
  const dominant = front != null && back != null && front > back;
  const supported = hits.length > 0 && hits.every(r =>
    Math.abs(r.reference?.r) >= .65 || (dominant && r.supported));
  const refs = hits.map(r => r.reference?.r).filter(Number.isFinite);
  return { supported, front, back, regional: hits.length > 0 && hits.every(r => r.spatial >= .65),
    minAbsEOG: refs.length === hits.length && hits.length ? Math.min(...refs.map(Math.abs)) : null };
}
