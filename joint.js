import { qualityAt } from "./quality.js";
import { electrodeLayout } from "./detector.js";
import { zeroPhase } from "./artifacts.js";

export const musclePairR = 0.65;

// Prefer vertical EOG for blinks. Choose by metadata and local quality,
// never by maximizing the observed correlation over multiple references.
export function referenceLead(record, kind, start, end, exclude) {
  const refs = record.types.flatMap((t, i) =>
    t === kind && !exclude?.has(i) && qualityAt(record.qc?.[i], start, end) < 2 ? [i] : []);
  return (kind === "EOG" ? refs.find(i => /VEOG|EOG[ _-]*V/i.test(record.names[i])) : null) ?? refs[0] ?? -1;
}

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
  const side = id => /^(F|FT|T)[78]$/.test(id) ? id.at(-1) : null;
  const edge = side(layout[ch]?.id);
  const group = layout.flatMap((s, i) =>
    area && s?.area === area && i !== ch ? [i] : [],
  );
  const origin = Math.round(start * fs);
  const stop = Math.min(channels[ch].length, Math.round(end * fs));
  const rows = [];
  const boundaries = (record.qc?.[ch]?.localQC ?? [])
    .filter(q => q.start < end && q.end > start)
    .flatMap(q => [q.start, q.end]);
  for (const type of ["blink", "muscle"]) {
    const intervals = (i) =>
      byLead[i].filter(
        (e) => e.type === type && e.start < end && e.end > start,
      );
    const local = intervals(ch);
    if (!local.length) continue;
    const region = type === "muscle" && edge
      ? layout.flatMap((s,i) => i !== ch && side(s?.id) === edge ? [i] : [])
      : group;
    const cache = new Map();
    function get(i) {
      if (!cache.has(i))
        cache.set(i, trace(channels[i].subarray(origin, stop), fs, type));
      return cache.get(i);
    }
    const peers = region.flatMap((i) => intervals(i).filter(p => !p.emg || p.emg.lane === "muscle").map((e) => ({ ...e, i })));
    for (const e of local) {
      const left = Math.max(e.start, start),
        right = Math.min(e.end, end);
      const hits = peers.filter((p) => p.start < right && p.end > left);
      const cuts = e.eyeEvent ? [left, right] : [
        ...new Set([
          left,
          right,
          ...boundaries.filter(t => left < t && t < right),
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
        const usable = i => qualityAt(record.qc?.[i], (origin + a) / fs, (origin + b) / fs) < 2;
        const r = (i) => correlation(get(ch), get(i), a, b);
        const others = hits
          .filter((p) => p.start < to && p.end > from && usable(p.i))
          .map((p) => ({ index: p.i, name: names[p.i], r: r(p.i) }));
        const values = others
          .map((p) => p.r)
          .filter(Number.isFinite)
          .sort((x, y) => x - y);
        const n = values.length;
        const spatial = n ? (values[(n - 1) >> 1] + values[n >> 1]) / 2 : null;
        const ref = referenceLead(record, type === "blink" ? "EOG" : "EMG", (origin+a)/fs, (origin+b)/fs);
        const reference =
          ref < 0 ? null : { index: ref, name: names[ref], r: r(ref) };
        const refR = reference?.r;
        const strongRef =
          Number.isFinite(refR) &&
          (type === "blink" ? Math.abs(refR) : refR) >= 0.65;
        const level = qualityAt(record.qc?.[ch], from, to);
        const strongEye = type === "blink" && strongRef && e.ocular?.paired && e.ocular.fdi > 0;
        const supported =
          strongRef ||
          (spatial >= (type === "muscle" && edge ? musclePairR : 0.65) &&
            !(Number.isFinite(refR) && Math.abs(refR) < 0.25));
        const pairedMuscle = type === "muscle" && !!edge && e.emg?.lane === "muscle" &&
          spatial >= musclePairR && spatial < 0.99999 && supported;
        const needsReference = e.persistent && !strongRef &&
          !(type === "blink" ? e.ocular?.supported && spatial >= 0.65 : pairedMuscle);
        rows.push({
          start: from,
          end: to,
          type,
          area,
          eventMax: e.confidence,
          others,
          spatial,
          reference,
          ocular: e.ocular,
          eyeEvent: e.eyeEvent,
          emg: e.emg,
          needsReference, pairedMuscle,
          strongEye: !!strongEye,
          localRisk: level,
          supported: (level === 0 || (level === 1 && (!!strongEye || pairedMuscle))) &&
            supported && !needsReference && e.ocular?.supported !== false &&
            (!e.emg || e.emg.lane === "muscle"),
        });
      }
    }
  }
  return rows.sort((a, b) => a.start - b.start);
}
