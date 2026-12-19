// PlantTalk 식물 전기 신호 펌웨어 - Seeed XIAO ESP32C3 + AD8232 (전극을 식물에 연결)
//
// 식물 신호는 수 초~수 분에 걸친 느린 변화라 심전도처럼 원시 파형을 다 올리지 않고 보드에서 정리한다.
//
// 1) 샘플러 태스크: 1kHz 로 AD8232 OUTPUT 을 읽어 0.1초(100개)씩 평균 -> 10Hz 신호.
//    0.1초 평균은 60Hz 6주기, 50Hz 5주기라 전원 잡음이 상쇄된다.
// 2) 10Hz 신호로
//    - 기준선(약 30초 지수평균)과 평소 흔들림(noise)을 따라가고,
//    - 기준선에서 max(EVENT_K x noise, EVENT_MIN_MV) 넘게 0.3초 이상 벗어나면 "이벤트" 시작,
//      절반 아래로 2초 돌아오면 끝. 이벤트는 시작 3초 전부터의 파형과 함께 plant_signal_events 로.
//    - CHUNK_SECONDS 마다 신호와 통계를 묶어 plant_signal_chunks 로 (추이 그래프용).
// 3) loop(): 큐에서 꺼내 Supabase REST 로 INSERT. 실패하면 같은 것을 다시 보낸다.
// 4) 실시간(LIVE_HOST 를 정의했을 때): PlantTalk 서버(Cloudflare Worker)에 WebSocket 으로 붙어 있다가
//    대시보드를 보는 사람이 있을 때만 10Hz 값을 0.3초마다 묶어 보낸다. Supabase 저장과는 따로 돈다.
//
// AD8232 의 LO+/LO- (전극 떨어짐)는 식물처럼 저항이 큰 대상에서 자주 켜지므로 값은 버리지 않고 비율만 기록한다.
// 테이블: supabase/migrations/20261218000300_plant_signal.sql

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <math.h>
#include <WebSocketsClient.h>
#include <sys/time.h>
#include <time.h>

#if __has_include("config.h")
#include "config.h"
#else
#error "include/config.example.h 를 include/config.h 로 복사하고 값을 채우세요"
#endif

#ifndef PIN_ECG_OUT
#define PIN_ECG_OUT D1
#endif
#ifndef PIN_LO_PLUS
#define PIN_LO_PLUS D7
#endif
#ifndef PIN_LO_MINUS
#define PIN_LO_MINUS D10
#endif
#ifndef CHUNK_SECONDS
#define CHUNK_SECONDS 10
#endif
#ifndef EVENT_K
#define EVENT_K 5.0f          // 평소 흔들림의 몇 배를 넘으면 이벤트인지
#endif
#ifndef EVENT_MIN_MV
#define EVENT_MIN_MV 30.0f    // 아무리 조용해도 이보다 작은 변화는 이벤트로 보지 않는다
#endif
#ifndef SERIAL_PLOT
#define SERIAL_PLOT 0
#endif

constexpr int RAW_PER_BLOCK = 100;                  // 1kHz x 0.1초
constexpr int OUT_HZ = 10;
constexpr int BLOCK_MS = 1000 / OUT_HZ;
constexpr int CHUNK_SAMPLES = OUT_HZ * CHUNK_SECONDS;
constexpr int PRE_SAMPLES = OUT_HZ * 3;             // 이벤트 시작 전 3초
constexpr int EVENT_MAX_SAMPLES = OUT_HZ * 60;      // 이벤트 최대 60초
constexpr int TRIGGER_SAMPLES = 3;                  // 0.3초 연속으로 넘어야 시작
constexpr int QUIET_SAMPLES = OUT_HZ * 2;           // 2초 조용하면 끝
constexpr float BASELINE_N = OUT_HZ * 30;           // 기준선 시간상수 30초
constexpr float NOISE_N = OUT_HZ * 60;              // 흔들림 시간상수 60초
constexpr float MIN_NOISE_MV = 2.0f;

struct Chunk {
  int64_t start_ms;
  float mean, baseline, noise, leads_off;
  int16_t mn, mx;
  int16_t samples[CHUNK_SAMPLES];
};

struct Event {
  int64_t onset_ms;
  int32_t duration_ms;
  float peak, baseline, threshold;
  uint16_t pre, n;
  int16_t samples[PRE_SAMPLES + EVENT_MAX_SAMPLES];
};

static QueueHandle_t chunkQueue, eventQueue;

// 실시간 전송용: 보는 사람이 있을 때만 샘플을 쌓는다
struct LiveSample {
  int64_t t;
  int16_t v;
};
static QueueHandle_t liveQueue = nullptr;
static volatile int liveViewers = 0;

// 분명한 터치(서버가 채팅으로 먼저 말을 걸 때 씀). 판단은 server/public/mood.js 와 같은 규칙
struct TouchReport {
  int64_t t;
  int32_t ms;
  int16_t peak;
};
static QueueHandle_t touchQueue = nullptr;

namespace touch {
constexpr float RAIL = 2900, MIN_MV = 250, NOISE_K = 6, MIN_NOISE = 15;
constexpr int SHORT = 5, LONG = 20;
constexpr float STARTLED_CLIP = 0.8f, BASE_N = 100, NOISE_N = 200;
constexpr int RELEASE_MS = 1500, CLEAR_MV = 300, CLEAR_MS = 500;
// 평소 높이가 통째로 옮겨가도 영원히 touch 로 남지 않게: 자극 중에도 기준선이 30초로 천천히 따라가고,
// 자극이 15초 넘게 이어지면 지금 높이를 새 평소로 확정한다(터치로 보고하지 않음). server/public/mood.js 와 같은 규칙
constexpr float BASE_N_ACTIVE = 300;
constexpr int SETTLE_MS = 15000;
static float recent[LONG];
static int n = 0, head = 0;
static float base = NAN, noise = 40;
static int active = 0;  // 0 없음, 1 touch, 2 startled
static int64_t quietSince = -1, epStart = 0, epLast = 0;
static float epPeak = 0;

static void push(float v, int64_t t) {
  recent[head] = v;
  head = (head + 1) % LONG;
  if (n < LONG) n++;
  if (isnan(base)) {
    if (v < RAIL) base = v;
    return;
  }
  float sum = 0;
  bool shortClip = false;
  int ns = n < SHORT ? n : SHORT;
  for (int i = 1; i <= ns; i++) {
    float x = recent[(head - i + LONG) % LONG];
    sum += x;
    if (x >= RAIL) shortClip = true;
  }
  float delta = sum / ns - base;
  int clipped = 0;
  for (int i = 0; i < n; i++) if (recent[i] >= RAIL) clipped++;
  float thr = fmaxf(MIN_MV, NOISE_K * noise);

  int now = 0;
  if (n >= LONG / 2 && clipped >= STARTLED_CLIP * n) now = 2;
  else if (fabsf(delta) > thr || shortClip) now = 1;

  if (now == 0) {
    base += (v - base) / BASE_N;
    noise += (fabsf(v - base) - noise) / NOISE_N;
    if (noise < MIN_NOISE) noise = MIN_NOISE;
  } else if (v < RAIL) {
    base += (v - base) / BASE_N_ACTIVE;
  }

  if (now != 0) {
    if (!active) {
      epStart = t;
      epPeak = 0;
    }
    if (active != 2 || now == 2) active = now;
    quietSince = -1;
    epLast = t;
    if (fabsf(delta) > epPeak) epPeak = fabsf(delta);
    if (t - epStart >= SETTLE_MS) {
      float okSum = 0;
      int okN = 0;
      for (int i = 0; i < n; i++)
        if (recent[i] < RAIL) {
          okSum += recent[i];
          okN++;
        }
      if (okN >= LONG / 2) {  // ADC 끝에 붙어 있으면(측정 불가) 그대로 둔다
        base = okSum / okN;
        active = 0;
        quietSince = -1;
      }
    }
  } else if (active) {
    if (quietSince < 0) quietSince = t;
    if (t - quietSince >= RELEASE_MS) {
      int32_t ms = (int32_t)(epLast - epStart) + BLOCK_MS;
      if (active == 1 && epPeak >= CLEAR_MV && ms >= CLEAR_MS && touchQueue) {
        TouchReport r{epStart, ms, (int16_t)lroundf(epPeak)};
        xQueueSend(touchQueue, &r, 0);
      }
      active = 0;
      quietSince = -1;
    }
  }
}
}  // namespace touch
static volatile uint32_t droppedChunks = 0, droppedEvents = 0, eventCount = 0;

static int64_t nowMs() {
  struct timeval tv;
  gettimeofday(&tv, nullptr);
  return (int64_t)tv.tv_sec * 1000 + tv.tv_usec / 1000;
}

template <typename T>
static void pushDropOldest(QueueHandle_t q, const T& item, volatile uint32_t& dropped) {
  if (xQueueSend(q, &item, 0) == pdTRUE) return;
  static uint8_t scratch[sizeof(Event)];  // Event 가 가장 크다
  xQueueReceive(q, scratch, 0);
  xQueueSend(q, &item, 0);
  dropped++;
}

// ---------------- 10Hz 신호 처리 ----------------
static Chunk chunk;
static int chunkN = 0, chunkOff = 0;
static double chunkSum = 0;

static Event ev;
static bool inEvent = false;
static int aboveRun = 0, quietRun = 0;
static int16_t ring[PRE_SAMPLES];
static int ringN = 0, ringHead = 0;
static float baseline = NAN, noise = MIN_NOISE_MV;

static void processSample(float x, bool off, int64_t t) {
  int16_t xi = (int16_t)lroundf(x);
  touch::push(x, t);
  if (liveQueue && liveViewers > 0) {
    LiveSample ls{t, xi};
    xQueueSend(liveQueue, &ls, 0);  // 가득 차면 버린다(실시간이라 늦은 값은 의미 없음)
  }

  // ---- 10초 묶음
  if (chunkN == 0) {
    chunk.start_ms = t;
    chunk.mn = INT16_MAX;
    chunk.mx = INT16_MIN;
    chunkSum = 0;
    chunkOff = 0;
  }
  chunk.samples[chunkN++] = xi;
  chunkSum += x;
  if (xi < chunk.mn) chunk.mn = xi;
  if (xi > chunk.mx) chunk.mx = xi;
  if (off) chunkOff++;

  // ---- 기준선과 이벤트
  if (isnan(baseline)) baseline = x;
  float d = x - baseline;
  float thr = fmaxf(EVENT_K * noise, EVENT_MIN_MV);

  if (!inEvent) {
    ring[ringHead] = xi;
    ringHead = (ringHead + 1) % PRE_SAMPLES;
    if (ringN < PRE_SAMPLES) ringN++;

    aboveRun = fabsf(d) > thr ? aboveRun + 1 : 0;
    if (aboveRun >= TRIGGER_SAMPLES) {
      // 시작: 링 버퍼(시작 직전 + 넘은 샘플들)를 시간 순으로 복사
      inEvent = true;
      quietRun = 0;
      ev.n = 0;
      for (int i = 0; i < ringN; i++) ev.samples[ev.n++] = ring[(ringHead - ringN + i + PRE_SAMPLES) % PRE_SAMPLES];
      ev.pre = ringN - aboveRun;
      ev.onset_ms = t - (int64_t)(aboveRun - 1) * BLOCK_MS;
      ev.baseline = baseline;  // 이벤트 동안 기준선은 고정
      ev.threshold = thr;
      ev.peak = 0;
      for (int i = ev.pre; i < ev.n; i++) {
        float dd = ev.samples[i] - baseline;
        if (fabsf(dd) > fabsf(ev.peak)) ev.peak = dd;
      }
    } else if (aboveRun == 0) {
      baseline += (x - baseline) / BASELINE_N;
      noise += (fabsf(d) - noise) / NOISE_N;
      if (noise < MIN_NOISE_MV) noise = MIN_NOISE_MV;
    }
  } else {
    d = x - ev.baseline;
    if (ev.n < PRE_SAMPLES + EVENT_MAX_SAMPLES) ev.samples[ev.n++] = xi;
    if (fabsf(d) > fabsf(ev.peak)) ev.peak = d;
    quietRun = fabsf(d) < ev.threshold * 0.5f ? quietRun + 1 : 0;
    if (quietRun >= QUIET_SAMPLES || ev.n >= PRE_SAMPLES + EVENT_MAX_SAMPLES) {
      ev.duration_ms = (int32_t)(ev.n - ev.pre - quietRun) * BLOCK_MS;
      if (ev.duration_ms < BLOCK_MS) ev.duration_ms = BLOCK_MS;
      pushDropOldest(eventQueue, ev, droppedEvents);
      eventCount++;
      inEvent = false;
      aboveRun = 0;
      ringN = 0;
      // 큰 반응 뒤에는 기준선을 지금 값 쪽으로 옮겨 다시 따라가게 한다
      baseline = x;
    }
  }

  if (chunkN == CHUNK_SAMPLES) {
    chunk.mean = chunkSum / CHUNK_SAMPLES;
    chunk.baseline = inEvent ? ev.baseline : baseline;
    chunk.noise = noise;
    chunk.leads_off = (float)chunkOff / CHUNK_SAMPLES;
    pushDropOldest(chunkQueue, chunk, droppedChunks);
    chunkN = 0;
  }

#if SERIAL_PLOT
  float b = inEvent ? ev.baseline : baseline;
  Serial.printf("x:%.1f,base:%.1f,upper:%.1f,lower:%.1f\n", x, b, b + thr, b - thr);
#endif
}

// ---------------- 샘플링 (1kHz -> 0.1초 평균) ----------------
static void samplerTask(void*) {
  TickType_t last = xTaskGetTickCount();
  uint32_t sum = 0;
  int n = 0, off = 0;
  int64_t blockStart = 0;
  for (;;) {
    vTaskDelayUntil(&last, 1);  // 1 tick = 1ms
    if (n == 0) blockStart = nowMs();
    sum += analogReadMilliVolts(PIN_ECG_OUT);
    if (digitalRead(PIN_LO_PLUS) == HIGH || digitalRead(PIN_LO_MINUS) == HIGH) off++;
    if (++n == RAW_PER_BLOCK) {
      processSample((float)sum / RAW_PER_BLOCK, off > RAW_PER_BLOCK / 2, blockStart);
      sum = 0;
      n = 0;
      off = 0;
    }
  }
}

// ---------------- 네트워크 ----------------
static void connectWifi() {
  if (WiFi.status() == WL_CONNECTED) return;
  Serial.printf("Wi-Fi 연결 중: %s\n", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  uint32_t t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 20000) delay(250);
  if (WiFi.status() == WL_CONNECTED)
    Serial.printf("Wi-Fi 연결됨: %s RSSI %d\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
  else
    Serial.println("Wi-Fi 연결 실패, 다시 시도합니다");
}

static void syncTime() {
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  Serial.print("NTP 시간 맞추는 중");
  while (time(nullptr) < 1700000000) {
    connectWifi();
    Serial.print('.');
    delay(500);
  }
  Serial.println(" 완료");
}

static void appendIso(String& s, int64_t ms) {
  time_t sec = ms / 1000;
  struct tm t;
  gmtime_r(&sec, &t);
  char buf[32];
  snprintf(buf, sizeof buf, "\"%04d-%02d-%02dT%02d:%02d:%02d.%03dZ\"", t.tm_year + 1900, t.tm_mon + 1,
           t.tm_mday, t.tm_hour, t.tm_min, t.tm_sec, (int)(ms % 1000));
  s += buf;
}

static void appendArray(String& s, const int16_t* v, int n) {
  s += '[';
  for (int i = 0; i < n; i++) {
    if (i) s += ',';
    s += v[i];
  }
  s += ']';
}

static WiFiClientSecure tls;
static HTTPClient http;
static int lastHttpCode = 0;

static bool post(const char* table, const String& body) {
  String url = String(SUPABASE_URL "/rest/v1/") + table;
  if (!http.begin(tls, url)) return false;
  http.addHeader("apikey", SUPABASE_ANON_KEY);
  http.addHeader("Authorization", "Bearer " SUPABASE_ANON_KEY);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Prefer", "return=minimal");
  int code = http.POST(body);
  lastHttpCode = code;
  if (code < 200 || code >= 300)
    Serial.printf("%s 전송 실패 HTTP %d %s\n", table, code, code > 0 ? http.getString().c_str() : http.errorToString(code).c_str());
  http.end();
  return code >= 200 && code < 300;
}

static String chunksJson(const Chunk* cs, int count) {
  String s;
  s.reserve(count * (CHUNK_SAMPLES * 6 + 260));
  s += '[';
  for (int i = 0; i < count; i++) {
    const Chunk& c = cs[i];
    if (i) s += ',';
    s += F("{\"device_id\":\"" DEVICE_ID "\",\"started_at\":");
    appendIso(s, c.start_ms);
    s += F(",\"sample_rate\":");
    s += OUT_HZ;
    s += F(",\"samples\":");
    appendArray(s, c.samples, CHUNK_SAMPLES);
    s += F(",\"mean_mv\":");
    s += String(c.mean, 1);
    s += F(",\"min_mv\":");
    s += c.mn;
    s += F(",\"max_mv\":");
    s += c.mx;
    s += F(",\"baseline_mv\":");
    s += String(c.baseline, 1);
    s += F(",\"noise_mv\":");
    s += String(c.noise, 2);
    s += F(",\"leads_off\":");
    s += String(c.leads_off, 2);
    s += '}';
  }
  s += ']';
  return s;
}

static String eventJson(const Event& e) {
  String s;
  s.reserve(e.n * 6 + 300);
  s += F("{\"device_id\":\"" DEVICE_ID "\",\"started_at\":");
  appendIso(s, e.onset_ms);
  s += F(",\"duration_ms\":");
  s += e.duration_ms;
  s += F(",\"peak_mv\":");
  s += String(e.peak, 1);
  s += F(",\"baseline_mv\":");
  s += String(e.baseline, 1);
  s += F(",\"threshold_mv\":");
  s += String(e.threshold, 1);
  s += F(",\"sample_rate\":");
  s += OUT_HZ;
  s += F(",\"pre_samples\":");
  s += e.pre;
  s += F(",\"samples\":");
  appendArray(s, e.samples, e.n);
  s += '}';
  return s;
}

// ---------------- 실시간 (WebSocket) ----------------
#ifdef LIVE_HOST
static WebSocketsClient ws;
static volatile bool liveConnected = false;

static void onLive(WStype_t type, uint8_t* payload, size_t len) {
  if (type == WStype_CONNECTED) {
    liveConnected = true;
    Serial.println("[실시간] 서버 연결됨");
  } else if (type == WStype_DISCONNECTED) {
    if (liveConnected) Serial.println("[실시간] 서버 연결 끊김");
    liveConnected = false;
    liveViewers = 0;
  } else if (type == WStype_TEXT) {
    // 서버는 {"viewers":N} 으로 지금 보고 있는 대시보드 수를 알려 준다
    const char* p = strstr((const char*)payload, "\"viewers\":");
    if (p) {
      int n = atoi(p + 10);
      if (n != liveViewers) Serial.printf("[실시간] 보는 사람 %d\n", n);
      liveViewers = n;
      if (n == 0) xQueueReset(liveQueue);
    }
  }
}

static void liveTask(void*) {
  ws.beginSSL(LIVE_HOST, 443, "/api/live?role=device&device=" DEVICE_ID);
  ws.setExtraHeaders("Authorization: Bearer " LIVE_TOKEN);
  ws.onEvent(onLive);
  ws.setReconnectInterval(5000);
  ws.enableHeartbeat(15000, 5000, 2);
  uint32_t lastSend = 0;
  String msg;
  msg.reserve(512);
  for (;;) {
    ws.loop();
    TouchReport tr;
    if (liveConnected && xQueueReceive(touchQueue, &tr, 0) == pdTRUE) {
      String m = F("{\"type\":\"touch\",\"t\":");
      m += String((double)tr.t, 0);
      m += F(",\"ms\":");
      m += tr.ms;
      m += F(",\"peak\":");
      m += tr.peak;
      m += '}';
      ws.sendTXT(m);
      Serial.printf("[터치] %dmV, %.1f초\n", tr.peak, tr.ms / 1000.0f);
    }
    if (liveConnected && liveViewers > 0 && millis() - lastSend >= 300 && uxQueueMessagesWaiting(liveQueue) > 0) {
      lastSend = millis();
      LiveSample ls;
      int n = 0;
      msg = "";
      while (n < 40 && xQueueReceive(liveQueue, &ls, 0) == pdTRUE) {
        if (n == 0) {
          msg += F("{\"type\":\"s\",\"hz\":");
          msg += OUT_HZ;
          msg += F(",\"t\":");
          msg += String((double)ls.t, 0);
          msg += F(",\"v\":[");
        } else {
          msg += ',';
        }
        msg += ls.v;
        n++;
      }
      msg += "]}";
      ws.sendTXT(msg);
    }
    vTaskDelay(pdMS_TO_TICKS(10));
  }
}
#endif

// ---------------- 진입점 ----------------
void setup() {
  Serial.begin(115200);
  delay(1500);
  Serial.println("\nPlantTalk 식물 신호 (XIAO ESP32C3 + AD8232)");

  pinMode(PIN_LO_PLUS, INPUT);
  pinMode(PIN_LO_MINUS, INPUT);
  analogReadResolution(12);
  analogSetPinAttenuation(PIN_ECG_OUT, ADC_11db);

  tls.setInsecure();  // 인증서 검증 생략. 배포용이면 setCACert 로 루트 인증서를 넣는다
  http.setReuse(true);
  http.setTimeout(8000);

  connectWifi();
  syncTime();

  chunkQueue = xQueueCreate(60, sizeof(Chunk));  // 10분치
  eventQueue = xQueueCreate(6, sizeof(Event));
  xTaskCreate(samplerTask, "plant_sampler", 4096, nullptr, configMAX_PRIORITIES - 2, nullptr);
#ifdef LIVE_HOST
  liveQueue = xQueueCreate(100, sizeof(LiveSample));  // 10초치
  touchQueue = xQueueCreate(4, sizeof(TouchReport));
  xTaskCreate(liveTask, "plant_live", 8192, nullptr, 1, nullptr);
  Serial.printf("실시간: wss://%s/api/live\n", LIVE_HOST);
#endif
  Serial.printf("측정 시작: 1kHz -> %dHz, %d초 묶음, 이벤트 문턱 max(%.1f x 흔들림, %.0fmV)\n", OUT_HZ, CHUNK_SECONDS,
                (float)EVENT_K, (float)EVENT_MIN_MV);
}

void loop() {
  static Event pendingEvent;
  static bool hasEvent = false;
  static Chunk pendingChunks[6];
  static int pendingN = 0;
  static uint32_t sentChunks = 0, sentEvents = 0, failures = 0, lastLog = 0;

  if (!hasEvent) hasEvent = xQueueReceive(eventQueue, &pendingEvent, 0) == pdTRUE;
  if (pendingN == 0 && !hasEvent) {
    if (xQueueReceive(chunkQueue, &pendingChunks[0], pdMS_TO_TICKS(1000)) == pdTRUE) pendingN = 1;
  }
  while (pendingN > 0 && pendingN < 6 && xQueueReceive(chunkQueue, &pendingChunks[pendingN], 0) == pdTRUE) pendingN++;

  if (hasEvent || pendingN > 0) {
    connectWifi();
    bool ok = WiFi.status() == WL_CONNECTED;
    if (ok && hasEvent) {
      if (post("plant_signal_events", eventJson(pendingEvent))) {
        hasEvent = false;
        sentEvents++;
        Serial.printf("[이벤트] %+.0fmV, %.1f초\n", pendingEvent.peak, pendingEvent.duration_ms / 1000.0f);
      } else ok = false;
    }
    if (ok && pendingN > 0) {
      if (post("plant_signal_chunks", chunksJson(pendingChunks, pendingN))) {
        sentChunks += pendingN;
        pendingN = 0;
      } else ok = false;
    }
    if (!ok) {
      failures++;
      delay(2000);
    }
  }

  if (millis() - lastLog > 10000) {
    lastLog = millis();
    Serial.printf("[상태] 묶음 %u 이벤트 %u(감지 %u) 대기 %u/%u 버림 %u/%u 실패 %u HTTP %d 기준선 %.0fmV 흔들림 %.1fmV RSSI %d\n",
                  sentChunks, sentEvents, eventCount, (unsigned)uxQueueMessagesWaiting(chunkQueue) + pendingN,
                  (unsigned)uxQueueMessagesWaiting(eventQueue) + hasEvent, droppedChunks, droppedEvents, failures,
                  lastHttpCode, baseline, noise, WiFi.RSSI());
  }
}
