// NC-Eye-2 runs on a synchronized 8 s, 100 Hz copy. No write-back.
import { filter, predict } from "./preservation.js";
import { eye } from "./model/eye.js";
import { blend } from "./selective.js";

const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const norm = (a) => Math.sqrt(dot(a, a));
const ratio = (a, b) => (b > 1e-9 ? a / b : 0);
const correlation = (a, b) => ratio(dot(a, b), norm(a) * norm(b));
function centered(a) {
  const mean = a.reduce((s, v) => s + v, 0) / a.length;
  return Float64Array.from(a, (v) => v - mean);
}

export function temporalScores(channels, model) {
  let input = channels.map((row) => {
    const x = centered(row),
      sd = Math.max(1e-6, norm(x) / Math.sqrt(x.length));
    return x.map((v) => v / sd);
  });
  for (const { w, b, d, pad, stride } of model.layers) {
    const head = w.length === 2;
    if (head)
      input = input.map((x) =>
        Float64Array.from({ length: 32 }, (_, j) => {
          let s = 0;
          for (let i = 5 * j; i < 5 * j + 5; i++) s += x[i];
          return s / 5;
        }),
      );
    const out = b.map((v) =>
      new Float64Array(input[0].length / stride).fill(v),
    );
    for (let f = 0; f < w.length; f++) {
      const y = out[f];
      for (let c = 0; c < input.length; c++) {
        const x = input[c],
          kernel = w[f][c];
        for (let k = 0; k < kernel.length; k++) {
          const offset = k * d - pad;
          for (
            let i = Math.max(0, Math.ceil(-offset / stride));
            i < y.length && i * stride + offset < x.length;
            i++
          )
            y[i] += kernel[k] * x[i * stride + offset];
        }
      }
      for (let j = 0; j < y.length; j++)
        y[j] = head ? 1 / (1 + Math.exp(-y[j])) : Math.max(0, y[j]);
    }
    input = out;
  }
  return input;
}

// Test the same masked residual at four doses. Discount Delta aligned with
// the reference but measure changes to slope and background-locked slow activity.
function candidates(x, removed, ref, bg) {
  const band = (a, lo, hi) => centered(filter(a, lo, hi));
  const slow = band(x, 0.5, 4),
    dr = band(removed, 0.5, 4),
    e = band(ref, 0.5, 4),
    p = band(bg, 0.5, 4);
  const r = Math.abs(correlation(slow, e));
  const fraction = ratio(dot(dr, e), dot(e, e));
  const other = dr.map((v, i) => v - fraction * e[i]);
  const slope = (a) => a.slice(1).map((v, i) => v - a[i]);
  const cost = Math.max(
    ratio(norm(other), norm(slow)),
    ratio(norm(slope(other)), norm(slope(slow))),
    ratio(Math.abs(dot(dr, p)), norm(p) * norm(slow)),
    ...[
      [4, 8],
      [8, 13],
      [11, 16],
      [13, 30],
      [30, 45],
    ].map(([lo, hi]) =>
      ratio(norm(band(removed, lo, hi)), norm(band(x, lo, hi))),
    ),
  );
  return [0.25, 0.5, 0.75, 1].map((strength) => ({
    strength,
    r,
    risk: cost * strength,
    gain:
      1 -
      ratio(
        Math.abs(dot(slow, e) - strength * dot(dr, e)),
        Math.abs(dot(slow, e)),
      ),
  }));
}

export function propose(channels, model) {
  const [scores, muscle] = temporalScores(channels, model);
  const blocks = [];
  for (let j = 0; j < 32; j += 8) {
    const [x, front, bg, ref] = channels.map((v) =>
      v.subarray(j * 25, j * 25 + 200),
    );
    const active = Array.from(
      { length: 8 },
      (_, i) =>
        scores[j + i] >= model.limits[0] && muscle[j + i] < model.limits[1],
    );
    const estimate = predict(x, "F", [], eye.models);
    const masked = blend(
      x,
      estimate,
      x.map((_, i) => (active[Math.floor(i / 25)] ? 1 : 0)),
    ).output;
    const residual = masked.map((v, i) => x[i] - v);
    const trials =
      active.some(Boolean) && norm(centered(ref)) > 1e-6
        ? candidates(x, residual, ref, bg)
        : [];
    blocks.push({ active, residual, trials });
  }
  return { scores, muscle, blocks };
}

export function decide(proposal, policy) {
  const residual = new Float64Array(800);
  const logs = proposal.blocks.map(({ active, residual: delta, trials }, j) => {
    const accepted = trials.find(
      (t) =>
        t.r >= policy.minR &&
        t.risk <= policy.maxRisk &&
        t.gain >= policy.minGain,
    );
    const strength = accepted?.strength ?? 0;
    for (let i = 0; i < delta.length; i++)
      residual[j * 200 + i] = delta[i] * strength;
    return { active, trials, strength };
  });
  return { residual, logs };
}
