import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mix } from "../model/mix.js";
import { curves } from "../model/mix-curves.js";
import { real } from "../model/real.js";
import { predict, deepDenoise } from "../preservation.js";

const read = (name) =>
  readFileSync(new URL("../research/" + name, import.meta.url), "utf8");
const run = JSON.parse(read("mix-training.json"));
const rows = read("mix-controls.jsonl").trim().split("\n").map(JSON.parse);
for (const mode of ["T", "F"]) {
  test(
    "Mix-" +
      mode +
      " matches selected PyTorch checkpoint without changing the default",
    () => {
      const x = Float64Array.from(
        { length: 200 },
        (_, i) => (i - 99.5) / Math.sqrt((200 ** 2 - 1) / 12),
      );
      const y = predict(x, mode, [], mix.models);
      assert.equal(
        mix.models[mode].epoch,
        run[mode].validationMSE.indexOf(Math.min(...run[mode].validationMSE)) +
          1,
      );
      assert.ok(y.every((v, i) => Math.abs(v - run[mode].probe[i]) < 2e-6));
      const opts = { mode, strength: 100 };
      const original = deepDenoise(x, 100, opts);
      assert.deepEqual(original, deepDenoise(x, 100, opts, real.models));
      assert.notDeepEqual(original, deepDenoise(x, 100, opts, mix.models));
    },
  );
}
for (const kind of ["EOG", "EMG"]) {
  test(
    kind +
      " benchmark stays paired, matched levels are attainable, oracle makes no outside edits",
    () => {
      const cases = rows.filter(
        (r) => r.kind === kind && r.snr === 0 && r.n === 128,
      );
      const full = cases.find((r) => !r.local);
      const local = cases.find((r) => r.local);
      assert.equal(local.methods["Oracle-Mix-F"].outsideRms, 0);
      assert.ok(local.methods["Mix-F"].outsideRms > 0);
      assert.deepEqual(curves[kind], full.curves);
      for (const [key, { sweep, matched }] of Object.entries(full.curves)) {
        assert.deepEqual(
          sweep.map((p) => p[0]),
          [0, 0.25, 0.5, 0.75, 1],
        );
        assert.ok(Math.abs(sweep[4][3] - full.methods[key].rrmse) < 1e-5);
        assert.ok(
          matched.every(
            ([t, r], i) =>
              t > 0 && t <= 1 && Math.abs(r - (0.9 - 0.1 * i)) < 1e-5,
          ),
        );
      }
    },
  );
}

test("full PURSUE study retains the same stimulus groups for every reconstruction", () => {
  const records = read("mix-erp.jsonl").trim().split("\n").map(JSON.parse);
  assert.deepEqual(
    records.map((r) => r.subject),
    ["1005", "1006", "1007"],
  );
  for (const { metrics } of records) {
    for (const { codeGroups } of Object.values(metrics)) {
      assert.deepEqual(
        Object.values(codeGroups).map((g) => g.n),
        [86, 80, 84, 80],
      );
      for (const { meanUV, minMs, minMs30 } of Object.values(codeGroups)) {
        assert.ok(Number.isFinite(meanUV));
        assert.ok([minMs, minMs30].every((t) => t >= 140 && t <= 200));
      }
    }
  }
});
