import { historical } from "../research/historical.js";
import test from "node:test";
import assert from "node:assert/strict";
import { deepDenoise, resample } from "../preservation.js";

// Frozen controls from 7a3c1e2: edges, a hop boundary, interior, partial last hop.
const controls = {
  T: [10.539768, 19.862144, 11.392426, -5.332201, -1.951855],
  F: [9.398358, 18.729273, 10.564054, -5.74261, -2.609976],
  cnn: [15.101153, 21.044462, 11.205736, -5.145599, -2.455785],
  unet: [11.855811, 21.025156, 10.803495, -5.265561, -2.749652],
  mlp: [29.30731, 35.426781, 10.494978, -6.010071, -2.812157],
};
for (const [mode, expected] of Object.entries(controls)) {
  test(mode + " reproduces the original 500 Hz overlapping inference", () => {
    const raw = Float32Array.from(
      { length: 2731 },
      (_, i) => (((i * 173) % 211) - 101) / 10 + (i % 322 < 17 ? 50 : 0),
    );
    const copy = raw.slice();
    const output = deepDenoise(raw, 500, { mode, strength: 75 }, historical);
    assert.deepEqual(raw, copy);
    assert.equal(output.length, raw.length);
    assert.ok(output.every(Number.isFinite));
    [0, 4, 500, 1365, 2730].forEach((i, k) => {
      assert.ok(Math.abs(output[i] - expected[k]) < 1e-5, "sample " + i);
    });
  });
}

// A ramp of fractional sample phases, including the TCN upsampling path.
test("cached sinc kernels agree with direct convolution at every sample", () => {
  for (const [fs, target] of [
    [500, 100],
    [256, 100],
    [100, 125],
    [255.99, 100],
  ]) {
    const x = Float64Array.from({ length: Math.round(fs * 8) }, (_, i) =>
      Math.sin(i * 0.37),
    );
    const r = Math.ceil(fs * 0.12);
    const output = resample(x, fs, target * 8, target);
    for (const [i, value] of output.entries()) {
      const pos = (i * fs) / target;
      let weighted = 0,
        weights = 0;
      for (let k = Math.ceil(pos - r); k <= pos + r; k++) {
        const d = k - pos,
          p = (Math.PI * (0.9 * Math.min(fs, target)) * d) / fs;
        const weight =
          (p === 0 ? 1 : Math.sin(p) / p) *
          (0.5 - 0.5 * Math.cos((2 * Math.PI * (d + r)) / (2 * r)));
        weighted +=
          x[k >= x.length ? 2 * x.length - 2 - k : Math.abs(k)] * weight;
        weights += weight;
      }
      assert.equal(value, weighted / weights);
    }
  }
});
