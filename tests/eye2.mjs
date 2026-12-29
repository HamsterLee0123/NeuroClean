import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { temporalScores, propose, decide } from "../eye2.js";
import { eye2 } from "../model/eye2b.js";
import { study } from "../model/eye2-study.js";

const probe = Array.from({ length: 4 }, (_, c) =>
  Float64Array.from(
    { length: 800 },
    (_, i) => Math.sin(i * (0.07 + c * 0.02)) + Math.cos(i * 0.31),
  ),
);
test("TCN matches PyTorch Conv1d, pooling and both sigmoid heads including boundaries", () => {
  const expected = [
    [0.32715322935, 0.64559624377, 0.56446865125, 0.06536358965],
    [0.05865163597, 0.03376969122, 0.0237218079, 0.01892925875],
  ];
  temporalScores(probe, eye2).forEach((row, c) => {
    assert.equal(row.length, 32);
    [0, 4, 17, 31].forEach((i, j) =>
      assert.ok(Math.abs(row[i] - expected[c][j]) < 1e-8),
    );
  });
});
test("missing reference and muscle conflicts veto even forced eye detections", () => {
  for (const [ref, limits] of [
    [new Float64Array(800), [0, 1]],
    [probe[3], [0, 0]],
  ]) {
    const proposal = propose([...probe.slice(0, 3), ref], { ...eye2, limits });
    assert.ok(proposal.blocks.every((b) => !b.trials.length));
    assert.ok(decide(proposal, eye2.policy).residual.every((v) => v === 0));
  }
});
test("guard takes first adequate dose and leaves mask exterior unchanged", () => {
  const p = propose([probe[0], probe[1], probe[2], probe[0]], {
    ...eye2,
    limits: [0.5, 1],
  });
  assert.ok(p.blocks.some((b) => b.active.includes(true)));
  assert.ok(p.blocks.some((b) => b.active.includes(false)));
  const result = decide(p, { minR: 0, maxRisk: Infinity, minGain: -Infinity });
  assert.ok(result.logs.some((l) => l.strength === 0.25));
  assert.ok(result.residual.some((v) => v !== 0));
  result.residual.forEach((v, i) => {
    if (!p.blocks[Math.floor(i / 200)].active[Math.floor((i % 200) / 25)])
      assert.equal(v, 0);
  });
  assert.ok(
    decide(p, { ...eye2.policy, minGain: 2 }).residual.every((v) => v === 0),
  );
});
test("locked cohorts are disjoint, browser curves include all five people and no-ops", () => {
  const ids = new Set();
  for (const [round, folder] of [
    ["A", ""],
    ["B", "aligned/"],
  ]) {
    const read = (name) =>
      JSON.parse(readFileSync("research/eye2/" + folder + name + ".json"));
    const human = read("human");
    for (const rows of [human, read("sleep").subjects]) {
      assert.equal(rows.length, 5);
      for (const { subject } of rows) {
        assert.ok(!ids.has(subject));
        ids.add(subject);
      }
    }
    for (const [k, curve] of Object.entries(study[round].human)) {
      assert.equal(curve.length, 21);
      assert.deepEqual(curve[0], [1, 0]);
      curve.forEach((pt, i) =>
        pt.forEach((v, j) =>
          assert.ok(
            Math.abs(
              v - human.reduce((sum, h) => sum + h.curves[k][i][j + 1], 0) / 5,
            ) < 1e-7,
          ),
        ),
      );
    }
  }
});
