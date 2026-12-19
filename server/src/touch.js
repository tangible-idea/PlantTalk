// 잎 전극(firmware-ecg)이 보낸 "분명한 터치" 보고를 받아, 식물이 채팅으로 먼저 말을 걸지 정한다.
// 규칙: 직전 10분 동안 터치가 없었을 때만 말한다. 터치 시각은 말을 걸지 않아도 항상 갱신한다.
export const TOUCH_QUIET_MS = 10 * 60 * 1000;
const MAX_REPORT_AGE_MS = 2 * 60 * 1000; // 연결이 끊겼다 이어져 늦게 온 보고는 무시

// report: 기기가 보낸 {type:"touch", t, ms, peak}
// 돌려주는 값: null(무시) 또는 { at, speak, peakMv, durationMs }
export function judgeTouch(report, lastTouchAt, now = Date.now()) {
  const t = Number(report?.t);
  const at = Number.isFinite(t) && Math.abs(now - t) <= MAX_REPORT_AGE_MS ? t : null;
  if (at == null) return null;
  const peakMv = Math.max(0, Math.min(5000, Math.round(Number(report.peak) || 0)));
  const durationMs = Math.max(0, Math.min(600000, Math.round(Number(report.ms) || 0)));
  const speak = !lastTouchAt || at - lastTouchAt >= TOUCH_QUIET_MS;
  return { at, speak, peakMv, durationMs };
}

// 어떤 식물의 잎에 전극이 붙어 있는지: SIGNAL_PLANT(식물 id) > 기기 이름과 같은 id > 첫 식물
export function touchedPlant(store, signalPlant, deviceId) {
  return store.plant(signalPlant || "") ?? store.plant(deviceId || "") ?? store.plants()[0] ?? null;
}
