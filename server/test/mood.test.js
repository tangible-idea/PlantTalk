import { test } from "node:test";
import assert from "node:assert/strict";
import { createMoodTracker } from "../public/mood.js";

// 2026-12-19 실측 모양을 흉내 낸 10Hz 신호: 평소 1900mV ±50, 터치는 +600mV 몇 초, 전극 불안정은 2926 에 붙음
function run(segments) {
  const m = createMoodTracker();
  const moods = [];
  let t = 0, i = 0;
  for (const [kind, seconds] of segments) {
    for (let k = 0; k < seconds * 10; k++, i++, t += 100) {
      const wobble = ((i * 37) % 100) - 50;
      const v = kind === "touch" ? 2500 + wobble * 3 : kind === "rail" ? 2926 : 1900 + wobble;
      moods.push(m.push(v, t).mood);
    }
  }
  return moods;
}
const at = (moods, s) => moods[Math.round(s * 10)];

test("평소 흔들림은 calm 으로 둔다", () => {
  const moods = run([["calm", 60]]);
  assert.ok(moods.every((m) => m === "calm"));
});

test("잎을 만지면 touch, 놓으면 잠깐 after 뒤 calm", () => {
  const moods = run([["calm", 30], ["touch", 4], ["calm", 15]]);
  assert.equal(at(moods, 29), "calm");
  assert.equal(at(moods, 31), "touch");
  assert.equal(at(moods, 34.5), "touch");      // 놓은 직후 1.5초는 아직 touch
  assert.equal(at(moods, 37), "after");
  assert.equal(at(moods, 45), "calm");
});

test("ADC 끝에 오래 붙으면 startled, 기준선은 끌려가지 않는다", () => {
  const m = run([["calm", 30], ["rail", 6], ["calm", 10]]);
  assert.equal(at(m, 33), "startled");
  assert.equal(at(m, 35.9), "startled");
  assert.equal(at(m, 45.9), "calm");
});

test("자극이 끝나면 ended 로 알려 주고, 분명한 터치만 isClearTouch", async () => {
  const { createMoodTracker, isClearTouch } = await import("../public/mood.js");
  const m = createMoodTracker();
  const ends = [];
  let t = 0, i = 0;
  for (const [kind, sec] of [["calm", 30], ["touch", 3], ["calm", 10], ["rail", 6], ["calm", 10]]) {
    for (let k = 0; k < sec * 10; k++, i++, t += 100) {
      const w = ((i * 37) % 100) - 50;
      const r = m.push(kind === "touch" ? 2500 + w : kind === "rail" ? 2926 : 1900 + w, t);
      if (r.ended) ends.push(r.ended);
    }
  }
  assert.equal(ends.length, 2);
  assert.equal(ends[0].kind, "touch");
  assert.ok(isClearTouch(ends[0]));
  assert.equal(ends[1].kind, "startled");
  assert.ok(!isClearTouch(ends[1]));
});

test("평소 높이가 통째로 옮겨가면 잠깐 touch 였다가 새 평소(calm)로 받아들인다", async () => {
  const { createMoodTracker, isClearTouch } = await import("../public/mood.js");
  const m = createMoodTracker();
  const moods = [], ends = [];
  // 2026-12-20 실측처럼 1900 → 1250 으로 내려가서 그대로 머문다
  for (let i = 0, t = 0; i < 1200; i++, t += 100) {
    const w = ((i * 37) % 100) - 50;
    const r = m.push((i < 300 ? 1900 : 1250) + w, t);
    moods.push(r.mood);
    if (r.ended) ends.push(r.ended);
  }
  assert.equal(at(moods, 31), "touch");
  assert.ok(moods.slice(470).every((x) => x === "calm"), "47초 이후로는 계속 calm");
  assert.equal(ends.length, 1);
  assert.equal(ends[0].kind, "settled");
  assert.ok(!isClearTouch(ends[0]));
});

test("새 평소에서도 다시 만지면 touch 로 잡는다", () => {
  const m = createMoodTracker();
  const moods = [];
  for (let i = 0, t = 0; i < 1000; i++, t += 100) {
    const w = ((i * 37) % 100) - 50;
    const level = i < 300 ? 1900 : 1250;
    moods.push(m.push((i >= 800 && i < 830 ? level + 600 : level) + w, t).mood);
  }
  assert.equal(at(moods, 79), "calm");
  assert.equal(at(moods, 81), "touch");
});
