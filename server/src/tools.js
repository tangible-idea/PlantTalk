// 식물이 대화 중에 스스로 찾아 쓰는 도구. 모두 API 키가 필요 없다.
// 프롬프트에 늘 들어가는 바깥 맥락(오늘·내일 날씨 등)으로 답할 수 없을 때 Claude 가 골라 부른다.
import { fetchHolidays } from "./holidays.js";
import { STATUS_LABEL, WATERED_JUMP } from "./status.js";
import { pm10Grade, pm25Grade, weatherLabel } from "./weather.js";

const TIMEOUT_MS = 10000;
const MAX_RESULT_CHARS = 6000;

export const TOOL_DEFINITIONS = [
  {
    name: "get_weather",
    description:
      "Live outdoor weather for any place: current conditions, fine dust, every 3 hours for the next 24 hours, and a daily forecast for up to 10 days. " +
      "Use it for another city, for days after tomorrow, or for a specific time of day. Today and tomorrow at the owner's home are already in the prompt.",
    input_schema: {
      type: "object",
      properties: {
        place: { type: "string", description: "City name in English, e.g. Busan, Jeju, Tokyo. Use the city, not a district or neighborhood. Omit for the owner's home." },
        days: { type: "integer", description: "Days of daily forecast including today, 1 to 10. Default 3." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "search_wikipedia",
    description:
      "Search Wikipedia and get the introductions of the best matches. Use it for facts you are not sure of: plants, plant care background, places, people, history, food. It has no news or live information.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Short search words, in the language of the chosen edition." },
        lang: { type: "string", enum: ["ko", "en"], description: "Wikipedia edition. Default ko; en often has more about plants." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "get_holidays",
    description: "All public holidays of one year in the owner's country, with dates and weekdays. Use it for questions about long weekends or a specific holiday.",
    input_schema: {
      type: "object",
      properties: { year: { type: "integer", description: "Four-digit year." } },
      required: ["year"],
      additionalProperties: false,
    },
  },
  {
    name: "get_soil_history",
    description: "One plant's soil moisture over time from its own sensor, and the times it looks to have been watered. Use it for questions such as when it was last watered or how fast it dries.",
    input_schema: {
      type: "object",
      properties: { plant_id: { type: "string" } },
      required: ["plant_id"],
      additionalProperties: false,
    },
  },
];

async function getJson(fetchImpl, base, params, headers) {
  const url = new URL(base);
  url.search = new URLSearchParams(params);
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers });
  if (!res.ok) throw new Error(`${url.hostname} HTTP ${res.status}`);
  return res.json();
}

// 한글 이름은 엉뚱한 곳이 나온다("부산" -> 충북의 산, "서울" -> 없음). 영어 이름으로 찾고, 같은 이름 중 인구가 가장 많은 도시를 고른다(섬은 한가운데 산 날씨가 나와서 뺀다).
async function findPlace(fetchImpl, name) {
  if (/[ㄱ-ㅎ가-힣]/.test(name)) throw new Error("use the city's English name, e.g. Busan");
  const { results } = await getJson(fetchImpl, "https://geocoding-api.open-meteo.com/v1/search", { name, count: 10, language: "ko" });
  const hit = (results ?? []).filter((r) => r.feature_code?.startsWith("PPL") && r.population > 0).sort((a, b) => b.population - a.population)[0];
  if (!hit) throw new Error(`city not found: ${name}. Try the nearest larger city`);
  return { place: [hit.name, hit.admin1, hit.country].filter(Boolean).join(", "), lat: hit.latitude, lon: hit.longitude };
}

export function describeForecastDays(json, place, air) {
  const { current: c, hourly: h, daily: d } = json;
  const start = Math.max(0, h.time.findIndex((t) => t >= c.time.slice(0, 13)));
  const hours = h.time
    .map((t, i) => `${t.slice(5, 16).replace("T", " ")} ${weatherLabel(h.weather_code[i])} ${h.temperature_2m[i]}°C rain ${h.precipitation_probability[i] ?? "?"}%`)
    .slice(start, start + 25)
    .filter((_, i) => i % 3 === 0);
  const days = d.time.map(
    (t, i) =>
      `${t}: ${weatherLabel(d.weather_code[i])}, ${d.temperature_2m_min[i]}–${d.temperature_2m_max[i]}°C, chance of rain or snow ${d.precipitation_probability_max[i] ?? "?"}%, ${d.precipitation_sum[i]} mm`,
  );
  return [
    `${place} (times are local to this place)`,
    `now ${c.time.slice(11, 16)}: ${weatherLabel(c.weather_code)}, ${c.temperature_2m}°C, feels like ${c.apparent_temperature}°C, humidity ${c.relative_humidity_2m}%, wind ${c.wind_speed_10m} km/h`,
    air?.pm2_5 != null && air?.pm10 != null ? `air now: PM10 ${air.pm10} (${pm10Grade(air.pm10)}), PM2.5 ${air.pm2_5} (${pm25Grade(air.pm2_5)})` : "air quality: unavailable",
    `next 24 hours:\n${hours.join("\n")}`,
    `daily:\n${days.join("\n")}`,
  ].join("\n");
}

export function describeSoilHistory(plant, readings, { timeZone, now = Date.now() } = {}) {
  if (!readings.length) return `${plant.name}: no sensor data yet`;
  const when = (ts) => new Date(ts).toLocaleString("sv-SE", { timeZone }).slice(0, 16);
  const watered = readings.filter((r, i) => i > 0 && r.moisture - readings[i - 1].moisture >= WATERED_JUMP);
  // 전체 기간에서 고르게 최대 24개만 보여 준다
  const step = Math.max(1, Math.ceil(readings.length / 24));
  const samples = readings.filter((_, i) => (readings.length - 1 - i) % step === 0);
  return [
    `${plant.name}: ${readings.length} readings since ${when(readings[0].ts)}, now is ${when(now)}`,
    watered.length
      ? `looks watered at: ${watered.slice(-10).map((r) => `${when(r.ts)} (to ${r.moisture}%)`).join(", ")}`
      : "no watering seen in this period (a sudden rise in moisture counts as watering)",
    ...samples.map((r) => `${when(r.ts)} ${r.moisture}% ${STATUS_LABEL[r.status] ?? r.status}`),
  ].join("\n");
}

/**
 * @param {object} opts
 * @param {object} opts.store 식물과 측정값
 * @param {() => {place?: string, lat: number, lon: number} | null} opts.location 집 위치
 * @returns {{definitions: object[], run: (name: string, input: object) => Promise<string>}} run 은 실패하면 throw 한다
 */
export function createTools({ store, location, timeZone, country = "KR", fetchImpl = fetch }) {
  const handlers = {
    async get_weather({ place, days }) {
      const name = String(place ?? "").trim().slice(0, 100);
      const where = name ? await findPlace(fetchImpl, name) : location();
      if (!Number.isFinite(where?.lat) || !Number.isFinite(where?.lon)) throw new Error("home location is unknown; ask for a place name");
      const spot = { latitude: where.lat, longitude: where.lon, timezone: "auto" };
      const [forecast, air] = await Promise.all([
        getJson(fetchImpl, "https://api.open-meteo.com/v1/forecast", {
          ...spot,
          // 앞으로 24시간을 채우려면 적어도 이틀치가 필요하다
          forecast_days: Math.min(10, Math.max(2, Math.round(Number(days)) || 3)),
          current: "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m",
          hourly: "temperature_2m,precipitation_probability,weather_code",
          daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum",
        }),
        getJson(fetchImpl, "https://air-quality-api.open-meteo.com/v1/air-quality", { ...spot, current: "pm10,pm2_5" }).catch(() => null),
      ]);
      return describeForecastDays(forecast, where.place || "Owner's home", air?.current);
    },

    async search_wikipedia({ query, lang }) {
      const q = String(query ?? "").trim().slice(0, 200);
      if (!q) throw new Error("query is required");
      const json = await getJson(
        fetchImpl,
        `https://${lang === "en" ? "en" : "ko"}.wikipedia.org/w/api.php`,
        {
          action: "query", format: "json", formatversion: 2, redirects: 1,
          generator: "search", gsrsearch: q, gsrlimit: 3,
          prop: "extracts", exintro: 1, explaintext: 1, exchars: 1200, exlimit: 3,
        },
        { "User-Agent": "houseplant-chat-bot/1.0" },
      ).catch((err) => {
        // 익명 요청은 IP 별 한도가 낮아 429 가 자주 난다. 대화가 멈추지 않게 아는 만큼 답하게 한다
        throw new Error(`Wikipedia is unavailable (${err.message}). Don't retry now. Answer from general knowledge if you are confident, otherwise say you couldn't check`);
      });
      const pages = (json.query?.pages ?? []).filter((p) => p.extract).sort((a, b) => a.index - b.index);
      return pages.length ? pages.map((p) => `# ${p.title}\n${p.extract}`).join("\n\n") : `no results for "${q}"`;
    },

    async get_holidays({ year }) {
      const y = Number(year);
      if (!Number.isInteger(y) || y < 2000 || y > 2100) throw new Error("year must be a four-digit year");
      const weekday = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString("ko-KR", { weekday: "long", timeZone: "UTC" });
      const list = (await fetchHolidays({ country, year: y, fetchImpl })).filter((h) => h.date.startsWith(`${y}-`));
      return list.map((h) => `${h.date} ${weekday(h.date)} ${h.name}`).join("\n") || `no holidays found for ${y}`;
    },

    async get_soil_history({ plant_id }) {
      const plant = store.plant(plant_id);
      if (!plant) throw new Error(`unknown plant_id; use one of ${store.plants().map((p) => p.id).join(", ")}`);
      return describeSoilHistory(plant, store.readings(plant.id), { timeZone });
    },
  };

  return {
    definitions: TOOL_DEFINITIONS,
    async run(name, input) {
      if (!Object.hasOwn(handlers, name)) throw new Error(`unknown tool: ${name}`);
      return (await handlers[name](input ?? {})).slice(0, MAX_RESULT_CHARS);
    },
  };
}
