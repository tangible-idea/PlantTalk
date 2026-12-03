// 측정값 받기와 식물 설정 검사. 서버(index.js)와 Cloudflare Worker(worker/home.js)가 같이 쓴다.
import { classify, DEFAULT_SLEEP_SECONDS, detectEvents, nextSleepSeconds } from "./status.js";

const round1 = (n) => Math.round(n * 10) / 10;

// BLE 는 몇 초마다 값이 오므로 기록은 이 간격으로만 남긴다 (상태가 바뀌거나 버튼을 누르면 바로).
const HISTORY_GAP_MS = 60 * 1000;
// 수분이 기준치 근처에서 오르내리면 상태가 계속 바뀐다. BLE 에서는 이 시간 안에 Claude 를 다시 부르지 않는다.
const EVENT_COOLDOWN_MS = 10 * 60 * 1000;

export function toNumber(value, { min = -Infinity, max = Infinity } = {}) {
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

export function createReadings({ store, hub, owner }) {
  const lastEventAt = {};

  function ingestReading(plant, body) {
    const moisture = toNumber(body.moisture, { min: 0, max: 100 });
    if (moisture === null) return { error: "moisture must be a number between 0 and 100" };

    const reading = {
      ts: new Date().toISOString(),
      moisture: round1(moisture),
      battery: Math.round(toNumber(body.battery, { min: 0, max: 100 }) ?? 100),
      soilVoltage: toNumber(body.soilVoltage),
      batteryVoltage: toNumber(body.batteryVoltage),
      rssi: toNumber(body.rssi),
      wakeReason: typeof body.wakeReason === "string" ? body.wakeReason : null,
      chipTemp: toNumber(body.chipTemp, { min: -40, max: 125 }),
      uptime: toNumber(body.uptime, { min: 0 }),
      transport: body.transport === "ble" ? "ble" : "wifi",
      status: classify(plant, moisture),
    };
    const prev = store.latestReading(plant.id);
    store.setLiveReading(plant.id, reading);

    const ble = reading.transport === "ble";
    const button = reading.wakeReason === "button";
    const due =
      !ble || !prev || button || reading.status !== prev.status || Date.parse(reading.ts) - Date.parse(prev.ts) >= HISTORY_GAP_MS;
    if (!due) return { status: reading.status, sleepSeconds: nextSleepSeconds(reading.status) };
    store.addReading(plant.id, reading);

    let events = detectEvents(plant, prev, reading);
    if (ble && !button && events.length > 0) {
      if (Date.now() - (lastEventAt[plant.id] ?? 0) < EVENT_COOLDOWN_MS) events = [];
      else lastEventAt[plant.id] = Date.now();
    }
    if (events.length === 0 && button) {
      events.push(`${owner}이(가) 센서 버튼을 눌러 ${plant.name}의 상태를 직접 확인했다. 흙 수분 ${reading.moisture}%.`);
    }
    // 기기는 응답을 기다리며 깨어 있으므로 Claude 호출은 기다리지 않는다.
    if (events.length > 0) hub.sensorEvents(plant, events);

    return { status: reading.status, sleepSeconds: nextSleepSeconds(reading.status) };
  }

  // Wi-Fi(HTTP) 와 BLE 가 같이 쓴다.
  function deviceReading(body) {
    const deviceId = String(body.deviceId ?? "");
    const plant = store.plantByDevice(deviceId);
    if (!plant) {
      store.noteUnknownDevice(deviceId, { ts: new Date().toISOString(), ...body });
      console.warn(`[readings] unknown device: ${deviceId}`);
      return { status: "unknown-device", sleepSeconds: DEFAULT_SLEEP_SECONDS };
    }
    return ingestReading(plant, body);
  }

  // GET /api/plants 응답
  function plantsView() {
    return {
      plants: store.plants().map((p) => ({ ...p, latest: store.liveReading(p.id) ?? null, history: store.readings(p.id).slice(-96) })),
      unknownDevices: store.unknownDevices(),
    };
  }

  return { ingestReading, deviceReading, plantsView };
}

const TEXT_FIELDS = ["name", "species", "deviceId", "personality", "speechStyle", "sampleLine", "avatarUrl"];

export const validPlantId = (id) => /^[a-z0-9-]{1,40}$/.test(id);

export function sanitizePlant(id, body) {
  const plant = { id };
  for (const key of TEXT_FIELDS) plant[key] = String(body[key] ?? "").trim().slice(0, 500);
  if (!plant.name) return null;
  const t = body.thresholds ?? {};
  plant.thresholds = {
    dry: toNumber(t.dry, { min: 0, max: 100 }) ?? 25,
    thirsty: toNumber(t.thirsty, { min: 0, max: 100 }) ?? 45,
    soggy: toNumber(t.soggy, { min: 0, max: 100 }) ?? 85,
  };
  return plant;
}
