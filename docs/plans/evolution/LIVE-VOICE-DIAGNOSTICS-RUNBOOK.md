# Live voice diagnostics runbook

## Разбор инцидента 2026-12-27: «живой» подключился, но ответа нет

Симптомы из PWA-лога:
- `session.ready` seq=1 пришёл, WebSocket и AudioWorklet работают;
- идут `audio.normalized`, `vad.speech_started/stopped`, `transcript.partial`;
- `transcript.final` / `turn.created` / `assistant.*` / `tts.*` отсутствуют;
- все `transcript.partial` имеют один и тот же старый `utteranceId`.

Причина: старый `stt_stream.py` синхронно читал JSONL и блокировался на каждом `partial`
(faster-whisper на CPU). Сервер отправлял `partial` каждые 500 мс, очередь в stdin росла,
`end` и новый `start` не обрабатывались, `final` не возвращался; аудио нового utterance
отбрасывалось или попадало в старый буфер.

Исправлено:
- `stt_stream.py`: основной поток читает stdin без блокировки на инференсе; partials
  объединяются (coalesce), у каждого `utteranceId` свой буфер; `final` имеет приоритет над
  очередью partial; partial по умолчанию использует `tiny`, если live-модель другая;
- `streaming-stt.ts`: несколько pending final по `utteranceId`, throttle partial (≤1 в полёте,
  ≥750 мс между запросами), в `stt.final` логируются `model`, `audioMs`, `durationMs`, `rtf`;
- `audio.normalized` больше не шлётся в PWA каждые 0.5 с; убран ложный `live.stop` при старте.

Проверка после деплоя (обязательно):
1. В `ready` от stt_stream: `model=base`, `partialModel=tiny`, `partialEnabled=true`.
2. В `GET /api/app/voice-live/diagnostics` или journalctl: после речи есть `stt.final` с полями
   `model`, `audioMs`, `durationMs`, `rtf`, затем `turn.commit` / `turn.created`.
3. В PWA-диагностике: `stt.final` и `turn.created` приходят; partial больше не повторяет старый
   `utteranceId` после нового `vad.speech_started`.
4. Если `stt.final` идёт > 2 с или `rtf >= 1`: `GRIHA_STT_LIVE_MODEL=tiny`,
   `GRIHA_STT_PARTIAL_ENABLED=0` и повторный замер.

## Второй фикс: VAD больше не режет фразу на куски (2026-12-27)

После включения partial-фикса подтвердилось: `speechThreshold=0.02` на микрофоне MacBook с шумом
~0.02 RMS даёт ложные срабатывания и дробит одну фразу на 5 utterance.

Изменено:
- `DEFAULT_VAD_CONFIG` в `audio.ts`: `speechThreshold=0.035`, `minSpeechMs=180`,
  `endpointSilenceMs=500`, `noiseFloorMax=0.08`;
- дефолты приведены к практикам конкурентов: VAD stop 500 мс (как OpenAI server_vad), dynamic endpointing 300–3000 мс (LiveKit basic agent), adaptive interruption с `minWords=0` и false-interruption 2000 мс (LiveKit default; можно снизить `GRIHA_LIVE_FALSE_INTERRUPTION_MS=1000` при быстром STT), без озвучивания filler по умолчанию (`GRIHA_LIVE_FILLER_TTS=1` — опционально), TTS чанки по 160 символов для быстрого первого звука;
- добавлен `resolveLiveVadConfig(env)`: `GRIHA_LIVE_VAD_SPEECH_THRESHOLD`,
  `GRIHA_LIVE_VAD_MIN_SPEECH_MS`, `GRIHA_LIVE_VAD_ENDPOINT_MS`,
  `GRIHA_LIVE_VAD_NOISE_MULTIPLIER`, `GRIHA_LIVE_VAD_NOISE_FLOOR_MAX`;
- `live-session.ts` больше не перезаписывает endpoint silence на 500ms после первого utterance.

Проверка:
1. После деплоя с `GRIHA_STT_PARTIAL_ENABLED=0`: «Живой» → фраза → должна получиться
   **одна** последовательность `vad.speech_started` → `vad.speech_stopped` → `stt.final` →
   `turn.created` → `assistant.*` → `tts.*`.
2. Затем включить `GRIHA_STT_PARTIAL_ENABLED=1` (non-blocking worker уже в коде):
   partial должен обновляться во время речи, а `stt.final` — приходить сразу после тишины,
   без зависания. Если на этом хосте final задерживается > 2 с — оставить
   `GRIHA_STT_PARTIAL_ENABLED=0` и `GRIHA_STT_LIVE_MODEL=tiny`.
3. Если фраза всё ещё дробится: поднять `GRIHA_LIVE_VAD_ENDPOINT_MS` до 900–1000,
   `GRIHA_LIVE_VAD_SPEECH_THRESHOLD` до 0.04–0.05.

## Что уже есть в коде

- Backend: `GET /api/app/voice-live/diagnostics?limit=200` (capabilities, health STT/TTS, worker, transport, последние 800 структурированных событий в памяти).
- Backend ring + stdout: тег `griha-live`, стадии `ws.upgrade_rejected/accepted`, `session.start/ready/close`, `stt.*`, `vad.*`, `turn.*`, `tts.*`, `barge_in`, `approval.*`, `tool.*`, `transport.*`, `webrtc.*`.
- Frontend: панель «Диагностика живого диалога» в композере, `window.__grihaLiveDiagnostics`, console-префикс `[GrihaLive]`, кнопки «Копировать» / «Отправить инженеру».
- Frontend -> backend: `POST /api/app/voice-live/client-diagnostics`; ошибки/предупреждения клиента дополнительно уходят в Evolution как `runtime.exception` (`component=voice.live.client`), если Evolution настроен.
- Секреты, Bearer/токены и cookie-значения редактируются; raw PCM и сырое аудио не пишутся.
- Env: `GRIHA_LIVE_DIAGNOSTICS=1` (default), `GRIHA_LIVE_DIAG_LEVEL=info|debug`.

## Инженеру: сбор диагностики

1. Обновить код и пересобрать:

```bash
git fetch origin && git checkout main && git pull --ff-only origin main
npm ci
npm run build
systemctl --user restart griha-api.service griha-evolution.service
```

2. Проверить env (секреты не печатать):

```bash
systemctl --user cat griha-api.service | grep -E 'GRIHA_SECRETARY_REALTIME|GRIHA_LIVE_|EVOLUTION_'
systemctl --user is-active griha-api.service grisha-evolution.service
curl -s https://mini.67coffee.ru/api/app/meta
```

3. Проверить серверную диагностику (cookie владельца/админа):

```bash
curl -s -b "griha_app_session=$COOKIE" \
  'https://mini.67coffee.ru/api/app/voice-live/diagnostics?limit=200' | jq .
```

Смотреть:
- `config.realtimeVoice`, `config.workerStarted`, `health.streamingStt.health.ok`;
- `recent` на стадии `ws.upgrade_rejected` (статус и reason), `stt.error`, `turn.decision`, `tts.error`, `transport.*`.

4. Попросить владельца нажать «Живой», сказать фразу, перебить и остановить. Затем собрать:

```bash
journalctl --user -u griha-api.service --since '10 minutes ago' --no-pager \
  | grep -E 'griha-live|voice/live|live voice|streaming_stt|tts' | tail -n 500
```

В браузере: открыть «Диагностика живого диалога», нажать «Копировать» или выполнить в консоли:

```js
copy(window.__grihaLiveDiagnostics.text())
```

Файл с логами приложить к обращению. В логах не должно быть секретов.

5. Если серверный/браузерный лог не объясняет причину — передать в Evolution:

```bash
# создать finding вручную из лога
curl -s -X POST http://127.0.0.1:4100/api/v2/findings \
  -H "Authorization: Bearer $EVOLUTION_AGENT_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"fingerprint":"live-voice:prod:diagnostic","title":"Live voice failure","summary":"<краткое описание>","severity":"ERROR","finding_category":"runtime_reliability","module":"voice.live","commit_sha":"<sha>"}'
```

Затем `POST /api/v2/findings/{finding_id}/investigations` и следить за `GET /api/v2/investigations/{run_id}`. Для автоматического разбора в `evolution.env` должны быть `EVOLUTION_LLM_API_KEY` (или `DEEPSEEK_API_KEY`) и в drop-in API — `EVOLUTION_ENABLED=1`, `EVOLUTION_URL=http://127.0.0.1:4100`, `EVOLUTION_INGEST_TOKEN`.

## Типичные причины

- `ws.upgrade_rejected 404 realtime_voice_disabled` — нет `GRIHA_SECRETARY_REALTIME=1`.
- `ws.upgrade_rejected 503 streaming_stt_unavailable` — `streamingStt.healthCheck` не ok (Python/модель/путь).
- `ws.upgrade_rejected 503 worker_not_started` — TurnWorker не запущен.
- `ws.upgrade_rejected 403 origin_not_allowed` — origin не в `GRIHA_LIVE_ALLOWED_ORIGINS`/proxy header.
- `ws.upgrade_rejected 401/403` — cookie/роль.
- `stt.error` / `tts.error` в recent — конкретный провайдер/локальный процесс.
- `send.no_transport` / `transport.lost` в PWA — сеть/WebSocket/WebRTC handshake.
- `session.ready` не пришёл, но `ws.open` есть — сервер не завершил `startSession`; смотреть `stt.*`, `session.start`, `ws.message_error`.
