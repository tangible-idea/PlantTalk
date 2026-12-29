// 집 하나 = Durable Object 하나. 식물, 측정값, 채팅, 날씨 캐시를 이 안에 저장하고,
// Claude 호출 순서(hub 의 큐)와 아침 인사 알람도 여기서 처리한다.
// 서버(src/index.js)와 같은 모듈(store-core, hub, brain, readings, weather...)을 그대로 쓴다.
import { DurableObject } from "cloudflare:workers";
import { createPlanner, llmFromEnv } from "../src/brain.js";
import { createHub } from "../src/hub.js";
import { dayInfo, describeDay, fetchHolidays } from "../src/holidays.js";
import { describeForecast, fetchForecast, toGrid } from "../src/kma.js";
import { dateKey, nextMorning } from "../src/morning.js";
import { fetchSignal, signalQuery } from "../src/signal.js";
import { judgeTouch, touchedPlant } from "../src/touch.js";
import { createReadings, sanitizePlant, validPlantId } from "../src/readings.js";
import { createStoreFromData } from "../src/store-core.js";
import { createTools } from "../src/tools.js";
import { describeWeather, fetchWeather } from "../src/weather.js";
import seedPlants from "../plants.example.json";
import { createDiscordWebhook } from "./discord-webhook.js";

const PARTS = ["plants", "chat", "unknownDevices", "meta"];
const FALLBACK_LOCATION = { place: "서울", lat: 37.5665, lon: 126.978 };
const REFRESH = { weather: 30 * 60 * 1000, forecast: 60 * 60 * 1000, holidays: 24 * 3600 * 1000 };
// 날씨 API 가 실패했을 때 바로 다시 부르지 않는다
const RETRY_MS = 5 * 60 * 1000;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

// 시간대의 UTC 와의 차이(분). Worker 는 UTC 로 돌기 때문에 "현지 시각" 계산에 쓴다.
function offsetMinutes(timeZone, date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(date).map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return Math.round((asUtc - date.getTime()) / 60000);
}

export class PlantHome extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.owner = env.OWNER_NAME || "주인";
    this.timeZone = env.TIMEZONE || "Asia/Seoul";
    ctx.blockConcurrencyWhile(() => this.load());
  }

  async load() {
    const storage = this.ctx.storage;
    const saved = await storage.get([...PARTS]);
    const readings = Object.fromEntries([...(await storage.list({ prefix: "readings:" }))].map(([k, v]) => [k.slice(9), v]));
    const db = {
      plants: saved.get("plants") ?? seedPlants,
      chat: saved.get("chat") ?? [],
      unknownDevices: saved.get("unknownDevices") ?? {},
      meta: saved.get("meta") ?? {},
      readings,
    };
    // 바뀐 부분만 쓴다. put 은 기다리지 않아도 응답 전에 저장된다(Durable Object 출력 게이트).
    const save = (part, plantId) => {
      if (part === "readings") {
        const list = db.readings[plantId];
        if (list) storage.put(`readings:${plantId}`, list);
        else storage.delete(`readings:${plantId}`);
      } else {
        storage.put(part, db[part]);
      }
    };
    this.store = createStoreFromData(db, save);
    if (!saved.has("plants")) save("plants");

    const env = this.env;
    const messengers = env.DISCORD_WEBHOOK_URL ? [createDiscordWebhook(env.DISCORD_WEBHOOK_URL)] : [];
    const planReplies = createPlanner({
      // POE_API_KEY 가 있으면 Poe, 없으면 ANTHROPIC_API_KEY 로 Claude 를 부른다
      ...llmFromEnv({ ...env, ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY ?? "" }),
      language: env.CHAT_LANGUAGE || undefined,
      owner: this.owner,
      timeZone: this.timeZone,
    });
    this.messengers = messengers;
    const tools = createTools({
      store: this.store,
      location: () => this.location(),
      timeZone: this.timeZone,
      country: env.HOLIDAY_COUNTRY || "KR",
    });
    this.hub = createHub({ store: this.store, planReplies, messengers, context: () => this.describeOutdoor(), tools });
    // 센서 이벤트로 시작한 Claude 호출도 응답 뒤까지 이어지도록 waitUntil 에 건다
    const hub = { sensorEvents: (plant, events) => this.ctx.waitUntil(this.hub.sensorEvents(plant, events)) };
    this.readings = createReadings({ store: this.store, hub, owner: this.owner });
    await this.scheduleMorning();
  }

  // 현지 시각을 UTC 필드에 담은 Date. morning.js / holidays.js 가 "로컬 시각" 으로 읽는다.
  localNow(now = new Date()) {
    return new Date(now.getTime() + offsetMinutes(this.timeZone, now) * 60000);
  }

  // ---- 아침 인사 (Durable Object 알람)
  async scheduleMorning() {
    if (this.env.MORNING_GREETING === "0") return this.ctx.storage.deleteAlarm();
    if (await this.ctx.storage.getAlarm()) return;
    const now = new Date();
    const local = nextMorning(this.localNow(now), this.store.lastMorning());
    await this.ctx.storage.setAlarm(local.getTime() - offsetMinutes(this.timeZone, now) * 60000);
  }

  async alarm() {
    const today = dateKey(this.localNow());
    if (this.store.lastMorning() !== today) {
      this.store.setLastMorning(today);
      await this.refreshOutdoor().catch(() => {});
      await this.hub.morning();
    }
    await this.scheduleMorning();
  }

  // ---- 바깥 날씨, 단기예보, 공휴일. 오래되면 다시 받아 meta 에 저장한다.
  location() {
    const e = this.env;
    if (e.WEATHER_LAT && e.WEATHER_LON) return { place: e.WEATHER_PLACE || "우리 동네", lat: Number(e.WEATHER_LAT), lon: Number(e.WEATHER_LON) };
    const seen = this.store.meta("location");
    return seen ? { ...seen, place: e.WEATHER_PLACE || seen.place } : { ...FALLBACK_LOCATION, place: e.WEATHER_PLACE || FALLBACK_LOCATION.place };
  }

  // 위치를 정하지 않았으면 대시보드를 처음 연 곳(Cloudflare 가 알려 주는 도시)을 쓴다.
  noteLocation(request) {
    if (this.store.meta("location")) return;
    const lat = Number(request.headers.get("x-planttalk-lat"));
    const lon = Number(request.headers.get("x-planttalk-lon"));
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) return;
    const city = request.headers.get("x-planttalk-city");
    this.store.setMeta("location", { lat, lon, place: city ? decodeURIComponent(city) : "현재 위치" });
  }

  outdoor() {
    return this.store.meta("outdoor") ?? {};
  }

  refreshOutdoor() {
    this.refreshing ??= this.doRefreshOutdoor().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  async doRefreshOutdoor() {
    const env = this.env;
    const o = { ...this.outdoor() };
    const now = Date.now();
    const { lat, lon, place } = this.location();
    const where = `${place}@${lat},${lon}`;
    // 오래됐거나(위치가 바뀌었거나) 최근에 실패하지 않았을 때만 다시 받는다
    const stale = (key, changed = false) =>
      (changed || now - (o[`${key}At`] ?? 0) > REFRESH[key]) && now - (o[`${key}TriedAt`] ?? 0) > RETRY_MS;
    const jobs = [];
    if (env.WEATHER_ENABLED !== "0" && stale("weather", o.weatherPlace !== where)) {
      o.weatherTriedAt = now;
      jobs.push(fetchWeather({ lat, lon, place, timezone: this.timeZone, previousAir: o.weather?.air ?? null })
        .then((w) => Object.assign(o, { weather: w, weatherAt: now, weatherPlace: where }))
        .catch((err) => console.warn(`[weather] ${err.message}`)));
    }
    if (env.WEATHER_ENABLED !== "0" && env.KMA_SERVICE_KEY && stale("forecast")) {
      o.forecastTriedAt = now;
      jobs.push(fetchForecast({ serviceKey: env.KMA_SERVICE_KEY, grid: toGrid(lat, lon) })
        .then((f) => Object.assign(o, { forecast: f, forecastAt: now }))
        .catch((err) => console.warn(`[kma] ${err.message}`)));
    }
    if (env.HOLIDAYS_ENABLED !== "0" && stale("holidays")) {
      o.holidaysTriedAt = now;
      jobs.push(fetchHolidays({ country: env.HOLIDAY_COUNTRY || "KR", year: this.localNow().getUTCFullYear() })
        .then((h) => Object.assign(o, { holidays: h, holidaysAt: now }))
        .catch((err) => console.warn(`[holidays] ${err.message}`)));
    }
    if (!jobs.length) return;
    await Promise.all(jobs);
    this.store.setMeta("outdoor", o);
  }

  outdoorView() {
    const o = this.outdoor();
    return {
      weather: o.weather ?? null,
      forecast: this.env.KMA_SERVICE_KEY ? (o.forecast ?? null) : null,
      calendar: o.holidays ? dayInfo(this.localNow(), o.holidays) : null,
    };
  }

  describeOutdoor() {
    const { weather, forecast } = this.outdoorView();
    const o = this.outdoor();
    return [weather ? describeWeather(weather) : null, describeForecast(forecast), o.holidays ? describeDay(dayInfo(this.localNow(), o.holidays)) : null]
      .filter(Boolean)
      .join("\n\n") || null;
  }

  // ---- HTTP
  async fetch(request) {
    this.noteLocation(request);
    // 날씨가 오래됐으면 응답과 상관없이 새로 받아 둔다 (식물 대사에 쓰임)
    this.ctx.waitUntil(this.refreshOutdoor().catch(() => {}));
    try {
      return await this.route(request);
    } catch (err) {
      console.error(err);
      return json({ error: err.message }, 500);
    }
  }

  auth(request, secret, name) {
    // ADMIN_OPEN=1 이면 관리자 기능(대화 보내기, 식물 수정, 심전도 보기)을 토큰 없이 연다. 기기 토큰은 그대로 확인한다.
    if (name === "ADMIN_TOKEN" && this.env.ADMIN_OPEN === "1") return null;
    if (!secret) return json({ error: `${name} 가 설정되지 않았습니다. wrangler secret put ${name} 로 넣으세요.` }, 503);
    const token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    if (token !== secret) return json({ error: name === "ADMIN_TOKEN" ? "admin token required" : "invalid device token" }, 401);
    return null;
  }

  // ---- 실시간 식물 신호 (WebSocket)
  // 기기(firmware-ecg)는 ?role=device 로 붙어 10Hz 값을 보내고, 대시보드는 viewer 로 붙어 그대로 받는다.
  // 기기는 보는 사람이 있을 때만 보내도록 {"viewers":N} 을 알려 준다. Hibernation API 라 조용할 때는 비용이 거의 없다.
  live(request, url) {
    if ((request.headers.get("upgrade") || "").toLowerCase() !== "websocket") return json({ error: "WebSocket 으로 연결하세요" }, 426);
    const role = url.searchParams.get("role") === "device" ? "device" : "viewer";
    if (role === "device") {
      const denied = this.auth(request, this.env.DEVICE_TOKEN, "DEVICE_TOKEN");
      if (denied) return denied;
    } else if (this.env.ADMIN_OPEN !== "1") {
      // 브라우저 WebSocket 은 헤더를 못 넣어서 ?token= 으로 받는다
      if (!this.env.ADMIN_TOKEN || url.searchParams.get("token") !== this.env.ADMIN_TOKEN) return json({ error: "admin token required" }, 401);
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({ role, device: (url.searchParams.get("device") || "").slice(0, 32) || null });
    this.announceLive();
    return new Response(null, { status: 101, webSocket: client });
  }

  liveSockets(tag, except) {
    return this.ctx.getWebSockets(tag).filter((ws) => ws !== except && ws.readyState === WebSocket.OPEN);
  }

  announceLive(except) {
    const viewers = this.liveSockets("viewer", except);
    const devices = this.liveSockets("device", except);
    const toDevice = JSON.stringify({ viewers: viewers.length });
    for (const ws of devices) try { ws.send(toDevice); } catch {}
    const status = JSON.stringify({ type: "status", device: devices[0]?.deserializeAttachment()?.device ?? null, online: devices.length > 0 });
    for (const ws of viewers) try { ws.send(status); } catch {}
  }

  webSocketMessage(ws, message) {
    const { role, device } = ws.deserializeAttachment() ?? {};
    if (role !== "device" || typeof message !== "string" || message.length > 4096) return;
    let data;
    try { data = JSON.parse(message); } catch { return; }
    if (data?.type === "touch") return this.onTouch(device, data);
    if (data?.type !== "s" || !Array.isArray(data.v)) return;
    const out = JSON.stringify({ type: "s", device, t: Number(data.t) || Date.now(), hz: Number(data.hz) || 10, v: data.v.slice(0, 200).map(Number) });
    for (const v of this.liveSockets("viewer")) try { v.send(out); } catch {}
  }

  // 잎 신호가 크게 변했다: 조용하던 중이었고 먼저 말 건 지 오래됐으면 그 식물이 대화를 꺼낸다 (간격은 touch.js)
  async onTouch(device, report) {
    const storage = this.ctx.storage;
    const touch = judgeTouch(report, await storage.get("lastTouchAt"), await storage.get("lastTouchSpokeAt"));
    if (!touch) return;
    await storage.put("lastTouchAt", touch.at);
    const plant = touchedPlant(this.store, this.env.SIGNAL_PLANT, device);
    console.log(`[touch] ${device} -> ${touch.speak && plant ? `${plant.id} 말 걸기` : "조용히"}`);
    if (!touch.speak || !plant) return;
    await storage.put("lastTouchSpokeAt", touch.at);
    // 아무도 대시보드를 안 열었으면 날씨가 오래됐을 수 있다
    await this.refreshOutdoor().catch(() => {});
    await this.hub.touched(plant);
  }

  webSocketClose(ws) {
    try { ws.close(); } catch {}
    this.announceLive(ws);
  }

  webSocketError(ws) {
    this.announceLive(ws);
  }

  async body(request) {
    const text = await request.text();
    if (text.length > 32 * 1024) throw new Error("body too large");
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      return {};
    }
  }

  async route(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const admin = () => this.auth(request, this.env.ADMIN_TOKEN, "ADMIN_TOKEN");
    const plantPath = path.match(/^\/api\/plants\/([^/]+)(\/simulate)?$/);

    if (method === "GET" && path === "/api/config") {
      return json({ adminRequired: this.env.ADMIN_OPEN !== "1", owner: this.owner, messengers: this.messengers.map((m) => m.name) });
    }
    if (method === "GET" && path === "/api/plants") return json(this.readings.plantsView());
    if (method === "GET" && path === "/api/chat") {
      return json({ messages: this.store.chat(Number(url.searchParams.get("after")) || 0), typing: this.hub.busy() });
    }
    if (method === "GET" && path === "/api/outdoor") {
      if (!this.outdoor().weather) await this.refreshOutdoor().catch(() => {});
      return json(this.outdoorView());
    }

    if (path === "/api/live") return this.live(request, url);

    // 식물 전기 신호(Supabase plant_signal_*). 관리자 기능과 같이 ADMIN_OPEN 이면 토큰 없이 연다.
    if (method === "GET" && path === "/api/signal") {
      const denied = admin();
      if (denied) return denied;
      try {
        return json(await fetchSignal({ url: this.env.SUPABASE_URL, key: this.env.SUPABASE_SECRET_KEY, ...signalQuery(url.searchParams) }));
      } catch (err) {
        return json({ error: err.message }, err.status || 502);
      }
    }

    // 펌웨어가 깨어날 때마다 호출한다.
    if (method === "POST" && path === "/api/readings") {
      const denied = this.auth(request, this.env.DEVICE_TOKEN, "DEVICE_TOKEN");
      if (denied) return denied;
      const result = this.readings.deviceReading(await this.body(request));
      return json(result, result.error ? 400 : 200);
    }

    if (method === "POST" && path === "/api/chat") {
      const denied = admin();
      if (denied) return denied;
      const text = String((await this.body(request)).text ?? "").trim().slice(0, 1000);
      if (!text) return json({ error: "text is required" }, 400);
      // 답장(Claude 호출)은 응답 뒤에도 이어서 처리한다
      this.ctx.waitUntil(this.hub.ownerMessage({ author: this.owner, text, source: "web" }));
      return json({ ok: true }, 202);
    }

    if (plantPath) {
      const denied = admin();
      if (denied) return denied;
      const id = decodeURIComponent(plantPath[1]).toLowerCase();
      if (plantPath[2] && method === "POST") {
        const plant = this.store.plant(id);
        if (!plant) return json({ error: "plant not found" }, 404);
        const result = this.readings.ingestReading(plant, { ...(await this.body(request)), wakeReason: "simulate" });
        return json(result, result.error ? 400 : 200);
      }
      if (!plantPath[2] && method === "PUT") {
        if (!validPlantId(id)) return json({ error: "id 는 영문 소문자/숫자/- 만 가능" }, 400);
        const plant = sanitizePlant(id, await this.body(request));
        if (!plant) return json({ error: "name is required" }, 400);
        return json(this.store.upsertPlant(plant));
      }
      if (!plantPath[2] && method === "DELETE") {
        this.store.deletePlant(id);
        return new Response(null, { status: 204 });
      }
    }
    return json({ error: "not found" }, 404);
  }
}
