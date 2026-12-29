import assert from "node:assert/strict";
import { test } from "node:test";
import { createTools, describeSoilHistory } from "../src/tools.js";

const plants = [{ id: "basil", name: "Basil" }];
const readings = [
  { ts: "2026-12-28T00:00:00Z", moisture: 30, status: "thirsty" },
  { ts: "2026-12-28T01:00:00Z", moisture: 70, status: "ok" },
  { ts: "2026-12-29T01:00:00Z", moisture: 62, status: "ok" },
];
const store = { plants: () => plants, plant: (id) => plants.find((p) => p.id === id), readings: () => readings };

const hours = Array.from({ length: 48 }, (_, i) => `2026-12-${29 + Math.floor(i / 24)}T${String(i % 24).padStart(2, "0")}:00`);
const forecast = {
  current: { time: "2026-12-29T17:30", temperature_2m: 8, apparent_temperature: 5, relative_humidity_2m: 40, weather_code: 0, wind_speed_10m: 12 },
  hourly: { time: hours, temperature_2m: hours.map(() => 7), precipitation_probability: hours.map(() => 10), weather_code: hours.map(() => 61) },
  daily: { time: ["2026-12-29", "2026-12-30"], weather_code: [0, 61], temperature_2m_max: [9, 8], temperature_2m_min: [1, 2], precipitation_probability_max: [0, 80], precipitation_sum: [0, 4.2] },
};

function setup(routes) {
  const urls = [];
  const fetchImpl = async (input) => {
    const url = new URL(input);
    urls.push(url);
    const body = routes[url.hostname];
    return body === undefined ? new Response("", { status: 500 }) : Response.json(body);
  };
  return { urls, tools: createTools({ store, location: () => ({ place: "서울", lat: 37.5, lon: 127 }), timeZone: "Asia/Seoul", fetchImpl }) };
}

test("get_weather: 도시 이름을 찾아 그곳 예보를 준다. 대기질이 실패해도 날씨는 준다", async () => {
  const { tools, urls } = setup({
    "geocoding-api.open-meteo.com": {
      results: [
        { name: "부산", admin1: "충청북도", country: "대한민국", latitude: 36.9, longitude: 127.8 },
        { name: "부산광역시", country: "대한민국", latitude: 35.1, longitude: 129, population: 3285147, feature_code: "PPLA" },
        { name: "Busan Island", country: "?", latitude: 1, longitude: 1, population: 9999999, feature_code: "ISL" },
        { name: "Busano", country: "이탈리아", latitude: 45, longitude: 7, population: 1467, feature_code: "PPLA3" },
      ],
    },
    "api.open-meteo.com": forecast,
  });
  const text = await tools.run("get_weather", { place: "Busan", days: 99 });
  assert.match(text, /^부산광역시, 대한민국/);
  assert.match(text, /next 24 hours:\n12-29 17:00 약한 비 7°C rain 10%\n12-29 20:00/);
  assert.match(text, /2026-12-30: 약한 비, 2–8°C, chance of rain or snow 80%, 4\.2 mm/);
  assert.match(text, /air quality: unavailable/);
  const f = urls.find((u) => u.hostname === "api.open-meteo.com");
  assert.equal(f.searchParams.get("latitude"), "35.1");
  assert.equal(f.searchParams.get("forecast_days"), "10");
});

test("get_weather: 장소가 없으면 집 위치를 쓰고, 못 찾은 장소는 오류를 낸다", async () => {
  const { tools, urls } = setup({ "api.open-meteo.com": forecast, "geocoding-api.open-meteo.com": {}, "air-quality-api.open-meteo.com": { current: { pm10: 20, pm2_5: 40 } } });
  assert.match(await tools.run("get_weather", {}), /^서울[\s\S]*PM2\.5 40 \(나쁨\)/);
  assert.equal(urls[0].searchParams.get("latitude"), "37.5");
  await assert.rejects(tools.run("get_weather", { place: "Nowhere" }), /city not found/);
  await assert.rejects(tools.run("get_weather", { place: "부산" }), /English name/);
});

test("search_wikipedia: 검색 순서대로 소개 글을 준다", async () => {
  const { tools, urls } = setup({
    "ko.wikipedia.org": { query: { pages: [{ index: 2, title: "허브", extract: "둘째" }, { index: 1, title: "바질", extract: "첫째" }] } },
    "en.wikipedia.org": { batchcomplete: true },
  });
  assert.equal(await tools.run("search_wikipedia", { query: "바질" }), "# 바질\n첫째\n\n# 허브\n둘째");
  assert.equal(urls[0].searchParams.get("gsrsearch"), "바질");
  assert.match(await tools.run("search_wikipedia", { query: "zzz", lang: "en" }), /no results/);
  await assert.rejects(tools.run("search_wikipedia", {}), /query is required/);
  await assert.rejects(setup({}).tools.run("search_wikipedia", { query: "바질" }), /general knowledge/);
});

test("get_holidays: 그 해 것만 요일과 함께 준다", async () => {
  const { tools } = setup({ "date.nager.at": [{ date: "2027-03-01", localName: "3·1절" }, { date: "2028-03-01", localName: "3·1절" }] });
  assert.equal(await tools.run("get_holidays", { year: 2027 }), "2027-03-01 월요일 3·1절\n2027-03-01 월요일 3·1절");
  await assert.rejects(tools.run("get_holidays", { year: "내년" }), /year/);
});

test("get_soil_history: 물 준 시각을 현지 시각으로 알려 준다", async () => {
  const text = describeSoilHistory(plants[0], readings, { timeZone: "Asia/Seoul", now: Date.parse("2026-12-29T02:00:00Z") });
  assert.match(text, /looks watered at: 2026-12-28 10:00 \(to 70%\)/);
  assert.match(text, /2026-12-29 10:00 62% 적당함/);
  await assert.rejects(setup({}).tools.run("get_soil_history", { plant_id: "ghost" }), /use one of basil/);
});

test("모르는 도구는 거절한다", async () => {
  await assert.rejects(setup({}).tools.run("constructor", {}), /unknown tool/);
});
