// Cloudflare Worker 입구. 대시보드 파일(public/)은 Workers Assets 가 바로 내보내고,
// /api/* 만 이 코드를 거쳐 집 하나를 맡은 Durable Object(PlantHome)로 넘긴다.
export { PlantHome } from "./home.js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);

    // 날씨 위치를 따로 정하지 않았을 때 쓰도록, Cloudflare 가 알려 주는 접속 위치를 함께 넘긴다
    const headers = new Headers(request.headers);
    const cf = request.cf ?? {};
    if (cf.latitude && cf.longitude) {
      headers.set("x-planttalk-lat", cf.latitude);
      headers.set("x-planttalk-lon", cf.longitude);
      if (cf.city) headers.set("x-planttalk-city", encodeURIComponent(cf.city));
    }
    const home = env.HOME.get(env.HOME.idFromName("home"));
    return home.fetch(new Request(request, { headers }));
  },
};
