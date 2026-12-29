import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startBleReceiver } from "./ble.js";
import { planReplies } from "./brain.js";
import { createHub } from "./hub.js";
import { fetchSignal, signalQuery } from "./signal.js";
import { createDiscordMessenger } from "./messengers/discord.js";
import { createHolidays } from "./holidays.js";
import { createKma } from "./kma.js";
import { startMorningGreeting } from "./morning.js";
import { createReadings, sanitizePlant, validPlantId } from "./readings.js";
import { createStore } from "./store.js";
import { createTools } from "./tools.js";
import { createWeather } from "./weather.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const DEVICE_TOKEN = process.env.DEVICE_TOKEN || "";
// ADMIN_OPEN=1 이면 관리자 토큰을 확인하지 않는다 (Worker 의 ADMIN_OPEN 과 같음)
const ADMIN_TOKEN = process.env.ADMIN_OPEN === "1" ? "" : process.env.ADMIN_TOKEN || "";
const OWNER = process.env.OWNER_NAME || "주인";
const BLE_ENABLED = process.env.BLE_ENABLED === "1";

const store = createStore();

// 위치는 .env 의 WEATHER_LAT/LON, 없으면 서버 공인 IP 로 찾는다. WEATHER_ENABLED=0 이면 끈다.
const weather =
  process.env.WEATHER_ENABLED === "0"
    ? null
    : createWeather({
        place: process.env.WEATHER_PLACE || "",
        lat: process.env.WEATHER_LAT ? Number(process.env.WEATHER_LAT) : undefined,
        lon: process.env.WEATHER_LON ? Number(process.env.WEATHER_LON) : undefined,
      });
// 기상청 단기예보는 공공데이터포털 키가 있을 때만
const kma = weather && process.env.KMA_SERVICE_KEY ? createKma({ serviceKey: process.env.KMA_SERVICE_KEY }) : null;
const holidays = process.env.HOLIDAYS_ENABLED === "0" ? null : createHolidays({ country: process.env.HOLIDAY_COUNTRY || "KR" });

// Claude 에 넘기는 바깥 맥락 (날씨·대기질, 단기예보, 날짜·공휴일)
const outdoorContext = () =>
  [weather?.describe(), kma?.describe(), holidays?.describe()].filter(Boolean).join("\n\n") || null;

const messengers = [];
if (process.env.DISCORD_BOT_TOKEN && process.env.DISCORD_CHANNEL_ID && process.env.DISCORD_WEBHOOK_URL) {
  messengers.push(
    createDiscordMessenger({
      token: process.env.DISCORD_BOT_TOKEN,
      channelId: process.env.DISCORD_CHANNEL_ID,
      webhookUrl: process.env.DISCORD_WEBHOOK_URL,
    }),
  );
}
const tools = createTools({
  store,
  location: () => (weather ? { ...weather.location(), place: weather.current()?.place } : null),
  country: process.env.HOLIDAY_COUNTRY || "KR",
});
const hub = createHub({ store, planReplies, messengers, context: outdoorContext, tools });

function bearer(req) {
  return (req.get("authorization") || "").replace(/^Bearer\s+/i, "");
}

function requireAdmin(req, res, next) {
  if (ADMIN_TOKEN && bearer(req) !== ADMIN_TOKEN) return res.status(401).json({ error: "admin token required" });
  next();
}

function requireDevice(req, res, next) {
  if (DEVICE_TOKEN && bearer(req) !== DEVICE_TOKEN) return res.status(401).json({ error: "invalid device token" });
  next();
}

const { ingestReading, deviceReading, plantsView } = createReadings({ store, hub, owner: OWNER });

const app = express();
app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(here, "..", "public")));

app.get("/api/config", (req, res) => {
  res.json({ adminRequired: Boolean(ADMIN_TOKEN), owner: OWNER, messengers: messengers.map((m) => m.name) });
});

// 펌웨어가 깨어날 때마다 호출한다.
app.post("/api/readings", requireDevice, (req, res) => {
  const result = deviceReading(req.body);
  if (result.error) return res.status(400).json(result);
  res.json(result);
});

app.get("/api/plants", (req, res) => {
  res.json(plantsView());
});

app.put("/api/plants/:id", requireAdmin, (req, res) => {
  const id = req.params.id.toLowerCase();
  if (!validPlantId(id)) return res.status(400).json({ error: "id 는 영문 소문자/숫자/- 만 가능" });
  const plant = sanitizePlant(id, req.body);
  if (!plant) return res.status(400).json({ error: "name is required" });
  res.json(store.upsertPlant(plant));
});

app.delete("/api/plants/:id", requireAdmin, (req, res) => {
  store.deletePlant(req.params.id);
  res.status(204).end();
});

// 하드웨어 없이 센서 값을 넣어볼 때 쓴다.
app.post("/api/plants/:id/simulate", requireAdmin, (req, res) => {
  const plant = store.plant(req.params.id);
  if (!plant) return res.status(404).json({ error: "plant not found" });
  const result = ingestReading(plant, { ...req.body, wakeReason: "simulate" });
  if (result.error) return res.status(400).json(result);
  res.json(result);
});

app.get("/api/outdoor", (req, res) => {
  res.json({ weather: weather?.current() ?? null, forecast: kma?.current() ?? null, calendar: holidays?.info() ?? null });
});

// 식물 전기 신호(Supabase plant_signal_*). .env 의 SUPABASE_URL, SUPABASE_SECRET_KEY 로 읽는다.
app.get("/api/signal", requireAdmin, async (req, res) => {
  try {
    const query = signalQuery(new URL(req.url, "http://local").searchParams);
    res.json(await fetchSignal({ url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SECRET_KEY, ...query }));
  } catch (err) {
    res.status(err.status || 502).json({ error: err.message });
  }
});

app.get("/api/chat", (req, res) => {
  res.json({ messages: store.chat(Number(req.query.after) || 0), typing: hub.busy() });
});

app.post("/api/chat", requireAdmin, (req, res) => {
  const text = String(req.body.text ?? "").trim().slice(0, 1000);
  if (!text) return res.status(400).json({ error: "text is required" });
  hub.ownerMessage({ author: OWNER, text, source: "web" });
  res.status(202).json({ ok: true });
});

await hub.start();
await weather?.start();
await Promise.all([kma?.start(weather.location()), holidays?.start()]);
if (weather && !kma) console.log("[kma] KMA_SERVICE_KEY 가 없어 기상청 단기예보는 끕니다.");
if (process.env.MORNING_GREETING !== "0") startMorningGreeting({ store, onMorning: () => hub.morning() });
if (BLE_ENABLED) {
  await startBleReceiver({
    onReading(body) {
      const result = deviceReading(body);
      if (result.error) console.warn(`[ble] ${body.deviceId}: ${result.error}`);
    },
  });
}
app.listen(PORT, () => {
  console.log(`PlantTalk server on http://localhost:${PORT}`);
  if (!DEVICE_TOKEN) console.warn("DEVICE_TOKEN 이 비어 있어 아무 기기나 측정값을 보낼 수 있습니다.");
  if (messengers.length === 0) console.log("Discord 설정이 없어 웹 대시보드 채팅만 사용합니다.");
});
