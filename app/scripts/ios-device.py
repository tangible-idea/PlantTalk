#!/usr/bin/env python3
"""연결된 실제 아이폰 한 대를 골라 "UDID CoreDevice-ID 이름" 한 줄로 출력한다. 없으면 종료 코드 1.

usage: ios-device.py <devicectl --json-output 파일> [이름 일부 또는 UDID]
"""
import json
import sys

path = sys.argv[1]
query = (sys.argv[2] if len(sys.argv) > 2 else "").lower()

for d in json.load(open(path))["result"]["devices"]:
    hw, dev = d["hardwareProperties"], d["deviceProperties"]
    if d.get("connectionProperties", {}).get("tunnelState") == "unavailable":
        continue
    if hw.get("platform") != "iOS":
        continue
    if query and query not in dev["name"].lower() and query not in hw["udid"].lower():
        continue
    print(hw["udid"], d["identifier"], dev["name"].replace(" ", "_"))
    sys.exit(0)
sys.exit(1)
