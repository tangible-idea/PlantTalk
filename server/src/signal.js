// Supabase 의 식물 전기 신호(plant_signal_chunks, plant_signal_events)를 읽는다.
// 기기는 anon/publishable 키로 INSERT 만 할 수 있고(RLS), 읽기는 secret(service_role) 키로만 된다.
// 그래서 서버(Worker / Node)에서만 부르고, 대시보드는 /api/signal 로 받아 간다.

const CHUNK_COLUMNS = "id,device_id,started_at,sample_rate,samples,mean_mv,min_mv,max_mv,baseline_mv,noise_mv,leads_off";
const EVENT_COLUMNS = "id,device_id,started_at,duration_ms,peak_mv,baseline_mv,threshold_mv,sample_rate,pre_samples,samples";

// ?minutes=<최근 몇 분>&device=<기기 ID>
export function signalQuery(searchParams) {
  const minutes = Math.min(180, Math.max(1, Math.floor(Number(searchParams.get("minutes")) || 10)));
  const device = (searchParams.get("device") || "").trim().slice(0, 32) || null;
  return { minutes, device };
}

async function rest({ url, key, fetchImpl }, table, params) {
  const res = await fetchImpl(`${url.replace(/\/+$/, "")}/rest/v1/${table}?${params}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json" },
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 200);
    throw Object.assign(new Error(`Supabase HTTP ${res.status} ${detail}`), { status: 502 });
  }
  return res.json();
}

export async function fetchSignal({ url, key, minutes = 10, device = null, now = Date.now(), fetchImpl = fetch }) {
  if (!url || !key) throw Object.assign(new Error("SUPABASE_URL / SUPABASE_SECRET_KEY 가 설정되지 않았습니다"), { status: 503 });
  const since = new Date(now - minutes * 60000).toISOString();
  const ctx = { url, key, fetchImpl };

  const chunkParams = new URLSearchParams({ select: CHUNK_COLUMNS, order: "started_at.asc", limit: String(minutes * 6 + 6) });
  chunkParams.append("started_at", `gte.${since}`);
  // 최근 이벤트는 기간과 상관없이 20개 (목록용)
  const eventParams = new URLSearchParams({ select: EVENT_COLUMNS, order: "started_at.desc", limit: "20" });
  // 그래프가 비어 있을 때 "마지막으로 받은 때"를 알려 주기 위한 최신 묶음 1개
  const latestParams = new URLSearchParams({ select: "device_id,started_at", order: "started_at.desc", limit: "1" });
  for (const p of [chunkParams, eventParams, latestParams]) if (device) p.append("device_id", `eq.${device}`);

  const [chunks, events, latest] = await Promise.all([
    rest(ctx, "plant_signal_chunks", chunkParams),
    rest(ctx, "plant_signal_events", eventParams),
    rest(ctx, "plant_signal_chunks", latestParams),
  ]);
  return {
    minutes,
    latest: latest[0] ? { deviceId: latest[0].device_id, startedAt: latest[0].started_at } : null,
    chunks: chunks.map((c) => ({
      id: c.id, deviceId: c.device_id, startedAt: c.started_at, sampleRate: c.sample_rate, samples: c.samples,
      mean: c.mean_mv, min: c.min_mv, max: c.max_mv, baseline: c.baseline_mv, noise: c.noise_mv, leadsOff: c.leads_off,
    })),
    events: events.map((e) => ({
      id: e.id, deviceId: e.device_id, startedAt: e.started_at, durationMs: e.duration_ms, peak: e.peak_mv,
      baseline: e.baseline_mv, threshold: e.threshold_mv, sampleRate: e.sample_rate, preSamples: e.pre_samples, samples: e.samples,
    })),
  };
}
