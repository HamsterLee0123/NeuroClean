import test from "node:test";
import assert from "node:assert/strict";
import { changes, sharedScale } from "../scale.js";
import { cnn } from "../preservation.js";
import { mix } from "../model/mix.js";

test("window counts exclude changes outside the displayed half-open interval", () => {
  const raw = Float64Array.of(0, 2, 3, 4, 5);
  const out = Float64Array.of(9, 2, 3, 7, 1);
  assert.deepEqual(changes(raw, out, 1, 3), { count: 0, peak: 0, rms: 0 });
  assert.deepEqual(changes(raw, out, 2, 5), {
    count: 2,
    peak: 4,
    rms: Math.sqrt(25 / 3),
  });
  out[1] += 1e-8;
  assert.equal(changes(raw, out, 1, 3).count, 1);
});

test("shared display origin preserves a constant offset between otherwise identical traces", () => {
  const { centers, radius } = sharedScale(
    [
      [100, 101],
      [120, 121],
    ],
    true,
  );
  assert.deepEqual(centers, [110.5, 110.5]);
  assert.ok(radius >= 10.5);
  assert.deepEqual(
    sharedScale([[100], [95], [135]], true).centers,
    [115, 115, 115],
  );
  assert.deepEqual(sharedScale([[101], undefined], true).centers, [101, 0]);
});

test("the two weights produce distinct full-window T/F candidates without mutating input", () => {
  const x = Float64Array.from(
    { length: 800 },
    (_, i) => Math.sin(i * 0.41) + Math.cos(i * 0.15),
  );
  const before = x.slice();
  const rows = [undefined, mix.models].flatMap((models) =>
    ["T", "F"].map((k) => cnn(x, k, models)),
  );
  for (const [i, y] of rows.entries()) {
    assert.ok(changes(x, y).rms > 0);
    for (const other of rows.slice(0, i)) assert.ok(changes(y, other).rms > 0);
  }
  assert.deepEqual(x, before);
});
