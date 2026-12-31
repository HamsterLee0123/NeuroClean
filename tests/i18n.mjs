import test from "node:test";
import assert from "node:assert/strict";
import { translate } from "../i18n.js";

test("translate full labels without changing identifiers or units", () => {
  assert.equal(translate(" RESP（呼吸） "), " RESP (breathing) ");
  assert.equal(translate("Fc5 · RESP · 1.37e+3 μV²/Hz"), "Fc5 · RESP · 1.37e+3 μV²/Hz");
  assert.equal(translate("0 dB · 输入峰值 1.37e+3 μV²/Hz"), "0 dB · Input peak 1.37e+3 μV²/Hz");
});

test("dynamic counts stay intact even when they end with a channel preset", () => {
  assert.equal(translate("64 路建议复核 · 1 个事件"), "64 channels to review · 1 event");
  assert.equal(translate("128 路建议复核 · 11 个事件"), "128 channels to review · 11 events");
  assert.equal(translate("4 路"), "4 channels");
});
