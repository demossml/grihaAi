#!/usr/bin/env bash
# R-17 production voice smoke test.
#
# Verifies a running Griha API with local STT/TTS enabled:
#   1. GET /api/app/meta -> features.serverStt === true && features.serverTts === true
#   2. 3 Russian audio samples  -> POST /api/app/voice/transcribe -> non-empty text
#   3. 3 Russian texts          -> POST /api/app/voice/tts         -> WAV bytes
# Prints latency for every call (record it in docs/VOICE-STT-SETUP.md).
#
# Usage:
#   GRIHA_APP_URL=http://127.0.0.1:8787 \
#   GRIHA_COOKIE="griha_app_session=..." \
#   bash scripts/voice-smoke.sh [audio-dir] [out-dir]
#
# On a dev-mode server (GRIHA_DEV_MODE=1) set GRIHA_DEV_LOGIN=1 to obtain a session
# automatically via POST /api/app/auth/dev-login.
# Audio samples: 3 files (*.ogg|*.wav|*.mp3|*.m4a) in [audio-dir] (default:
# scripts/voice-smoke-audio). Texts can be overridden with VOICE_SMOKE_TEXTS
# (pipe-separated).
set -euo pipefail

APP_URL="${GRIHA_APP_URL:-http://127.0.0.1:8787}"
AUDIO_DIR="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/voice-smoke-audio}"
OUT_DIR="${2:-./voice-smoke-out}"
COOKIE="${GRIHA_COOKIE:-}"
TEXTS_RAW="${VOICE_SMOKE_TEXTS:-Напомни мне завтра в десять утра позвонить Ивану.|Создай задачу подготовить отчёт к пятнице.|Покажи список моих задач на сегодня.}"
IFS='|' read -r -a TEXTS <<< "$TEXTS_RAW"
mkdir -p "$OUT_DIR"

fail=0
echo "== 1. /api/app/meta"
META="$(curl -fsS --max-time 10 "$APP_URL/api/app/meta" || true)"
if ! printf '%s' "$META" | grep -q '"serverStt":true'; then
  echo "FAIL: features.serverStt is not true (env GRIHA_STT_PROVIDER=local, GRIHA_STT_PYTHON, GRIHA_STT_SCRIPT)" >&2
  fail=1
fi
if ! printf '%s' "$META" | grep -q '"serverTts":true'; then
  echo "FAIL: features.serverTts is not true (env GRIHA_TTS_PROVIDER=local, GRIHA_PIPER_BIN, GRIHA_PIPER_MODEL)" >&2
  fail=1
fi
printf '%s\n' "$META" | head -c 600; echo

if [ -z "$COOKIE" ] && [ "${GRIHA_DEV_LOGIN:-0}" = "1" ]; then
  COOKIE_HEADER="$(curl -fsS -D - -o /dev/null --max-time 10 -X POST "$APP_URL/api/app/auth/dev-login" -H 'Content-Type: application/json' -d '{}' | tr -d '\r' | awk -F': ' 'tolower($1)=="set-cookie"{print $2}' | cut -d';' -f1 | head -1)"
  COOKIE="${COOKIE_HEADER:-}"
fi
if [ -z "$COOKIE" ]; then
  echo "FAIL: no session cookie (set GRIHA_COOKIE=... or GRIHA_DEV_LOGIN=1 on a dev server)" >&2
  exit 1
fi

echo "== 2. STT: 3 audio files from $AUDIO_DIR"
mapfile -t AUDIOS < <(find "$AUDIO_DIR" -maxdepth 1 -type f \( -iname '*.ogg' -o -iname '*.wav' -o -iname '*.mp3' -o -iname '*.m4a' \) 2>/dev/null | sort | head -3)
if [ "${#AUDIOS[@]}" -lt 3 ]; then
  echo "FAIL: need at least 3 audio samples in $AUDIO_DIR (put 3 short Russian .ogg/.wav files there)" >&2
  fail=1
else
  for audio in "${AUDIOS[@]}"; do
    start_ms="$(date +%s%3N 2>/dev/null || date +%s000)"
    RESP="$(curl -fsS --max-time 180 -X POST "$APP_URL/api/app/voice/transcribe" -H "Cookie: $COOKIE" -F "audio=@$audio" || true)"
    end_ms="$(date +%s%3N 2>/dev/null || date +%s000)"
    text="$(printf '%s' "$RESP" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).text||""))}catch{process.stdout.write("")}})')"
    ms=$((end_ms - start_ms))
    if [ -z "$text" ]; then
      echo "FAIL: STT returned no text for $audio (${ms} ms): $RESP" >&2
      fail=1
    else
      echo "OK  STT $(basename "$audio"): ${ms} ms -> ${text:0:120}"
    fi
  done
fi

echo "== 3. TTS: 3 texts"
i=0
for text in "${TEXTS[@]}"; do
  i=$((i + 1))
  out="$OUT_DIR/tts-$i.wav"
  start_ms="$(date +%s%3N 2>/dev/null || date +%s000)"
  HTTP_CODE="$(curl -sS --max-time 120 -o "$out" -w '%{http_code}' -X POST "$APP_URL/api/app/voice/tts" -H "Cookie: $COOKIE" -H 'Content-Type: application/json' --data "$(node -e 'process.stdout.write(JSON.stringify({text: process.argv[1], format: "wav"}))' "$text")" || true)"
  end_ms="$(date +%s%3N 2>/dev/null || date +%s000)"
  ms=$((end_ms - start_ms))
  size="$(wc -c < "$out" 2>/dev/null || echo 0)"
  riff="$(head -c 4 "$out" 2>/dev/null || true)"
  if [ "$HTTP_CODE" != "200" ] || [ "$size" -lt 44 ] || [ "$riff" != "RIFF" ]; then
    echo "FAIL: TTS #$i http=$HTTP_CODE size=$size riff=${riff:-none} (${ms} ms)" >&2
    fail=1
  else
    echo "OK  TTS #$i: ${ms} ms, ${size} bytes -> $out"
  fi
done

if [ "$fail" -ne 0 ]; then
  echo "VOICE SMOKE FAILED" >&2
  exit 1
fi
echo "VOICE SMOKE OK (record latencies in docs/VOICE-STT-SETUP.md)"
