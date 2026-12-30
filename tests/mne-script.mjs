import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { localScript } from "../mne-script.js";

const template = readFileSync(new URL("../mne-engine.py", import.meta.url), "utf8");

test("local MNE export keeps input as data and omits the browser adapter", () => {
  const values = { event: 'Stimulus/"$&"\\脑电\ntrial', lo: NaN, average: true };
  const script = localScript(template, values);
  const [, data] = script.match(/^CONFIG = json.loads\((.*)\)$/m);
  assert.deepEqual(JSON.parse(JSON.parse(data)), { ...values, lo: null });
  assert.match(script, /main\(CONFIG\)/);
  assert.doesNotMatch(script, /def execute|# Browser adapter/);
  assert.throws(() => localScript("<html>404</html>", values), /模板/);
});
