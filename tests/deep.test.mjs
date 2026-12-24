import test from "node:test";
import assert from "node:assert/strict";
import { processRecord } from "../engine.js";
import { deepDenoise } from "../preservation.js";

for (const mode of ["cnn", "unet", "T", "F", "mlp"]) {
  test(
    mode + " keeps sample count, DC and auxiliary channels at 256 Hz",
    async () => {
      const x = Float32Array.from(
        { length: 779 },
        (_, i) => -2500 + 10 * Math.sin(i / 7),
      );
      const before = x.slice();
      const aux = new Float32Array(x.length).fill(2);
      const record = { channels: [x, aux], fs: 256, types: ["EEG", "EOG"] };
      const { clean } = await processRecord(
        { record, config: { mode, strength: 50 } },
        () => {},
      );
      const full = deepDenoise(x, 256, { mode, strength: 100 });
      assert.equal(clean[0].length, x.length);
      assert.notDeepEqual(full, x);
      assert.deepEqual(x, before);
      assert.deepEqual(clean[1], aux);
      assert.deepEqual(deepDenoise(aux, 256, { mode, strength: 100 }), aux);
      assert.ok(
        full.every((v, i) => Math.abs((v + x[i]) / 2 - clean[0][i]) < 0.001),
      );
      assert.throws(
        () => deepDenoise(x, 64, { mode, strength: 100 }),
        /100 Hz/,
      );
      assert.throws(
        () => deepDenoise(x.slice(0, 100), 100, { mode, strength: 100 }),
        /2 秒/,
      );
    },
  );
}
