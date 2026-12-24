// Run with Node.js. Entire synthetic recordings are assigned to one split
// before windowing. The two logistic regressions can both fire on the same bin.
import { writeFileSync } from "node:fs";
import { extractWindows, score } from "./features.js";

function syntheticWindows(seed, recordings) {
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const range = (a, b) => a + (b - a) * random();
  const rows = [];
  const rates = [64, 80, 100, 128, 200, 250, 256, 500, 512, 1024];
  for (let i = 0; i < recordings; i++) {
    const fs = rates[i % rates.length];
    const alpha = range(6, 21),
      freq = range(7.5, 12.5),
      theta = range(1, 9);
    const line = random() < 0.5 ? 50 : 60;
    const hum = fs > line * 2 ? range(0, 22) : 0;
    const noise = range(0.5, 9);
    const blinkAt = range(0.6, 3.4),
      blinkWidth = range(0.055, 0.115);
    const blinkSize = range(35, 160) * (random() < 0.5 ? -1 : 1);
    const muscleAt = random() < 0.32 ? blinkAt : range(0.6, 3.4);
    const muscleWidth = range(0.08, 0.32),
      muscleSize = range(25, 95);
    const hasBlink = random() < 0.8,
      hasMuscle = fs >= 80 && random() < 0.8;
    const spike = Math.floor(fs * range(0.5, 3.5));
    const width = Math.max(1, Math.floor(range(0.003, 0.013) * fs));
    const amplitude = range(-135, 135);
    const envelope = (t, center, width) =>
      Math.exp(-0.5 * ((t - center) / width) ** 2);
    const signal = Float32Array.from({ length: 4 * fs }, (_, j) => {
      const t = j / fs,
        angle = 2 * Math.PI * t;
      const brain =
        alpha * Math.sin(freq * angle) +
        theta * Math.sin(4.5 * angle) +
        4 * Math.cos(16 * angle);
      const blink = hasBlink ? blinkSize * envelope(t, blinkAt, blinkWidth) : 0;
      const muscle = hasMuscle
        ? muscleSize * envelope(t, muscleAt, muscleWidth)
        : 0;
      const hiss = random() + random() + random() - 1.5;
      return (
        brain +
        blink +
        (noise + muscle) * hiss +
        hum * Math.sin(line * angle) +
        18 * Math.sin(0.24 * angle) +
        (j >= spike && j < spike + width ? amplitude : 0)
      );
    });
    for (const { features, start, end } of extractWindows(signal, fs)) {
      const t = (start + end) / 2;
      rows.push({
        features,
        blink: Number(hasBlink && Math.abs(t - blinkAt) < 1.45 * blinkWidth),
        muscle:
          fs < 80
            ? null
            : Number(hasMuscle && Math.abs(t - muscleAt) < 1.5 * muscleWidth),
      });
    }
  }
  return rows;
}

function fit(rows, label) {
  const weights = Array(rows[0].features.length + 1).fill(0);
  // Minibatch gradient descent on binary cross-entropy.
  for (let epoch = 0; epoch < 65; epoch++) {
    const gradient = weights.map(() => 0);
    let n = 0;
    function update() {
      for (let i = 0; i < weights.length; i++) {
        weights[i] -= (0.16 * gradient[i]) / n;
        gradient[i] = 0;
      }
      n = 0;
    }
    for (const row of rows) {
      if (row[label] === null) continue;
      const error = score(row.features, weights) - row[label];
      gradient[0] += error;
      for (let i = 1; i < weights.length; i++)
        gradient[i] += error * row.features[i - 1];
      n++;
      if (n === 64) update();
    }
    if (n) update();
  }
  return weights.map((w) => Number(w.toFixed(7)));
}

const training = syntheticWindows(49, 700),
  evaluation = syntheticWindows(611, 180);
const model = {};
for (const label of ["blink", "muscle"]) {
  const weights = fit(training, label);
  model[label] = weights;
  let hits = 0,
    flagged = 0,
    positives = 0;
  for (const row of evaluation) {
    if (row[label] === null) continue;
    const detected = score(row.features, weights) >= 0.5;
    if (detected) flagged++;
    if (detected && row[label]) hits++;
    positives += row[label];
  }
  console.log(
    label,
    "synthetic window precision",
    (hits / flagged).toFixed(3),
    "recall",
    (hits / positives).toFixed(3),
  );
}
writeFileSync(
  new URL("./synthetic-detector.js", import.meta.url),
  "export const weights = " + JSON.stringify(model, null, 2) + ";\n",
);
