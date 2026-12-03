// 단일 JSON 파일 저장소. 식물 몇 개 규모라 DB 없이 충분하다.
// 저장 방식만 다른 두 가지가 같은 인터페이스를 쓴다:
//   createStore           서버용, data/db.json 파일
//   createStoreFromData   Cloudflare Worker 용, Durable Object 저장소 (store-core.js, worker/home.js)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createStoreFromData } from "./store-core.js";

export { createStoreFromData };

const defaultPaths = () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return {
    db: path.join(process.env.DATA_DIR || path.join(here, "..", "data"), "db.json"),
    seed: path.join(here, "..", "plants.example.json"),
  };
};

export function createStore(file = defaultPaths().db) {
  let db;
  if (fs.existsSync(file)) {
    db = JSON.parse(fs.readFileSync(file, "utf8"));
  } else {
    db = { plants: JSON.parse(fs.readFileSync(defaultPaths().seed, "utf8")), readings: {}, chat: [], unknownDevices: {} };
  }
  function save() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, file);
  }
  save();
  return createStoreFromData(db, save);
}
