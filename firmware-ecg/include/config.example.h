// config.h 로 복사한 뒤 값을 채운다. config.h 는 git 에 올라가지 않는다.
#pragma once

#define WIFI_SSID "your-ssid"
#define WIFI_PASSWORD "your-password"

// Supabase 대시보드 > Project Settings > API 의 Project URL 과 anon(public) key
#define SUPABASE_URL "https://xxxxxxxx.supabase.co"
#define SUPABASE_ANON_KEY "eyJ..."
#define SUPABASE_TABLE "ecg_batches"

#define DEVICE_ID "plant-01"

// 배선 (캔버스 배선도 기준). 다르게 납땜했다면 여기만 고친다.
// OUTPUT 은 반드시 ADC1 핀(D0~D2). D3 는 Wi-Fi 중에 읽히지 않는다.
#define PIN_ECG_OUT D1   // GPIO3
#define PIN_LO_PLUS D7   // GPIO20
#define PIN_LO_MINUS D10 // GPIO10

// 식물 신호: 1kHz 로 읽어 0.1초 평균(10Hz)으로 정리한다. 아래는 업로드와 이벤트 감지 설정
#define CHUNK_SECONDS 10    // 이만큼 묶어 plant_signal_chunks 에 한 행으로 저장
#define EVENT_K 5.0f        // 평소 흔들림의 몇 배를 넘으면 이벤트인지 (작을수록 민감)
#define EVENT_MIN_MV 30.0f  // 이보다 작은 변화는 이벤트로 보지 않는다

// 실시간 그래프/표정: PlantTalk 서버(Cloudflare Worker) 주소와 서버의 DEVICE_TOKEN. 지우면 실시간 전송을 끈다
#define LIVE_HOST "planttalk.example.workers.dev"
#define LIVE_TOKEN "server/.env 의 DEVICE_TOKEN"

// 1 이면 시리얼로 신호/기준선/문턱을 출력 (Arduino 시리얼 플로터로 확인)
#define SERIAL_PLOT 0
