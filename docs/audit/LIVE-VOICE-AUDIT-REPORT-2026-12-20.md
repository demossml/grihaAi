# Отчёт аудита режима Live Voice (WebSocket-стриминг голоса)

Дата: 2026-12-20
Аудируемый снимок: `main` = `fecdaec` (`feat(live-voice): add streaming WebSocket voice pipeline with VAD, STT, controller and PWA worklet`)
План: [LIVE-VOICE-AUDIT-PLAN-2026-12-20.md](./LIVE-VOICE-AUDIT-PLAN-2026-12-20.md)

## 1. Итог

Код конвейера Live Voice **механически работает на mock-провайдерах** (unit/integration/E2E зелёные), но **реальный production-режим не доказан и, судя по конфигурации, почти наверняка не запущен**. Главные причины «ничего не работает»:

1. **P0 — фича по умолчанию выключена и не описана в deploy-примерах.** `GRIHA_SECRETARY_REALTIME=1` отсутствует в `deploy/griha-api.service` и `deploy/griha-ai.env.example`; `docs/VOICE-STT-SETUP.md` его тоже не содержит. Без него `/api/app/meta` отдаёт `realtimeVoice=false`, и PWA вообще не показывает кнопку «Живой».
2. **P0 — локальный STT не имеет корректно описанного пути запуска.** В `deploy/griha-ai.env.example` указан несуществующий/неправильный относительный `GRIHA_STT_SCRIPT=apps/agent/scripts/transcribe.py`, а API работает с `WorkingDirectory=/home/admingimolost/grihaAi/apps/api`. `GRIHA_STT_STREAM_SCRIPT` в примерах отсутствует. Если инженер скопировал пример, `stt_stream.py`/`faster-whisper` не запускаются.
3. **P0 — `/api/app/meta` врёт о готовности локального STT.** При `GRIHA_STT_PROVIDER=local` с отсутствующим `faster-whisper` сервер всё равно отдаёт `realtimeVoice: true, liveStt: true, serverStt: true`. PWA разрешает «Живой», WebSocket открывается, приходит `session.ready`, а STT-процесс падает с `faster-whisper is not installed`; пользователь видит активный «Живой диалог», но транскрипта и ответа нет.
4. **P1 — нет проверки live-возможностей в `/ready`.** Сервер может быть `status: ready`, хотя `stt_stream.py`, `faster-whisper`, Piper или WebSocket ingress неработоспособны.
5. **P1 — WebSocket Origin-проверка зависит от сохранения Host за прокси.** Браузер всегда шлёт `Origin`; при простом reverse proxy, который меняет `Host` на `127.0.0.1:8787`, и незаданном `GRIHA_LIVE_ALLOWED_ORIGINS` upgrade отклоняется 403. В prompt инженеру это было, но в `deploy/griha-ai.env.example` переменной нет.
6. **P1 — `faster-whisper` загружается отдельным процессом на каждую WebSocket-сессию.** Глобального лимита нет (только 2 на пользователя). При сервере на 1–2 ГБ две сессии могут съесть всю память и убить API.
7. **P1 — PWA Live Voice не очищает состояние turn при остановке.** `stopLiveVoice()` сбрасывает сокет/микрофон, но не сбрасывает `state.sending`, `state.turnId`, `state.streamingText`; после остановки во время ответа composer может остаться в состоянии «отправляется».
8. **P1 — E2E Live Voice проверяет только открытие WebSocket.** Тест `e2e/secretary.spec.ts:205-216` не проверяет ни одного `audio.chunk`, `transcript.final`, `assistant.final`, `tts.chunk` и barge-in. Он зелёный даже если STT/TTS не работают.
9. **P2 — capability-проверка WebSocket неполная:** проверяется только сессия cookie, а не `voice` capability; `viewer` с `voice.read` может открыть live WebSocket.
10. **P2 — `startTimer` снимается любым сообщением, включая `ping`, до `session.start`; клиент может держать сессию без старта дольше 10 секунд.**

## 2. Что проверено

### 2.1. Статический разбор
- `apps/api/src/app/voice/live/protocol.ts`: формат PCM16 16 kHz, base64, сообщения.
- `apps/api/src/app/voice/live/audio.ts`: `PcmNormalizer`, `VadSegmenter`, RMS, pre-roll, endpoint, partial interval.
- `apps/api/src/app/voice/live/streaming-stt.ts`: `Mock`, `Buffered`, `LocalStreamingSttProvider`, factory.
- `apps/api/src/app/voice/live/live-session.ts`: `session.start`, VAD→STT, turn/queue/steer/interrupt, watcher, filler, TTS, barge-in.
- `apps/api/src/app/voice/live/ws.ts`: upgrade-auth, cookie, Origin, лимиты, close/error.
- `apps/api/src/index.ts`: встраивание HTTP server + `attachLiveVoiceWebSocket`; `/ready`.
- `apps/api/src/app/index.ts`: `createStreamingSttProviderFromEnv`, `features`, `streamingStt` lifecycle.
- `apps/secretary/src/app.ts` и `apps/secretary/public/live-pcm-worklet.js`: AudioWorklet PCM16, WS lifecycle, playback, barge-in.
- `apps/agent/scripts/stt_stream.py`: JSONL-мост faster-whisper.
- `deploy/griha-api.service`, `deploy/griha-ai.env.example`, `docs/VOICE-STT-SETUP.md`.
- `e2e/secretary.spec.ts`, `apps/api/src/live-voice.test.ts`.

### 2.2. Запущенные проверки
- `npm test -w @griha/api` — **192/192 pass**, включая `live-voice.test.ts` (mock STT/TTS, WebSocket auth, полный turn).
- `npm run test:e2e` — **12/12 pass** (live-voice E2E проверяет только WS open/UI).
- `npm run typecheck` — **40/40**, `npm run lint` — OK, `npm run build` — **24/24**.
- Ручной `tsx apps/api/src/index.ts` и `node --import tsx src/index.ts`: `/api/app/meta` с mock STT/TTS отдаёт `realtimeVoice=true/liveStt=true`, WebSocket открывается с cookie.
- Ручной браузерный probe (Playwright + Chrome fake media + mock STT/TTS):
  - приходит `session.ready`;
  - PWA отправляет `audio.chunk` (PCM16 16 kHz);
  - приходит `audio.normalized`;
  - при тихом fake-media нет `transcript.final` (ожидаемо — VAD не сработал);
  - page errors: только ожидаемый 401 до логина.
- Ручной запуск `python3 apps/agent/scripts/stt_stream.py --model small --language ru`:
  - `{"type": "error", "error": "faster-whisper is not installed. pip install -r apps/agent/scripts/requirements.txt"}`, exit 1.
- Ручной запуск API с `GRIHA_STT_PROVIDER=local` и отсутствующим faster-whisper:
  - `/api/app/meta` выдаёт `realtimeVoice: true, liveStt: true, serverStt: true` (ложноположительно).
- Проверка `deploy/griha-api.service`: `WorkingDirectory=/home/admingimolost/grihaAi/apps/api`, `EnvironmentFile=-/home/admingimolost/grihaAi/.env`; `GRIHA_SECRETARY_REALTIME` отсутствует.
- Проверка `deploy/griha-ai.env.example`: есть `GRIHA_STT_PROVIDER=local`, `GRIHA_STT_SCRIPT=apps/agent/scripts/transcribe.py`, `GRIHA_STT_PYTHON=.venv-stt/bin/python3`; нет `GRIHA_SECRETARY_REALTIME`, нет `GRIHA_STT_STREAM_SCRIPT`.
- Проверка `docs/VOICE-STT-SETUP.md`: инструкция использует `GRIHA_STT_SCRIPT=/path/to/repo/apps/agent/scripts/stt_local.py` и не содержит `GRIHA_SECRETARY_REALTIME`/`GRIHA_STT_STREAM_SCRIPT`; статус на 2026-12-19 `BLOCKED`.

## 3. Находки по severity

### P0-1. Нет актуального production-контракта env для Live Voice
**Файлы:** `deploy/griha-api.service:18-24`, `deploy/griha-ai.env.example:26-32`, `docs/VOICE-STT-SETUP.md:108-119`, `apps/api/src/app/index.ts:106-110`.
**Симптом:** в сервисе и примерах не описаны `GRIHA_SECRETARY_REALTIME=1`, `GRIHA_STT_STREAM_SCRIPT`, `GRIHA_LIVE_ALLOWED_ORIGINS`; документация по production-голосу отстала от кода.
**Влияние:** PWA скрывает кнопку «Живой» или получает env без streaming STT; инженер воспроизводит старую инструкцию и живой режим не активируется.
**Исправление:** обновить `.env.example`, `griha-api.service`/docs; добавить в prompt и `/ready` проверку live-контура.

### P0-2. Ломающий относительный путь к локальному STT в примере
**Файлы:** `deploy/griha-ai.env.example:28-29`, `apps/api/src/app/voice/live/streaming-stt.ts:188`, `deploy/griha-api.service:18`.
**Симптом:** пример указывает `GRIHA_STT_SCRIPT=apps/agent/scripts/transcribe.py` и `GRIHA_STT_PYTHON=.venv-stt/bin/python3`; процесс API стартует с `cwd=/home/.../apps/api`, поэтому относительные пути указывают в `/home/.../apps/api/apps/...` и `/home/.../apps/api/.venv-stt/...`, где файлов нет. Файл `transcribe.py` в репозитории отсутствует (`stt_local.py`, `stt_stream.py`). `LocalStreamingSttProvider` при отсутствии `scriptPath` также использует `process.cwd()/apps/agent/scripts/stt_stream.py`.
**Влияние:** `stt_stream.py` не стартует, `faster-whisper` не вызывается, live-транскрипт пустой.
**Исправление:** абсолютные пути в env; резолвить относительные пути от корня репозитория, а не от `process.cwd()`; обновить пример на `stt_stream.py`/`stt_local.py`.

### P0-3. `meta` и `/ready` не проверяют реальную готовность streaming STT/TTS
**Файлы:** `apps/api/src/app/index.ts:106-110`, `apps/api/src/index.ts:135-166`, `apps/api/src/app/voice/live/streaming-stt.ts:187-216,354-375`.
**Симптом:** `streamingStt` создаётся по env безусловно; при `GRIHA_STT_PROVIDER=local` и отсутствующем `faster-whisper`/скрипте `meta.features.realtimeVoice/liveStt/serverStt` = `true`. `/ready` проверяет DB/storage/worker/provider, но не STT/TTS/live WS.
**Влияние:** PWA включает «Живой», WebSocket открывается, но STT-процесс падает; `/ready` остаётся `ready`; инженер не видит причину.
**Исправление:** health-check/ready-probe для STT/TTS (например, `stt_stream.py --health` или проверка `import faster_whisper`, `fs.existsSync(script)`, binary/model Piper), `meta` должен отражать проверенную готовность, а не факт создания объекта.

### P0-4. Ошибка Local STT не доходит до пользователя как понятная причина
**Файлы:** `apps/agent/scripts/stt_stream.py:1-150`, `apps/api/src/app/voice/live/streaming-stt.ts:227-330`, `apps/api/src/app/voice/live/live-session.ts:177-199`.
**Симптом:** Python при отсутствии `faster_whisper` печатает JSON `error` и выходит 1; `LocalStreamingSttProvider` режется в `ready.reject`/`callbacks.onError`; `LiveVoiceSession` отправляет `error: stt_error`, но PWA показывает только toast и оставляет live-сессию включённой. При первом запуске загрузка модели может превысить `readyTimer` 15 с; `ready.promise` уже отклонён, и последующие `endUtterance` не отправляют `end` в Python.
**Влияние:** «ничего не работает» без понятной диагностики; после первого таймаута сессия не восстанавливается.
**Исправление:** проверять STT при старте, увеличить/настраивать ready timeout, pre-download модели, закрывать/пересоздавать процесс при фатальном exit, показывать код ошибки в PWA.

### P1-1. Worker не является частью live-контракта
**Файлы:** `apps/api/src/app/voice/live/live-session.ts:303-340`, `apps/api/src/app/turns/worker.ts` (autoStart), `deploy/griha-api.service:21-22`.
**Симптом:** live-сессия создаёт turn и запускает watcher, но если `GRIHA_SECRETARY_WORKER=1` не включён/воркер не стартовал, turn остаётся `queued`; пользователь получает только filler и вечное «думаю».
**Влияние:** стрим «работает» визуально, но ответа нет.
**Исправление:** включить проверку worker в `/ready` и/или показывать понятную ошибку в `session.ready`/остановить live; documented env должна быть обязательной.

### P1-2. Origin/WebSocket за reverse proxy
**Файлы:** `apps/api/src/app/voice/live/ws.ts:35-49`, `deploy/griha-api.service`, `deploy/griha-api@.container`.
**Симптом:** `originAllowed` сравнивает Origin host с `Host` заголовка; при прокси, меняющем Host, без `GRIHA_LIVE_ALLOWED_ORIGINS` браузерный upgrade получает 403. В примерах env переменной нет.
**Исправление:** выставить `GRIHA_LIVE_ALLOWED_ORIGINS=https://mini.67coffee.ru` или использовать `X-Forwarded-Host` с доверенным proxy; проверить WebSocket Upgrade в Caddy/Nginx.

### P1-3. Нет глобального лимита памяти/процессов STT
**Файлы:** `apps/api/src/app/voice/live/ws.ts:71-74,104-110`, `apps/api/src/app/voice/live/streaming-stt.ts:187-196`.
**Симптом:** `maxSessionsPerUser=2` на пользователя, но нет глобального лимита; каждый WebSocket-сеанс запускает отдельный Python-процесс `faster-whisper` с загрузкой модели. На 1–2 ГБ сервере две сессии могут привести к OOM.
**Исправление:** глобальный семафор/лимит сессий, shared worker или очередь; конфигурируемый лимит; health/memory guard.

### P1-4. PWA не сбрасывает состояние turn при остановке live
**Файлы:** `apps/secretary/src/app.ts:1057-1089`, `state.sending/turnId/streamingText` (`app.ts:181-186`).
**Симптом:** `stopLiveVoice()` не обнуляет `state.sending`, `state.turnId`, `state.streamingText`; после остановки во время ответа композер может остаться в состоянии отправки/стрима.
**Исправление:** в `stopLiveVoice` сбрасывать эти поля и вызывать `updateComposerControlsDOM`/`render`.

### P1-5. E2E не проверяет сам стрим
**Файлы:** `e2e/secretary.spec.ts:205-216`, `apps/api/src/live-voice.test.ts:170-275`.
**Симптом:** E2E слушает только `page.waitForEvent("websocket")` и `.recording-strip.live`; не проверяет `session.ready`, `audio.chunk`, `transcript.final`, `assistant.completed`, `tts.chunk`, barge-in. API тест использует только Mock STT/TTS и ручной `runtime.worker.tick()`.
**Влияние:** зелёные тесты не гарантируют production voice.
**Исправление:** добавить E2E с fake-аудио/WS frame injection и хотя бы один smoke с реальным `stt_stream.py` (или stub Python), проверить все события и barge-in.

### P2-1. WebSocket не проверяет capability `voice`
**Файлы:** `apps/api/src/app/voice/live/ws.ts:85-103`, `packages/secretary-core/src/index.ts:453-456`.
**Симптом:** проверяются только `realtimeVoice`, `streamingStt`, Origin и cookie-сессия; `viewer` с `voice.read` может открыть live WebSocket.
**Исправление:** проверять `voice` capability (или отдельную `voice.live`) через effective capabilities; при отсутствии — 403.

### P2-2. Таймер старта снимается до `session.start`
**Файлы:** `apps/api/src/app/voice/live/ws.ts:140-160`.
**Симптом:** `clearTimeout(startTimer)` вызывается на любое входящее сообщение, включая `ping`; клиент может держать сокет без `session.start` дольше 10 секунд.
**Исправление:** снимать таймер только после успешного `session.start`.

### P2-3. `features.partial=true` при Buffered STT
**Файлы:** `apps/api/src/app/voice/live/live-session.ts:236-243`, `streaming-stt.ts:118-160`.
**Симптом:** `session.ready.features.partial` всегда true, хотя `BufferedStreamingSttProvider.partial()` — no-op.
**Исправление:** передавать honest feature flag от провайдера.

### P2-4. Документация противоречит коду
**Файлы:** `docs/VOICE-STT-SETUP.md:106-128`, `docs/TECHNICAL-SPECIFICATION-GRIHA.md`, `deploy/griha-api.service`, `deploy/griha-ai.env.example`.
**Симптом:** docs ссылаются на `stt_local.py` и не описывают `GRIHA_SECRETARY_REALTIME`, `GRIHA_STT_STREAM_SCRIPT`, live WS; статус `BLOCKED`; env example сломан.
**Исправление:** синхронизировать docs с `fecdaec`, добавить live-voice раздел и smoke-команды.

## 4. Что именно проверять на продакшене (диагностическая последовательность)

1. `git rev-parse --short HEAD` — должен быть `fecdaec` или новее.
2. `curl -s /api/app/meta | jq '.features'` — нужны `realtimeVoice:true`, `liveStt:true`, `serverStt:true`, `serverTts:true`.
3. `systemctl show griha-api -p Environment` / env drop-in — наличие `GRIHA_SECRETARY_REALTIME=1`, `GRIHA_STT_PROVIDER=local`, абсолютных `GRIHA_STT_STREAM_SCRIPT`, `GRIHA_STT_PYTHON`, `GRIHA_TTS_*`, `GRIHA_LIVE_ALLOWED_ORIGINS`.
4. `journalctl -u griha-api -f` + `python3 .../stt_stream.py --model small --language ru` — `{"type":"ready"}`; проверить отсутствие `faster-whisper is not installed`, `ENOENT`, `stt_stream_start_timeout`.
5. `curl`/браузерный WebSocket smoke — `session.ready`, затем `audio.chunk` → `transcript.final` → `turn.created` → `assistant.completed` → `tts.chunk`.
6. Проверить worker: `/ready` `checks.worker.ok=true`; `GRIHA_SECRETARY_WORKER=1`.
7. Проверить Caddy/Nginx Upgrade и Origin; при ошибке 403 — `GRIHA_LIVE_ALLOWED_ORIGINS`.

## 5. Приоритет исправлений
1. **P0:** синхронизировать env/service/docs, абсолютные пути STT, health-check STT/TTS, honest `meta`/`ready` — без этого кнопка и WS будут обманывать.
2. **P0:** добавить preflight локального STT (модель/интерпретатор/скрипт) и нормальную ошибку в UI.
3. **P1:** worker guard, глобальный лимит STT-процессов, Origin/proxy, сброс PWA состояния, E2E на реальные события.
4. **P2:** capability `voice`, startTimer, honest partial.


## Wave 2 status (2026-12-20)

- P1 worker guard: WebSocket upgrade is rejected with 503 when `autoStartWorker` is enabled but worker is not running.
- P1 Origin/proxy: `GRIHA_LIVE_ALLOWED_ORIGINS` supports explicit allowlist; optional `GRIHA_LIVE_TRUST_PROXY=1` trusts `X-Forwarded-Host` for reverse proxies.
- P1 global STT limit: `GRIHA_LIVE_MAX_SESSIONS` (default 4) limits concurrent live sessions across users.
- P1 PWA stop: stopping Live Voice resets `sending`, `turnId`, `streamingText` and activity state.
- P1 E2E: browser live voice test now verifies `session.ready` and `audio.normalized` frames, not only UI visibility.
- P2 capability: WebSocket requires `voice` capability (viewer is rejected with 403).
- P2 start timer: cleared only by `session.start`; P2 partial: `session.ready.features.partial` uses provider `supportsPartial`.


## Wave 3 status (2026-12-20)

- Browser E2E now uses a deterministic fake-audio WAV (tone + silence) so the real PWA path is exercised end-to-end: `session.ready` -> `audio.normalized` -> `transcript.final` -> `assistant.completed` -> `tts.chunk`.
- Fixture server starts the real `TurnWorker` (`GRIHA_SECRETARY_WORKER=1`), so live Voice E2E also proves queued turns are answered, not just UI open.
- API regression test now covers `barge_in` -> `tts.stop` with reason `barge_in`.
- Remaining external validation: real iPhone/Safari/Telegram WebView, real faster-whisper/Piper quality and production latency smoke.
