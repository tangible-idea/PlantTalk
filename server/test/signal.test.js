import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchSignal, signalQuery } from "../src/signal.js";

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
      mean_mv: 2100, min_mv: 2090, max_mv: 2110, baseline_mv: 2099, noise_mv: 3.2, leads_off: 0.5 }]);
  };
  const now = Date.parse("2026-12-18T00:10:00Z");
  const r = await fetchSignal({ url: "https://x.supabase.co/", key: "k", minutes: 10, device: "plant-01", now, fetchImpl });
  assert.equal(r.chunks[0].leadsOff, 0.5);
  assert.equal(r.events[0].peak, -42.5);
  assert.equal(r.events[0].preSamples, 30);
  assert.equal(r.latest.startedAt, "2026-12-18T00:09:50Z");
  const chunkCall = calls.find((c) => c.u.pathname.endsWith("plant_signal_chunks") && c.u.searchParams.get("limit") !== "1");
  assert.equal(chunkCall.u.searchParams.get("started_at"), "gte.2026-12-18T00:00:00.000Z");
  assert.equal(chunkCall.u.searchParams.get("device_id"), "eq.plant-01");
  assert.equal(chunkCall.init.headers.apikey, "k");
});

test("fetchSignal 은 설정이 없으면 503, Supabase 오류는 502", async () => {
  await assert.rejects(fetchSignal({ url: "", key: "" }), (e) => e.status === 503);
  const fetchImpl = async () => new Response("nope", { status: 401 });
  await assert.rejects(fetchSignal({ url: "https://x", key: "k", fetchImpl }), (e) => e.status === 502);
});
