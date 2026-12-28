# PlantTalk 작업용 단축 명령
#   make esp          펌웨어 빌드 + 업로드 + 시리얼 로그 (Ctrl+C 로 종료)
#   make esp-build    빌드만
#   make esp-upload   빌드 + 업로드
#   make esp-monitor  시리얼 로그만
#   make ecg          심전도 펌웨어(firmware-ecg, XIAO ESP32C3) 빌드 + 업로드 + 시리얼 로그
#   make ecg-build    심전도 펌웨어 빌드만
#   make server       서버 실행 (BLE 수신 켬)
#   make test         서버 테스트
#   make ios          iOS 앱(app/)을 빌드해서 USB 로 연결된 실제 아이폰에 설치하고 실행
#   make tunnel      Cloudflare Tunnel 로 서버를 인터넷에 공개 (make server 와 다른 터미널에서)
#
# 포트는 자동으로 찾는다. 여러 개 꽂혀 있으면 직접 지정: make esp PORT=/dev/cu.usbmodem2101

PIO ?= $(HOME)/.platformio/penv/bin/pio
FW := firmware
CONFIG := $(FW)/include/config.h
PORT ?= $(firstword $(wildcard /dev/cu.usbmodem*))

.PHONY: ios esp esp-build esp-upload esp-monitor esp-port ecg ecg-build ecg-upload server test tunnel

esp: esp-upload esp-monitor

# config.h 가 없으면 예제에서 만든다. Wi-Fi 정보가 없으니 BLE 전용(USE_WIFI 0)으로 둔다.
$(CONFIG):
	cp $(FW)/include/config.example.h $@
	sed -i '' 's/#define USE_WIFI 1/#define USE_WIFI 0/' $@
	@echo ">> $@ 를 만들었습니다 (BLE 전용, DEVICE_ID=soil-basil). Wi-Fi 를 쓰려면 이 파일을 고치세요."

esp-build: $(CONFIG)
	cd $(FW) && $(PIO) run

esp-port:
	@if [ -z "$(PORT)" ]; then \
		echo ">> 센서 USB 포트를 찾지 못했습니다 (/dev/cu.usbmodem*)."; \
		echo "   - 데이터 전송이 되는 USB-C 케이블인지 확인"; \
		echo "   - 안 되면 BOOT 버튼을 누른 채 USB 를 꽂고 다시 make esp"; \
		exit 1; \
	fi
	@echo ">> 포트: $(PORT)"

esp-upload: $(CONFIG) esp-port
	cd $(FW) && $(PIO) run -t upload --upload-port $(PORT) || { \
		echo ">> 업로드 실패. BOOT 버튼을 누른 채 USB 를 다시 꽂고 make esp 를 다시 실행하세요."; \
		echo "   (부트로더 모드로 올렸다면 업로드 후 USB 를 뺐다 꽂거나 RESET 을 눌러야 실행됩니다)"; \
		exit 1; }

# 터미널이면 pio monitor, 아니면(Claude Code 의 ! 등) MONITOR_SECS 초 동안 로그만 읽는다.
MONITOR_SECS ?= 40
esp-monitor: esp-port
	@sleep 2  # 업로드 직후 리셋되며 포트가 다시 잡힐 때까지 기다린다
	@if [ -t 0 ]; then \
		cd $(FW) && $(PIO) device monitor --port $(PORT); \
	else \
		echo ">> $(MONITOR_SECS)초 동안 시리얼 로그를 읽습니다"; \
		$(dir $(PIO))python $(FW)/monitor.py $(PORT) $(MONITOR_SECS); \
	fi

# ---- 심전도 (XIAO ESP32C3 + AD8232 -> Supabase) ----
ECG := firmware-ecg
ECG_CONFIG := $(ECG)/include/config.h

$(ECG_CONFIG):
	cp $(ECG)/include/config.example.h $@
	@echo ">> $@ 를 만들었습니다. Wi-Fi 와 Supabase 값을 채운 뒤 다시 실행하세요."; exit 1

ecg-build: $(ECG_CONFIG)
	cd $(ECG) && $(PIO) run

ecg-upload: $(ECG_CONFIG) esp-port
	cd $(ECG) && $(PIO) run -t upload --upload-port $(PORT) || { \
		echo ">> 업로드 실패. BOOT 버튼을 누른 채 USB 를 다시 꽂고 make ecg 를 다시 실행하세요."; exit 1; }

ecg: ecg-upload
	@sleep 2
	@if [ -t 0 ]; then \
		cd $(ECG) && $(PIO) device monitor --port $(PORT); \
	else \
		echo ">> $(MONITOR_SECS)초 동안 시리얼 로그를 읽습니다"; \
		$(dir $(PIO))python $(FW)/monitor.py $(PORT) $(MONITOR_SECS); \
	fi

server:
	cd server && { [ -d node_modules ] || npm install; } && BLE_ENABLED=1 npm start

test:
	cd server && npm test

# Cloudflare Tunnel. 맥에서 돌고 있는 서버를 공개 주소로 연결한다. 공유기 포트를 열 필요가 없다.
#   TUNNEL 을 비워 두면 계정 없이 임시 주소(*.trycloudflare.com)를 받는다. 다시 실행하면 주소가 바뀐다.
#   고정 도메인은 README "Cloudflare 로 공개하기" 참고 후 make tunnel TUNNEL=planttalk
TUNNEL ?=
SERVER_PORT ?= 8787
tunnel:
	@command -v cloudflared >/dev/null || { echo ">> cloudflared 가 없습니다: brew install cloudflared"; exit 1; }
	@grep -Eq '^ADMIN_TOKEN=.+' server/.env 2>/dev/null || { \
		echo ">> server/.env 에 ADMIN_TOKEN 을 먼저 넣으세요. 비어 있으면 누구나 식물을 바꾸고 Claude 를 호출할 수 있습니다."; \
		echo "   예: echo ADMIN_TOKEN=$$(openssl rand -hex 16) >> server/.env  (그다음 make server 재시작)"; \
		exit 1; }
	@grep -Eq '^DEVICE_TOKEN=.+' server/.env && ! grep -Eq '^DEVICE_TOKEN=change-me$$' server/.env || { \
		echo ">> server/.env 의 DEVICE_TOKEN 을 기본값에서 바꾸세요 (펌웨어 config.h 와 같은 값)."; \
		exit 1; }
	@if [ -n "$(TUNNEL)" ]; then \
		cloudflared tunnel --url http://localhost:$(SERVER_PORT) run $(TUNNEL); \
	else \
		cloudflared tunnel --url http://localhost:$(SERVER_PORT); \
	fi

# ---- iOS 앱 (Capacitor, app/) -> 연결된 실제 아이폰에 설치 ----
# 연결된 기기가 여러 대면 IOS_DEVICE=<이름 일부 또는 UDID> 로 고른다. 예: make ios IOS_DEVICE=iPhone16
# 아이폰은 USB 로 연결하고 잠금을 푼 상태여야 한다. 처음 설치 뒤에는
# 설정 > 일반 > VPN 및 기기 관리 에서 개발자 앱을 신뢰해야 실행된다.
IOS_DEVICE ?=
IOS_BUNDLE := com.planttalk.app
IOS_LIST := $(or $(TMPDIR),/tmp)/planttalk-devices.json
# Capacitor 9 는 Node 24 이상이 필요하다. nvm 에 24 가 있으면 그것을 쓴다.
NODE24 := $(lastword $(sort $(wildcard $(HOME)/.nvm/versions/node/v24.*/bin)))

ios:
	@export PATH="$(if $(NODE24),$(NODE24):)$$PATH"; cd app && { [ -d node_modules ] || npm install; } && npx cap sync ios
	@xcrun devicectl list devices --json-output "$(IOS_LIST)" >/dev/null 2>&1 || true
	@set -e; \
	INFO=$$(python3 -I app/scripts/ios-device.py "$(IOS_LIST)" "$(IOS_DEVICE)") || { \
		echo ">> 연결된 아이폰을 찾지 못했습니다. USB 로 연결하고 잠금을 푼 뒤 '이 컴퓨터를 신뢰'를 누르세요."; \
		echo "   (여러 대면 make ios IOS_DEVICE=이름일부)"; exit 1; }; \
	set -- $$INFO; UDID=$$1; CORE=$$2; echo ">> 기기: $$3 ($$UDID)"; \
	cd app/ios/App && xcodebuild -project App.xcodeproj -scheme App -configuration Debug \
		-destination "id=$$UDID" -derivedDataPath ../DerivedData -allowProvisioningUpdates build -quiet; \
	xcrun devicectl device install app --device $$CORE ../DerivedData/Build/Products/Debug-iphoneos/App.app; \
	xcrun devicectl device process launch --device $$CORE --terminate-existing $(IOS_BUNDLE)
