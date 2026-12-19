import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanChunks, cleanEvents, fetchSignal, signalQuery } from "../src/signal.js";

test("signalQuery 는 값을 범위 안으로 자른다", () => {
  assert.deepEqual(signalQuery(new URLSearchParams("minutes=999&device=plant-01")), { minutes: 180, device: "plant-01" });
  assert.deepEqual(signalQuery(new URLSearchParams("minutes=abc")), { minutes: 10, device: null });
});

test("fetchSignal 은 묶음, 이벤트, 최신 시각을 함께 돌려준다", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    calls.push({ u, init });
    if (u.pathname.endsWith("plant_signal_events")) {
      return Response.json([{ id: 9, device_id: "plant-01", started_at: "2026-12-18T00:05:00Z", duration_ms: 1500, peak_mv: -42.5,
        baseline_mv: 2100, threshold_mv: 30, sample_rate: 10, pre_samples: 30, samples: [1, 2] }]);
    }
    if (u.searchParams.get("limit") === "1") return Response.json([{ device_id: "plant-01", started_at: "2026-12-18T00:09:50Z" }]);
    return Response.json([{ id: 1, device_id: "plant-01", started_at: "2026-12-18T00:00:00Z", sample_rate: 10, samples: [2100],
      mean_mv: 2100, min_mv: 2090, max_mv: 2110, baseline_mv: 2099, noise_mv: 3.2, leads_off: 0.1 }]);
  };
  const now = Date.parse("2026-12-18T00:10:00Z");
  const r = await fetchSignal({ url: "https://x.supabase.co/", key: "k", minutes: 10, device: "plant-01", now, fetchImpl });
  assert.equal(r.chunks[0].leadsOff, 0.1);
  assert.equal(r.events[0].peak, -42.5);
  assert.equal(r.events[0].preSamples, 30);
  assert.equal(r.latest.startedAt, "2026-12-18T00:09:50Z");
  const chunkCall = calls.find((c) => c.u.pathname.endsWith("plant_signal_chunks") && c.u.searchParams.get("limit") !== "1");
  assert.equal(chunkCall.u.searchParams.get("started_at"), "gte.2026-12-18T00:00:00.000Z");
  assert.equal(chunkCall.u.searchParams.get("device_id"), "eq.plant-01");
  assert.equal(chunkCall.init.headers.apikey, "k");
  // 1000행 제한에 최신 구간이 잘리지 않도록 최신 순으로 받는다
  assert.equal(chunkCall.u.searchParams.get("order"), "started_at.desc");
});

test("fetchSignal 은 설정이 없으면 503, Supabase 오류는 502", async () => {
  await assert.rejects(fetchSignal({ url: "", key: "" }), (e) => e.status === 503);
  const fetchImpl = async () => new Response("nope", { status: 401 });
  await assert.rejects(fetchSignal({ url: "https://x", key: "k", fetchImpl }), (e) => e.status === 502);
});

const chunk = (startedAt, samples, leadsOff = 0) => ({ id: startedAt, deviceId: "p", startedAt, sampleRate: 10, samples, leadsOff, baseline: 2926, noise: 2 });

test("cleanChunks 는 ADC 끝에 붙은 묶음과 전극 떨어진 묶음을 버리고, 남은 값으로 통계를 다시 계산한다", () => {
  const out = cleanChunks([
    chunk("a", Array(10).fill(2926)),                       // 전부 끝에 붙음
    chunk("b", [2000, 2100, 2926, 2200, 2000, 2100, 2200, 2000, 2100, 2200]), // 10% 만 붙음 → 남김
    chunk("c", Array(10).fill(2000), 0.5),                  // 전극 떨어짐
    chunk("d", Array(10).fill(2300)),
  ]);
  assert.deepEqual(out.map((c) => c.startedAt), ["b", "d"]);
  assert.equal(out[0].samples[2], null);
  assert.equal(out[0].max, 2200);
  assert.equal(Math.round(out[0].mean), 2100);
  assert.equal(out[1].baseline, (out[0].mean + 2300) / 2);
});

test("cleanEvents 는 기준선이 끝에 붙었거나 1분 가까이 이어진 가짜 이벤트를 버린다", () => {
  const ev = (baseline, durationMs, samples = [2000, 2100]) => ({ baseline, durationMs, samples });
  const kept = cleanEvents([ev(2926, 5000), ev(2100, 62000), ev(2100, 5000, [2926, 2926, 2000]), ev(2100, 5000)]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].durationMs, 5000);
});
