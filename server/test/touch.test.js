import { test } from "node:test";
import assert from "node:assert/strict";
import { judgeTouch, touchedPlant, SPEAK_GAP_MS, TOUCH_QUIET_MS } from "../src/touch.js";

const now = Date.parse("2026-12-19T09:00:00Z");
const report = (t = now - 2000) => ({ type: "touch", t, ms: 3400, peak: 931 });

test("처음 만지거나 10분 넘게 조용했으면 말을 건다", () => {
  assert.equal(judgeTouch(report(), 0, 0, now).speak, true);
  assert.equal(judgeTouch(report(), now - TOUCH_QUIET_MS - 5000, 0, now).speak, true);
});

test("10분 안에 또 만지면 시각만 갱신하고 말은 안 건다", () => {
  const r = judgeTouch(report(), now - 5 * 60000, 0, now);
  assert.equal(r.speak, false);
  assert.equal(r.at, now - 2000);
});

test("먼저 말을 건 지 4시간이 안 됐으면 조용히 있는다", () => {
  const quiet = now - TOUCH_QUIET_MS - 5000;
  assert.equal(judgeTouch(report(), quiet, now - SPEAK_GAP_MS + 60000, now).speak, false);
  assert.equal(judgeTouch(report(), quiet, now - SPEAK_GAP_MS - 60000, now).speak, true);
});

test("늦게 온 보고나 이상한 값은 무시한다", () => {
  assert.equal(judgeTouch(report(now - 10 * 60000), 0, 0, now), null);
  assert.equal(judgeTouch({ type: "touch" }, 0, 0, now), null);
});

test("touchedPlant: SIGNAL_PLANT > 기기 id > 첫 식물", () => {
  const plants = [{ id: "basil" }, { id: "moni" }];
  const store = { plant: (id) => plants.find((p) => p.id === id), plants: () => plants };
  assert.equal(touchedPlant(store, "moni", "ecg-01").id, "moni");
  assert.equal(touchedPlant(store, "", "basil").id, "basil");
  assert.equal(touchedPlant(store, undefined, "ecg-01").id, "basil");
});
