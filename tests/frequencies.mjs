import test from "node:test";
import assert from "node:assert/strict";
import { bands, bandPeak, experiment, spectrum } from "../preservation.js";

const tone = hz => Float64Array.from({length:800}, (_, i) =>
  20 * Math.sin(2 * Math.PI * hz * i / 100));

test("Welch peaks respect half-open bands and Alpha/Sigma overlap", () => {
  for (const [hz, names] of [
    [1.5, ["Delta"]], [4, ["Theta"]], [10.25, ["Alpha"]],
    [12, ["Alpha", "Sigma"]], [13, ["Sigma", "Beta"]], [29.75, ["Beta"]],
  ]) {
    const bins = spectrum(tone(hz));
    const detected = Object.keys(bands).filter(k => bandPeak(bins, bands[k]));
    assert.deepEqual(detected, names);
    for (const name of detected) assert.equal(bandPeak(bins, bands[name]).hz, hz);
  }
  for (const range of Object.values(bands))
    assert.equal(bandPeak(spectrum(tone(0)), range), null);
});

test("peak changes compare to input, independently of the power reference", () => {
  const {stats} = experiment(tone(10), tone(11), 1, 40, false, [tone(9),tone(9),tone(9)]);
  assert.equal(stats[0].peaks.Alpha.hz, 10);
  assert.equal(stats[1].peaks.Alpha.shiftHz, -1);
  assert.equal(stats[1].peaks.Sigma, null);
});
