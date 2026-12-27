# Live voice diagnostics runbook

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
