// 식물 전기 신호(10Hz, mV)를 한 샘플씩 받아 "지금 표정"을 정한다. 대시보드와 테스트가 같이 쓴다.
//
// 2026-12-19 실측(AD8232 + 잎/흙 전극):
//   - 평소: 1800~1950mV, 1초 안 흔들림 ±50mV, 10초에 걸쳐 100~200mV 천천히 움직임
//   - 잎을 만짐: 0.5초 평균이 +500~800mV 튀고, 일부 샘플은 ADC 끝(2926mV)까지 닿는다. 놓으면 곧 돌아옴
//   - 손대지 않았는데 ADC 끝에 6~8초 붙어 있는 구간도 있음(전극 접촉 불안정으로 추정) → "startled"
//
// 표정:
//   calm     평소
//   touch    누가 만지는 중 (기준선에서 크게 벗어남)
//   startled 신호가 ADC 끝에 붙어 있음 (아주 센 자극이거나 전극이 흔들림)
//   after    자극이 끝난 직후 몇 초 (여운)

export const RAIL_MV = 2900;
const RATE_HZ = 10;
const SHORT = 5;                 // 0.5초 평균으로 판단
const LONG = 20;                 // 2초 동안 끝에 붙은 비율
const STARTLED_CLIP = 0.8;       // 2초 중 80% 이상 끝에 붙으면 startled
const MIN_TOUCH_MV = 250;        // 평소 느린 흔들림(100~200mV)보다 확실히 큰 값
const NOISE_K = 6;
const BASELINE_N = RATE_HZ * 10; // 기준선 시간상수 10초 (조용할 때만 따라감)
const NOISE_N = RATE_HZ * 20;
const MIN_NOISE = 15;
const RELEASE_MS = 1500;         // 이만큼 조용해야 자극이 끝난 것으로 본다
const AFTER_MS = 3000;           // 여운 표정 길이
// "분명한 터치": 한 번의 자극이 끝났을 때 startled 없이 이만큼 크고 길었으면 (펌웨어 firmware-ecg 도 같은 값)
export const CLEAR_TOUCH_MV = 300;
export const CLEAR_TOUCH_MS = 500;
export const isClearTouch = (ep) => ep.kind === "touch" && ep.peak >= CLEAR_TOUCH_MV && ep.ms >= CLEAR_TOUCH_MS;

export function createMoodTracker() {
  let baseline = null;
  let noise = 40;
  const recent = [];
  let active = null;             // "touch" | "startled" | null
  let quietSince = null;
  let afterUntil = -Infinity;
  let ep = null;                 // 진행 중인 자극 { start, last, peak }

  return {
    push(v, t) {
      const clipped = v >= RAIL_MV;
      recent.push(v);
      if (recent.length > LONG) recent.shift();
      if (baseline == null) {
        if (!clipped) baseline = v;
        return { mood: "calm", level: 0, delta: 0, baseline };
      }

      const short = recent.slice(-SHORT);
      const mean = short.reduce((a, b) => a + b, 0) / short.length;
      const delta = mean - baseline;
      const clipLong = recent.filter((x) => x >= RAIL_MV).length / recent.length;
      const thr = Math.max(MIN_TOUCH_MV, NOISE_K * noise);

      let now = "calm";
      if (recent.length >= LONG / 2 && clipLong >= STARTLED_CLIP) now = "startled";
      else if (Math.abs(delta) > thr || short.some((x) => x >= RAIL_MV)) now = "touch";

      if (now === "calm") {
        baseline += (v - baseline) / BASELINE_N;
        noise += (Math.abs(v - baseline) - noise) / NOISE_N;
        if (noise < MIN_NOISE) noise = MIN_NOISE;
      }

      // 자극 중에는 더 센 쪽으로만 바로 바뀌고, 끝은 RELEASE_MS 동안 조용해야 인정한다
      // ended: 자극 하나가 끝난 순간에만 { kind, peak(mV), ms } 를 함께 돌려준다
      let ended = null;
      if (now !== "calm") {
        if (!active) ep = { start: t, last: t, peak: 0 };
        if (active !== "startled" || now === "startled") active = now;
        quietSince = null;
        ep.last = t;
        ep.peak = Math.max(ep.peak, Math.abs(delta));
      } else if (active) {
        quietSince ??= t;
        if (t - quietSince >= RELEASE_MS) {
          ended = { kind: active, peak: Math.round(ep.peak), ms: ep.last - ep.start + 1000 / RATE_HZ };
          active = null;
          quietSince = null;
          afterUntil = t + AFTER_MS;
        }
      }

      const mood = active ?? (t < afterUntil ? "after" : "calm");
      const level = mood === "startled" ? 1 : Math.min(1, Math.abs(delta) / 1000);
      return { mood, level, delta: Math.round(delta), baseline: Math.round(baseline), ended };
    },
  };
}
