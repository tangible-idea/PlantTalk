// 저장소 인터페이스. Node 모듈을 쓰지 않아 Cloudflare Worker 에서도 쓴다.

const MAX_READINGS_PER_PLANT = 500;
const MAX_CHAT = 500;

/**
 * 메모리에 있는 db 객체 위에 저장소 인터페이스를 만든다.
 * @param {{plants: object[], readings: object, chat: object[], unknownDevices: object, meta?: object}} db
 * @param {(part: "plants" | "readings" | "chat" | "unknownDevices" | "meta", plantId?: string) => void} save
 *   바뀐 부분을 알려 준다. 파일 저장소는 통째로, Durable Object 는 그 부분만 쓴다.
 */
export function createStoreFromData(db, save) {
  db.meta ??= {};
  db.readings ??= {};
  db.chat ??= [];
  db.unknownDevices ??= {};
  const live = {}; // BLE 처럼 자주 오는 값의 최신본. 저장하지 않는다
  let nextChatId = (db.chat.at(-1)?.id ?? 0) + 1;

  return {
    plants: () => db.plants,
    plant: (id) => db.plants.find((p) => p.id === id),
    plantByDevice: (deviceId) => db.plants.find((p) => p.deviceId === deviceId),

    upsertPlant(plant) {
      const i = db.plants.findIndex((p) => p.id === plant.id);
      if (i >= 0) db.plants[i] = plant;
      else db.plants.push(plant);
      save("plants");
      return plant;
    },

    deletePlant(id) {
      db.plants = db.plants.filter((p) => p.id !== id);
      delete db.readings[id];
      save("plants");
      save("readings", id);
    },

    readings: (plantId) => db.readings[plantId] ?? [],
    latestReading: (plantId) => db.readings[plantId]?.at(-1),

    liveReading: (plantId) => live[plantId] ?? db.readings[plantId]?.at(-1),
    setLiveReading(plantId, reading) {
      live[plantId] = reading;
    },

    addReading(plantId, reading) {
      const list = (db.readings[plantId] ??= []);
      list.push(reading);
      if (list.length > MAX_READINGS_PER_PLANT) list.splice(0, list.length - MAX_READINGS_PER_PLANT);
      save("readings", plantId);
    },

    noteUnknownDevice(deviceId, reading) {
      db.unknownDevices[deviceId] = reading;
      save("unknownDevices");
    },
    unknownDevices: () => db.unknownDevices,

    // 아침 인사를 마지막으로 한 날짜 (YYYY-MM-DD)
    lastMorning: () => db.meta.lastMorning,
    setLastMorning(date) {
      db.meta.lastMorning = date;
      save("meta");
    },
    // 그 밖에 저장해 둘 작은 값 (Worker 의 날씨 위치 등)
    meta: (key) => db.meta[key],
    setMeta(key, value) {
      db.meta[key] = value;
      save("meta");
    },

    chat: (afterId = 0) => db.chat.filter((m) => m.id > afterId),
    recentChat: (n) => db.chat.slice(-n),

    addChat(message) {
      const entry = { id: nextChatId++, ts: new Date().toISOString(), ...message };
      db.chat.push(entry);
      if (db.chat.length > MAX_CHAT) db.chat.splice(0, db.chat.length - MAX_CHAT);
      save("chat");
      return entry;
    },
  };
}
