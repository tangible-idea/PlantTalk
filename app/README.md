# PlantTalk 모바일 앱 (Capacitor)

배포된 웹(https://planttalk.mark-tangible.workers.dev)을 iOS·Android 앱으로 감싼다.
화면과 기능은 `server/public/index.html` 하나에 있고, 웹을 배포하면 앱도 바로 바뀐다(앱을 다시 빌드할 필요 없음).

- 앱 안에서만: 노치·홈 표시줄 안전 영역, 세로 고정, 꾹 눌러 선택 막기(말풍선·입력칸은 가능),
  앱으로 돌아오면 바로 새 메시지 받기, Android 뒤로 가기(설정 창 → 대화 탭 → 앱 내리기)
- 인터넷이 안 되면 `www/offline.html` 을 보여 준다.

## 준비

Node 24 이상(Capacitor 9), Xcode(iOS), Android Studio(Android).

```bash
cd app
npm install
npx cap sync
```

## 실행

```bash
npm run ios        # 시뮬레이터/기기 고르기. iOS 17.0 시뮬레이터는 Xcode 26 빌드가 안 뜨니 iOS 18 이상을 쓴다
npm run android
npm run open:ios   # Xcode 로 열어 서명(Team) 설정 후 실제 아이폰에 설치
npm run open:android
```

Android 디버그 APK: `cd android && ./gradlew assembleDebug` → `android/app/build/outputs/apk/debug/app-debug.apk`

## 아이콘·스플래시

`assets/` 의 PNG 로 만든다. 그림을 바꾸려면 `scripts/make-icons.py` 를 고쳐 다시 그린 뒤:

```bash
uv run --with pillow python scripts/make-icons.py assets
npm run assets
```

## 설정

`capacitor.config.json`
- `server.url`: 앱이 여는 주소. 서버 주소가 바뀌면 여기와 `www/offline.html` 의 "다시 시도" 주소를 같이 바꾼다.
- `appId`: `com.planttalk.app` (스토어에 올리기 전에 정한다. 바꾸면 `npx cap sync` 후 네이티브 프로젝트도 맞춰야 한다)
