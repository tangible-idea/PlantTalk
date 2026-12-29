# PlantTalk 🌱

식물이 직접 말을 거는 스마트 화분 시스템. 토양 센서 값을 서버가 해석하고, Claude가 식물마다 정한 성격대로 대사를 만들어 단체 채팅방(Discord 또는 웹 대시보드)에 보낸다.

"ESP32-Based Messaging Plant" 기획을 바탕으로 하되, 센서는 DHT22 + AS7341 + OLED 대신 **Seeed Studio XIAO Soil Moisture Sensor**(XIAO ESP32-C6 내장, AA 건전지 1개) 하나로 구성했다.

```
[XIAO Soil Sensor] --Wi-Fi/HTTP 또는 BLE--> [PlantTalk 서버] --Claude--> 식물 대사 --> [Discord 채널 / 웹 대시보드]
  측정 → LED 표시 → 전송 → deep sleep      상태 해석, 이벤트 감지              주인이 말 걸면 식물들이 답장
```

## 원래 기획과 달라진 점

| 기획 (인포그래픽) | 이 프로젝트 |
|---|---|
| ESP32 + DHT22(온습도) + AS7341(광 스펙트럼) | XIAO Soil Sensor: **토양 수분** + 배터리 |
| OLED 상태 표시 | 3색 LED (빨강: 마름 / 노랑: 목마름 / 초록: 적당) |
| 상시 전원 | AA 건전지 + deep sleep. 마를수록 자주(15분), 적당하면 1시간마다 측정 |
| Discord / KakaoTalk | Discord + 웹 대시보드 채팅. 메신저 어댑터 구조라 추가 가능 |

센서가 측정하지 않는 값(온도, 햇빛 등)은 식물이 지어내지 않도록 프롬프트에서 막아 두었다.

## 구성

```
firmware/   PlatformIO (Arduino core 3.x, pioarduino) 펌웨어
server/     Node 20+ 서버: API, 상태 해석, Claude 대사 생성, Discord 연동, 대시보드
            (server/worker/ 는 같은 코드를 Cloudflare Workers 에서 돌리는 입구)
app/        iOS·Android 앱 (Capacitor 로 배포된 대시보드를 감싼다, app/README.md)
```

### 서버 흐름

1. 기기가 `POST /api/readings`로 측정값을 보낸다. Wi-Fi가 없으면 서버를 실행 중인 맥이 BLE로 기기에 연결해 값을 계속 받는다(아래 "BLE 수신").
2. `status.js`가 식물별 기준치로 상태를 정한다: `dry` / `thirsty` / `ok` / `soggy`. 상태가 바뀌었는지, 물을 줬는지(수분 +15%p 이상), 배터리가 부족한지도 감지한다.
3. 알릴 일이 생기면 `brain.js`가 Claude(`claude-sonnet-5-5`)를 호출한다. 필요하면 도구(아래 "식물이 쓰는 도구")로 정보를 더 찾은 뒤 답한다. 식물들의 페르소나, 센서 값, 최근 채팅을 넘기면 "누가, 무슨 말을 할지"가 JSON으로 돌아온다.
4. `hub.js`가 답장을 채팅 기록에 남기고, 연결된 모든 메신저로 보낸다.
5. 주인이 채팅방에 쓴 메시지도 같은 흐름을 거쳐, 관련 있는 식물들이 답한다.

## 서버 실행

```bash
cd server
cp .env.example .env   # DEVICE_TOKEN, Claude 인증, (선택) Discord 값 채우기
npm install
npm start              # http://localhost:8787
```

- 대사는 Claude 가 만든다. `.env`에 `POE_API_KEY`(https://poe.com/api/keys)가 있으면 Poe 를 거쳐 부르고(모델은 `POE_MODEL`, 기본 `claude-sonnet-5.6`), 없으면 `ANTHROPIC_API_KEY`나 `ant auth login` 프로필로 Anthropic API 를 직접 부른다.
- 대시보드(`/`)는 휴대폰에서 쓰기 좋게 **대화 / 식물 / 날씨** 세 탭으로 나뉜다. 휴대폰에서는 탭 막대가 화면 아래에, 넓은 화면에서는 위에 있다. 주소 뒤에 `#chat`, `#plants`, `#weather`를 붙이면 그 탭이 바로 열린다.
  - **대화**: 단체 채팅방에서 식물들과 대화한다. 다른 탭에 있을 때 식물이 말하면 탭에 숫자가 뜬다.
  - **식물**: 식물을 추가하고 캐릭터(성격, 말투, 예시 대사, 수분 기준치, 센서 기기 ID)를 수정한다. 슬라이더로 센서 값을 시뮬레이션해 하드웨어 없이도 대화를 테스트할 수 있다.
  - **날씨**: 식물들이 대화에 쓰는 바깥 날씨, 미세먼지, 공휴일 정보를 본다.
- 서버를 외부에 공개한다면 `ADMIN_TOKEN`을 반드시 설정한다. 설정하지 않으면 누구나 페르소나를 바꾸고 Claude 호출(비용)을 일으킬 수 있다.
- 데이터는 `server/data/db.json`에 저장된다. 처음 실행하면 `plants.example.json`의 Basil과 Moni가 들어간다.
- 테스트: `npm test`

### Cloudflare Workers 로 배포하기

맥을 켜 두지 않아도 되도록 같은 서버를 Cloudflare Workers 에서도 돌릴 수 있다. 대시보드 파일은 Workers Assets 가, API 는 `worker/` 의 Worker 가 맡는다. 식물·측정값·채팅·날씨 캐시는 Durable Object(SQLite 저장소) 하나에 저장되고, 아침 인사는 Durable Object 알람으로 보낸다. 상태 해석, Claude 대사, 날씨 코드는 맥 서버와 같은 `src/` 모듈을 쓴다.

맥 서버와 다른 점:

- **BLE 수신 없음.** 센서는 Wi-Fi 로 `https://…/api/readings` 에 보내야 한다.
- **Discord 는 보내기만.** 식물 말은 webhook 으로 채널에 올라가지만, 채널에 쓴 글은 식물에게 전달되지 않는다(Worker 는 Discord 게이트웨이에 상시 연결할 수 없다). 대화는 대시보드에서 한다.
- **토큰이 꼭 필요하다.** `ADMIN_TOKEN`, `DEVICE_TOKEN` 이 없으면 쓰기 API 가 503 을 돌려준다. 대시보드에서 처음 글을 쓰거나 식물을 바꿀 때 `ADMIN_TOKEN` 을 한 번 물어본다.
- 날씨 위치를 정하지 않으면 대시보드를 처음 연 곳의 도시(Cloudflare 접속 위치)를 쓴다. `wrangler.jsonc` 의 `vars` 에서 고정할 수 있다.
- 맥 서버의 `data/db.json` 은 옮겨 가지 않는다. 처음에는 Basil 과 Moni 로 시작한다.

```bash
cd server
npm install
npx wrangler login                          # 브라우저에서 Cloudflare 계정 로그인
npx wrangler secret put ADMIN_TOKEN         # 대시보드 관리자 토큰 (openssl rand -hex 16 등)
npx wrangler secret put DEVICE_TOKEN        # 펌웨어 config.h 의 DEVICE_TOKEN 과 같은 값
npx wrangler secret put POE_API_KEY         # Poe 키 (또는 ANTHROPIC_API_KEY)
npx wrangler secret put DISCORD_WEBHOOK_URL # 선택
npx wrangler secret put KMA_SERVICE_KEY     # 선택, 기상청 단기예보
npm run cf:deploy                           # https://planttalk.<계정>.workers.dev
```

- 로컬에서 먼저 보려면 `server/.dev.vars` 에 `ADMIN_TOKEN=…`, `DEVICE_TOKEN=…`, `POE_API_KEY=…` 를 적고 `npm run cf:dev`.
- 펌웨어 `config.h` 의 `SERVER_URL` 을 배포 주소(https)로 바꾸고 다시 올린다.
- 식물 목록과 채팅 기록은 읽을 때 토큰이 필요 없다. 가족만 보게 하려면 Cloudflare Zero Trust Access 로 이메일 인증을 앞에 두고, 센서가 쓰는 `/api/readings` 는 Access 에서 뺀다.
- 무료 플랜으로 충분한 규모다(Durable Object SQLite 저장소는 무료 플랜에서도 쓸 수 있다). Claude 호출 비용은 별도.

### 맥 서버를 Cloudflare Tunnel 로 공개하기

BLE 나 Discord 양방향 대화가 필요하면 맥에서 서버를 그대로 돌리고, Cloudflare Tunnel 로 공개 주소만 붙인다. 공유기 포트를 열 필요가 없다.

1. `brew install cloudflared`
2. `server/.env` 에 `ADMIN_TOKEN` 을 넣고 `DEVICE_TOKEN` 을 기본값에서 바꾼다. 둘 중 하나라도 그대로면 `make tunnel` 이 시작하지 않는다.
3. 터미널 하나에서 `make server`, 다른 터미널에서 `make tunnel`. 로그에 나오는 `https://….trycloudflare.com` 주소를 휴대폰에서 연다. 이 임시 주소는 다시 실행할 때마다 바뀐다.
4. Cloudflare 에 등록한 도메인이 있으면 고정 주소를 쓴다.
   ```bash
   cloudflared tunnel login
   cloudflared tunnel create planttalk
   cloudflared tunnel route dns planttalk plants.example.com
   make tunnel TUNNEL=planttalk
   ```
5. Wi-Fi 센서가 집 밖 서버로 보내야 한다면 펌웨어 `config.h` 의 `SERVER_URL` 을 공개 주소(https)로 바꾼다.

- 식물 목록과 채팅 기록은 읽을 때 토큰이 필요 없다. 주소를 아는 사람은 볼 수 있으니, 가족만 보게 하려면 고정 도메인에 Cloudflare Zero Trust Access(이메일 인증)를 붙인다. 이때 센서가 쓰는 `/api/readings` 경로는 Access 에서 뺀다.

### BLE 수신 (Wi-Fi 없을 때, 선택)

센서가 Wi-Fi에 연결하지 못하면 BLE 모드로 들어가 PlantTalk 서비스를 광고한다. 서버를 센서 근처(약 10m)의 맥에서 돌리면 서버가 센서에 연결하고, 연결이 유지되는 동안 센서가 `BLE_INTERVAL_SEC`(기본 30초)마다 측정값을 보낸다. 받은 값은 Wi-Fi로 받은 것과 똑같이 처리된다.

1. `server/.env`에 `BLE_ENABLED=1`을 넣고 `npm install`로 `@stoprocent/noble`을 설치한다(optional 의존성).
2. `npm start`. 처음 실행할 때 macOS가 터미널의 블루투스 접근을 물어보면 허용한다. 로그에 `[ble] scanning`이 보이면 연결을 기다리는 중이다.
3. 연결되면 센서의 초록 LED가 2번 깜빡이고 서버 로그에 `[ble] <DEVICE_ID> connected`가 찍힌다. 연결이 끊기면 센서가 다시 광고하고 서버가 다시 붙는다.

- 아직 인증이 없다. 근처의 누구나 같은 서비스로 값을 보낼 수 있다.
- BLE 모드에서는 deep sleep을 하지 않아 AA 건전지가 며칠 만에 닳는다. 테스트할 때는 USB 전원을 쓴다.
- 패킷 구조는 `server/src/ble.js` 주석에 있다.

### Discord 단체 채팅 연결 (선택)

기본 채팅방은 대시보드 **대화** 탭의 웹 채팅이다. 메신저처럼 아바타, 시간, 입력 중 표시가 있다. 키보드가 있으면 Enter로 보내고, 휴대폰에서는 전송 버튼으로 보낸다. Discord는 `.env`에 값을 넣을 때만 켜지는 부가 기능이다.

1. [Discord Developer Portal](https://discord.com/developers/applications)에서 봇을 만들고 **Message Content Intent**를 켠다. 그다음 서버에 초대한다(권한: 채널 보기, 메시지 읽기).
2. 식물들이 대화할 채널에서 **설정 → 연동 → 웹후크**를 만들고 URL을 복사한다.
3. `.env`에 `DISCORD_BOT_TOKEN`, `DISCORD_CHANNEL_ID`, `DISCORD_WEBHOOK_URL`을 채운다.

봇은 채널의 사람 메시지를 읽기만 한다. 식물들은 webhook을 통해 각자의 이름과 아바타(`avatarUrl`)로 말한다. 웹 대시보드에서 보낸 메시지도 Discord 채널에 함께 표시된다.

> KakaoTalk 단체방에는 공식 봇 API가 없어서 기본 어댑터에 넣지 않았다. 다른 메신저를 붙이려면 `server/src/messengers/`에 `start` / `sendAsPlant` / `relayOwner`를 구현하고 `index.js`의 `messengers`에 추가하면 된다.

## 펌웨어

### 하드웨어 (Seeed 공식 factory 펌웨어 기준 핀)

| XIAO 핀 | GPIO | 용도 |
|---|---|---|
| D0 | 0 | 배터리 전압 ADC |
| D1 | 1 | 토양 센서 ADC (건조할수록 전압 ↑) |
| D2 | 2 | 버튼 (deep sleep 깨우기) |
| D3 | 21 | 정전용량 센서 구동 PWM 200kHz, 68% |
| D8 / D9 / D10 | 19 / 20 / 18 | 초록 / 빨강 / 노랑 LED |
| - | 3 | RF 스위치 전원 (LOW = 켜짐) |
| - | 14 | 안테나 선택 (HIGH = 외장 U.FL 안테나, factory 펌웨어와 동일) |

### 빌드와 업로드

저장소 루트에서 `make esp` 한 번으로 설정 파일 생성, 빌드, 업로드, 시리얼 로그까지 끝난다. `config.h`가 없으면 BLE 전용(`USE_WIFI 0`, `DEVICE_ID=soil-basil`)으로 만든다. 서버는 `make server`(BLE 수신 켬)로 띄운다. 직접 하려면:

```bash
cd firmware
cp include/config.example.h include/config.h   # Wi-Fi, 서버 주소, DEVICE_TOKEN, DEVICE_ID
pio run -t upload
pio device monitor
```

- `DEVICE_ID`는 대시보드에서 식물의 "센서 기기 ID"에 입력한다. 아직 연결하지 않은 기기가 데이터를 보내면 대시보드에 표시된다.
- Wi-Fi와 BLE를 같이 넣으면 기본 앱 파티션(1.3MB)을 넘기 때문에 `huge_app.csv`(앱 3MB, OTA 없음)를 쓴다.
- ESP32-C6는 Arduino core 3.x가 필요해서 `platformio.ini`에서 [pioarduino](https://github.com/pioarduino/platform-espressif32) 플랫폼을 쓴다.
- 이 펌웨어를 올리면 Seeed factory 펌웨어(ESPHome / Home Assistant 연동)는 지워진다. 되돌리려면 [Seeed 위키](https://wiki.seeedstudio.com/xiao_soil_moisture_sensor/)의 factory 펌웨어를 다시 올린다.

### 동작

- 깨어날 때마다 측정 → LED 1회 표시 → 서버 전송 → 서버가 정한 시간만큼 deep sleep.
- Wi-Fi 전송에 실패하면 BLE 모드로 들어가 리셋할 때까지 머문다. 맥이 연결하면 30초마다, 버튼을 누르면 바로 측정값을 보낸다. BLE도 끈 상태(`USE_BLE 0`)에서 실패하면 빨강 LED가 3번 깜빡이고 15분 뒤 다시 시도한다.
- Wi-Fi가 없는 곳에서는 `config.h`의 `USE_WIFI`를 0으로 두면 바로 BLE 모드로 들어간다.
- **버튼 1번**: 바로 측정하고 전송한다. 서버는 이걸 "주인이 직접 확인했다"는 이벤트로 받아 식물이 한마디 한다.
- **버튼 3번 연속**: 보정(calibration).
  1. 빨강 LED가 깜빡이는 10초 동안 센서를 마른 흙(또는 공기 중)에 둔다.
  2. 초록 LED가 깜빡이는 10초 동안 물을 충분히 준 흙에 꽂는다.
  3. 성공하면 초록 LED가 빠르게 5번 깜빡이고, 값이 NVS에 저장된다.

### 날씨와 아침 인사

- 서버가 30분마다 [Open-Meteo](https://open-meteo.com/)에서 바깥 날씨(지금, 오늘, 내일)를 받아 Claude에게 함께 넘긴다. 식물은 필요할 때 날씨를 대화에 섞고, 주인이 날씨를 물으면 답한다. 화분 자리에서 잰 값이 아니라는 점은 프롬프트에 적어 두었다.
- 매일 7~9시 사이 무작위 시각에 식물이 날씨와 함께 먼저 아침 인사를 한다. 인사한 날짜를 저장해서 서버를 다시 켜도 하루 한 번만 한다.
- 위치는 `.env`의 `WEATHER_LAT` / `WEATHER_LON`. 비워 두면 서버 공인 IP로 도시 단위 위치를 찾는다(ipwho.is, 실패하면 서울). `WEATHER_ENABLED=0`, `MORNING_GREETING=0`으로 끌 수 있다.
- 대기질: 같은 Open-Meteo에서 PM10/PM2.5를 받아 환경부 등급(좋음/보통/나쁨/매우나쁨)으로 넘긴다.
- 기상청 단기예보(선택): `.env`에 `KMA_SERVICE_KEY`(공공데이터포털 "기상청_단기예보 조회서비스" Decoding 키)를 넣으면 동네 단위 예보(오늘·내일 최저/최고, 비 오는 시간, 앞으로 12시간)를 함께 넘긴다.
- 공휴일: date.nager.at(키 없음)에서 공휴일을 받아 오늘·내일이 쉬는 날인지, 다음 공휴일이 언제인지 넘긴다.

### 식물이 쓰는 도구

식물들은 센서 얘기만 하지 않고, 물어보면 직접 찾아서 답하는 봇처럼 움직인다. 위의 날씨·공휴일은 늘 프롬프트에 들어가고, 그걸로 부족할 때 `server/src/tools.js`의 도구를 부른다. 모두 API 키가 필요 없다.

| 도구 | 하는 일 | 출처 |
|---|---|---|
| `get_weather` | 어느 도시든 지금 날씨, 미세먼지, 24시간 예보, 최대 10일 예보 | Open-Meteo |
| `search_wikipedia` | 식물 상식, 장소, 인물 등 사실 확인 | Wikipedia (한국어/영어) |
| `get_holidays` | 한 해의 공휴일 전체 | date.nager.at |
| `get_soil_history` | 흙 수분 변화와 물 준 시각 | 이 서버의 측정값 |

- 도구를 쓰면 답 하나에 Claude 를 여러 번 부른다(도구는 최대 4번 연달아 쓰고, 그다음엔 가진 정보로 답한다).
- 위키백과는 익명 요청 한도가 낮아 가끔 거절된다(429). 그때 식물은 아는 만큼 답하거나 확인하지 못했다고 말한다.
- 새 도구는 `TOOL_DEFINITIONS`에 설명을, `createTools`의 `handlers`에 함수를 추가하면 된다.
- 잎 전극 신호가 크게 변하면 그 식물이 먼저 말을 걸지만, 신호 얘기 대신 날씨 같은 쓸모 있는 얘기를 꺼낸다. 4시간에 한 번까지만이고(`touch.js`의 `SPEAK_GAP_MS`), 할 말이 없으면 조용히 넘어간다.

## 확장 아이디어

- 물 주기 알림: `dry` 상태가 일정 시간 이상 계속되면 식물이 다시 조른다.
- 일일 요약: 하루 한 번 식물들이 그날의 상태를 수다처럼 정리한다.
