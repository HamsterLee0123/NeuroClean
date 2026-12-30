import test from "node:test";
import assert from "node:assert/strict";
import { fitICA } from "../fastica.js";
import { fitWindow, icaProblem } from "../ica.js";
import { demo } from "../signal.js";

for (const [id, ref] of [
  ["blink", "eog"],
  ["ecg", "ecg"],
]) {
  test(
    "FastICA separates the " + ref + " example without changing the input",
    () => {
      const { channels, fs } = demo(id);
      const eeg = channels.slice(0, 8);
      const original = channels.map((x) => x.slice());
      const { rank, scores, mixing, unmix, bias } = fitICA({
        fs,
        eeg,
        [ref]: channels[8],
      });
      assert.equal(rank, 8);
      assert.ok(scores[ref].some((r) => Math.abs(r) > 0.95));
      assert.deepEqual(channels, original);
      const means = eeg.map(
        (row) => row.reduce((a, b) => a + b, 0) / row.length,
      );
      unmix.forEach((w, k) => {
        assert.ok(
          Math.abs(w.reduce((sum, v, i) => sum + v * means[i], bias[k])) < 1e-7,
        );
        for (let j = 0; j < rank; j++) {
          const value = w.reduce((sum, v, i) => sum + v * mixing[i][j], 0);
          assert.ok(Math.abs(value - Number(k === j)) < 1e-7);
        }
      });
    },
  );
}

test("Flat or redundant signals cannot create extra components or correlations", () => {
  const {
    channels: [a, b],
    fs,
  } = demo("blink");
  const flat = new Float32Array(a.length).fill(17);
  assert.throws(() => fitICA({ fs, eeg: [a, flat] }), /平直/);
  assert.throws(() => fitICA({ fs, eeg: [a, a] }), /有效秩/);
  const fit = fitICA({ fs, eeg: [a, b, a], ecg: flat });
  assert.equal(fit.unmix.length, 2);
  assert.deepEqual(fit.scores, {});
});

test("ICA requires 2 EEG leads and 10 s, and shifts the fit window at the end", () => {
  const record = {
    types: ["EEG", "ECG"],
    fs: 250,
    channels: [new Float32Array(50000)],
  };
  assert.ok(icaProblem(record));
  record.types.push("EEG");
  assert.equal(icaProblem(record), "");
  assert.deepEqual(fitWindow(record, 190), [20000, 50000]);
  record.types = Array(128).fill("EEG");
  assert.deepEqual(fitWindow(record, 1), [
    250,
    250 + Math.floor(3000000 / 128),
  ]);
  record.channels[0] = record.channels[0].slice(0, 2499);
  assert.ok(icaProblem(record));
});

test("Full ICA follows effective rank above 12 and ignores a duplicate lead", () => {
  let seed = 12;
  const eeg = Array.from({ length: 61 }, (_, j) =>
    Float32Array.from(
      { length: 2500 },
      (_, i) =>
        ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 5 +
        Math.sin((2 * Math.PI * i * (1 + (j % 38))) / 250 + j) * 10,
    ),
  );
  eeg.push(eeg[0]);
  assert.equal(fitICA({ eeg, fs: 250 }).unmix.length, 12);
  const full = fitICA({ eeg, fs: 250, fullRank: true });
  assert.equal(full.rank, 61);
  assert.equal(full.unmix.length, 61);
  assert.equal(full.mixing.length, 62);
});

test("IC spectra, signed references and variance describe the removable projection", () => {
  const fs = 256;
  const tone = hz => Float64Array.from({ length: fs * 12 }, (_, i) =>
    Math.sin(2 * Math.PI * hz * i / fs));
  const eog = tone(3), ecg = tone(12);
  const eeg = [eog.map((v,i) => 4*v + ecg[i] + 30), ecg.map((v,i) => 2*v - eog[i])];
  const { psd, variance, scores, unmix, mixing, bias } = fitICA({ eeg, fs, eog, ecg });
  const power = rows => rows.reduce((sum, x) => {
    const mean = x.reduce((a,b) => a+b, 0) / x.length;
    return sum + x.reduce((a,b) => a + (b-mean)**2, 0);
  }, 0);
  for (const [kind, hz] of [["eog", 3], ["ecg", 12]]) {
    const k = scores[kind].findIndex(r => Math.abs(r) > .99);
    assert.ok(k >= 0);
    assert.equal(psd[k].indexOf(Math.max(...psd[k])), hz);
    const source = eog.map((_,i) => unmix[k].reduce((s,w,j) => s+w*eeg[j][i], bias[k]));
    const after = eeg.map((x,j) => x.map((v,i) => v-mixing[j][k]*source[i]));
    assert.ok(Math.abs(1 - power(after)/power(eeg) - variance[k]) < 1e-10);
  }
});
