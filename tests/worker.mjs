import test from "node:test";
import assert from "node:assert/strict";
import { tryWorker } from "../engine.js";

test("a failed follow-up channel releases the scanner for in-page fallback", async () => {
  const worker = {
    postMessage(index) {
      if (index === 1) throw new Error("channel copy failed");
    },
    terminate() {
      this.stopped = true;
    },
  };
  const pending = tryWorker(
    () => worker,
    0,
    new AbortController().signal,
    (_, send) => send(1),
  );
  worker.onmessage({ data: { ready: true } });
  worker.onmessage({ data: { progress: [] } });
  assert.equal(await pending, null);
  assert.ok(worker.stopped);
});

test("cancel drops late results and terminates processing", async () => {
  const controller = new AbortController();
  const worker = {
    terminate() {
      this.stopped = true;
    },
  };
  const pending = tryWorker(() => worker, {}, controller.signal, assert.fail);
  controller.abort();
  assert.equal(await pending, null);
  assert.ok(worker.stopped);
  assert.equal(worker.onmessage, null);
});
