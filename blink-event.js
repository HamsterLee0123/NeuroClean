import { correlation, trace } from "./joint.js";
import { qualityAt } from "./quality.js";

function median(values) {
  values.sort((a,b) => a-b);
  return values[values.length >> 1];
}

// Find a prominent, bounded excursion on the native grid. The seed only
// locates a peak. Neither a missing baseline nor a time limit is an edge.
function excursion(x, a, b, fs) {
  const flank = Math.round(.15 * fs);
  const background = [...x.slice(0, flank), ...x.slice(-flank)];
  const center = median(background);
  const noise = median(background.map(v => Math.abs(v-center)));
  let peak = a;
  for (let i = a; i < b; i++)
    if (Math.abs(x[i]-center) > Math.abs(x[peak]-center)) peak = i;
  const height = Math.abs(x[peak]-center);
  if (height <= Math.max(1e-6, 6*noise)) return;
  const threshold = Math.max(.1*height, 3*noise);
  const hold = Math.round(.04*fs);
  function edge(step) {
    let quiet = 0;
    for (let i = peak; i >= 0 && i < x.length; i += step) {
      // A polarity reversal within a biphasic blink is not a return to baseline.
      quiet = Math.abs(x[i]-center) <= threshold ? quiet+1 : 0;
      if (quiet === hold) return i-step*(hold-1);
    }
  }
  const left = edge(-1), right = edge(1);
  if (right-left >= .08*fs && right-left <= fs) return [left,right];
}

export function blinkEvents(record, list, ch) {
  const { fs, channels, qc } = record;
  const result = [];
  for (const e of list) {
    const o = e.ocular;
    if (e.type !== "blink" || !o?.supported) { result.push(e); continue; }
    const origin = Math.round((e.start-.65)*fs), stop = Math.round((e.end+.65)*fs);
    const ref = Math.abs(o.refR) >= .65 ? o.refIndex : -1;
    const peers = o.frontalPeers.filter(i => i !== ch);
    const indices = ref >= 0 ? [ref, ...peers] : peers;
    const edges = [];
    if (e.end-e.start <= 1 && origin >= 0 && stop <= channels[ch].length && (ref >= 0 || o.fdi > 0)) {
      const a = Math.round(e.start*fs)-origin, b = Math.round(e.end*fs)-origin;
      const low = i => trace(channels[i].subarray(origin,stop), fs, "blink");
      const target = low(ch);
      for (const i of indices) {
        if (qualityAt(qc[i],origin/fs,stop/fs) > 1) continue;
        const x = low(i);
        const r = correlation(target,x,0,x.length);
        if ((i === ref ? Math.abs(r) : r) < .65) continue;
        const pair = excursion(x, a, b, fs);
        if (pair) edges.push({ i, pair });
      }
    }
    if (!edges.length || (ref >= 0 && edges[0].i !== ref)) { result.push(e); continue; }
    // Anchor to EOG when available. Only use frontal boundaries that agree.
    const anchor = edges[0].pair;
    const aligned = edges.filter(({pair}) => pair.every((v,k) => Math.abs(v-anchor[k]) <= .1*fs));
    const start = (origin + Math.min(...aligned.map(p => p.pair[0])))/fs;
    const end = (origin + Math.max(...aligned.map(p => p.pair[1])) + 1)/fs;
    const eyeEvent = { seed: [e.start,e.end], source: edges[0].i, leads: aligned.map(p => p.i) };
    if (end-start > 1) eyeEvent.ambiguous = true;
    result.push({ ...e, start, end, eyeEvent });
  }
  // Multiple detector hits on the same excursion must never be written twice.
  let previous;
  return result.sort((a,b) => a.start-b.start).filter(e => {
    if (!e.eyeEvent) return true;
    if (previous && e.start < previous.end) {
      const prior = previous.eyeEvent;
      if (e.eyeEvent.ambiguous || prior.source !== e.eyeEvent.source ||
          e.end-previous.start > 1 || e.start-previous.start > .1 ||
          Math.abs(e.end-previous.end) > .1) prior.ambiguous = true;
      previous.end = Math.max(previous.end,e.end);
      return false;
    }
    previous = e;
    return true;
  });
}
