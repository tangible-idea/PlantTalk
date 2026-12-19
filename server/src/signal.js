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

// ---- 걸러내기 (펌웨어는 그대로 두고 여기서 거른다. 원본은 Supabase 에 남는다)
// AD8232 출력이 ADC 끝(약 2926mV)에 붙은 값은 측정값이 아니다(전극이 뜨거나 범위를 벗어남).
export const RAIL_MV = 2900;
const MAX_CLIP_FRACTION = 0.2;   // 묶음에서 끝에 붙은 샘플이 이보다 많으면 묶음째 버린다
const MAX_LEADS_OFF = 0.3;       // 전극 떨어짐 신호 비율이 이보다 크면 버린다
const MAX_EVENT_MS = 55000;      // 펌웨어 문턱이 잡음에 묶여 1분 가까이 이어지는 가짜 이벤트
const BASELINE_CHUNKS = 6;       // 기준선 = 최근 6묶음(약 1분) 평균의 평균

const isClipped = (v) => v == null || v >= RAIL_MV;
const clipFraction = (samples) => (samples.length ? samples.filter(isClipped).length / samples.length : 1);

// 오래된 순 묶음을 받아 쓸 만한 것만 남기고, 끝에 붙은 샘플은 null 로 바꾸고 통계를 다시 계산한다.
export function cleanChunks(chunks) {
  const out = [];
  for (const c of chunks) {
    if (clipFraction(c.samples) > MAX_CLIP_FRACTION || c.leadsOff > MAX_LEADS_OFF) continue;
    const samples = c.samples.map((v) => (isClipped(v) ? null : v));
    const valid = samples.filter((v) => v != null);
    const mean = valid.reduce((a, b) => a + b, 0) / valid.length;
    const noise = Math.sqrt(valid.reduce((a, v) => a + (v - mean) ** 2, 0) / valid.length);
    out.push({ ...c, samples, mean, min: Math.min(...valid), max: Math.max(...valid), noise });
  }
  // 펌웨어 기준선은 끝에 붙은 값에 끌려가므로 걸러낸 평균으로 다시 만든다
  out.forEach((c, i) => {
    const recent = out.slice(Math.max(0, i - BASELINE_CHUNKS + 1), i + 1);
    c.baseline = recent.reduce((a, r) => a + r.mean, 0) / recent.length;
  });
  return out;
}

export function cleanEvents(events) {
  return events.filter((e) => e.baseline < RAIL_MV && e.durationMs < MAX_EVENT_MS && clipFraction(e.samples) <= MAX_CLIP_FRACTION);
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

  const chunkParams = new URLSearchParams({ select: CHUNK_COLUMNS, order: "started_at.desc", limit: String(minutes * 6 + 6) });
  chunkParams.append("started_at", `gte.${since}`);
  // Supabase 는 한 번에 1000행까지만 주므로 최신 순으로 받아 뒤집는다(오래된 쪽이 잘린다)
  // 최근 이벤트는 기간과 상관없이 넉넉히 받아 거른 뒤 20개 (목록용)
  const eventParams = new URLSearchParams({ select: EVENT_COLUMNS, order: "started_at.desc", limit: "200" });
  // 그래프가 비어 있을 때 "마지막으로 받은 때"를 알려 주기 위한 최신 묶음 1개
  const latestParams = new URLSearchParams({ select: "device_id,started_at", order: "started_at.desc", limit: "1" });
  for (const p of [chunkParams, eventParams, latestParams]) if (device) p.append("device_id", `eq.${device}`);

  const [chunks, events, latest] = await Promise.all([
    rest(ctx, "plant_signal_chunks", chunkParams),
    rest(ctx, "plant_signal_events", eventParams),
    rest(ctx, "plant_signal_chunks", latestParams),
  ]);
  const rawChunks = chunks.reverse().map((c) => ({
    id: c.id, deviceId: c.device_id, startedAt: c.started_at, sampleRate: c.sample_rate, samples: c.samples,
    mean: c.mean_mv, min: c.min_mv, max: c.max_mv, baseline: c.baseline_mv, noise: c.noise_mv, leadsOff: c.leads_off,
  }));
  const rawEvents = events.map((e) => ({
    id: e.id, deviceId: e.device_id, startedAt: e.started_at, durationMs: e.duration_ms, peak: e.peak_mv,
    baseline: e.baseline_mv, threshold: e.threshold_mv, sampleRate: e.sample_rate, preSamples: e.pre_samples, samples: e.samples,
  }));
  const cleaned = cleanChunks(rawChunks);
  const goodEvents = cleanEvents(rawEvents);
  return {
    minutes,
    filtered: { chunks: rawChunks.length - cleaned.length, totalChunks: rawChunks.length, events: rawEvents.length - goodEvents.length },
    latest: latest[0] ? { deviceId: latest[0].device_id, startedAt: latest[0].started_at } : null,
    chunks: cleaned,
    events: goodEvents.slice(0, 20),
  };
}
