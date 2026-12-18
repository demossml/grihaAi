# 14. Деплой, конфигурация, наблюдаемость и бэкапы

## 1. Цель
Развернуть PWA/API/worker и Telegram-бота на сервере (сейчас Mac mini/systemd + Caddy; позже контейнеры/Quadlet) с понятным конфигом, метриками, логами, бэкапами и быстрым откатом.

## 2. Текущее состояние
- `deploy/griha-ai.service` — user systemd unit для `apps/agent` (tsx, proxy env, флаги runtime).
- `Containerfile`, `deploy/griha@.container` (Quadlet), `deploy/griha-ai.env.example`, `deploy/provision-client.sh`, backup scripts/timers.
- `docs/RUNBOOK.md`, `docs/SLO.md`, `docs/OBSERVABILITY.md`.
- Caddy на сервере (TLS, домены `mini.67coffee.ru` и др.).
- `apps/api` запускается отдельным сервисом `griha-api.service`; `/health` есть.

## 3. Топология (single host, v1)
```text
Caddy :443 (TLS)
  ├─ mini.67coffee.ru/        → griha-api static Пульт (apps/mini-app/dist)
  ├─ /api/mini, /api/widgets  → griha-api (Hono)
  ├─ /api/app, /app/          → griha-api (API + secretary PWA dist)
  └─ (опц.) 6.7 Coffee на другом host/path
systemd:
  griha-api.service   (Hono API + PWA static + webpush dispatcher)
  griha-ai.service    (Telegram bot + agent worker + scheduler + tg dispatcher)
shared /data (~/.grish-ai):
  config.json, secretary.sqlite, widgets.sqlite, telegram.sqlite, voice/, exports/
```
- Оба процесса имеют один `GRISH_AI_HOME`/`/data`, WAL SQLite; API и agent не запускают миграции одновременно (API — основной мигратор или advisory lock).
- Caddy: для SSE `flush_interval -1` (или `reverse_proxy` default flush for text/event-stream), gzip для статики/JSON.

## 4. Env
```bash
# feature flags
GRIHA_SECRETARY_PWA=1
GRIHA_SECRETARY_VOICE=1
GRIHA_SECRETARY_PROVIDERS=1
GRIHA_SECRETARY_PUSH=1
# URLs
GRIHA_APP_URL=https://<host>/app
GRIHA_MINI_APP_URL=https://<host>
GRIHA_BOT_USERNAME=<bot>
GRIHA_MINI_APP_SHORT_NAME=<short>
# security
GRIHA_MASTER_KEY=<base64 32 bytes>
GRIHA_MINI_OWNER_IDS=<telegram id>
# push
GRIHA_VAPID_PUBLIC_KEY=...
GRIHA_VAPID_PRIVATE_KEY=...
GRIHA_VAPID_SUBJECT=mailto:admin@example.com
# time
GRIHA_TZ=Europe/Moscow
# providers/stt/tts (platform fallback)
DEEPSEEK_API_KEY=... (или BYOK)
GRIHA_STT_PROVIDER=...
GRIHA_TTS_PROVIDER=...
# proxy (для Telegram/провайдеров)
HTTPS_PROXY=http://127.0.0.1:8089
```
- `GRIHA_MASTER_KEY` отсутствует → BYOK отключен/fail-fast; не логировать.
- В `deploy/griha-ai.env.example` документировать новые переменные.
- Для `griha-api` unit: те же `HTTPS_PROXY`/agent-like env, если API ходит к Telegram/провайдерам (webpush не требует proxy).

## 5. Сборка и запуск
```bash
npm ci
npm run build -w @griha/widgets -w @griha/providers -w @griha/secretary-core -w @griha/secretary-data
npm run build -w @griha/api -w @griha/mini-app -w @griha/secretary
# или npm run build (turbo)
systemctl --user restart griha-api.service griha-ai.service
```
- `apps/secretary/dist` раздаётся либо `griha-api` static route `/app`, либо Caddy `root`/`file_server` (рекомендуется Caddy для статики; API — только fallback).
- Проверки после деплоя:
```bash
curl -f https://host/health
curl -f https://host/api/app/meta
curl -I https://host/app/
curl -I https://host/app/manifest.webmanifest
```

## 6. Наблюдаемость
### 6.1. Метрики (Prometheus/JSON)
- HTTP: `http_requests_total{route,status}`, `http_request_duration_ms`.
- Turn: `turn_count{status}`, `turn_duration_ms`, `turn_first_token_ms`, `turn_events_total`.
- Provider: `provider_calls_total{provider,model,status}`, `provider_latency_ms`, `provider_tokens_total`, `provider_cost_usd`.
- Voice: `stt_duration_ms`, `tts_duration_ms`, `voice_upload_bytes`.
- Notifications: `notifications_total{channel,status}`, `notification_delivery_ms`.
- Queue: `queue_depth`, `turn_age_ms`, `lease_expired_total`.
- PWA: client beacon (опционально, без PII) — ошибки/размер бандла.
- На старте: `/metrics` (JSON/Prometheus) только на localhost/внутренней сети или с токеном; не публиковать наружу.

### 6.2. Логи
- Структурированные JSON-логи: `requestId`, `turnId`, `conversationId`, `userId` (или hash), `action`, `durationMs`, `errorCode`.
- Не логировать: тексты сообщений/голос, API-ключи, cookies, pairing-коды, полные PII (маскировать).
- Ротация: systemd journald + `logrotate` для файлов; retention 14–30 дней.

### 6.3. Трейсы
- Опционально OpenTelemetry (OTLP) для API→worker→provider; span на turn, provider, tool, STT/TTS. В v1 можно обойтись метриками/логами + correlation id.
- Existing `@griha/observability` emit использовать для событий (без PII).

### 6.4. SLO / алерты
- Availability API 99.5%/мес; p95 turn first token < 3 c (текст), < 5 c (голос); error rate < 2%.
- Алерты: turn queue depth > 20, lease expired > 5/мин, provider 5xx > 10%, notification failure > 5%, disk < 15%, service down.
- Health endpoints: `/health` (liveness), `/ready` (БД, masterKey, bot/config ready, disk).

## 7. Бэкапы и восстановление
- Бэкапить `/data`: `secretary.sqlite`, `config.json`, `mini-settings.json`, `widgets.sqlite`, `telegram.sqlite`, `group-memory.sqlite`, `approvals.sqlite`, `voice/` (опционально), `master.key` (отдельно/в secret manager).
- SQLite: `sqlite3 .backup` или `VACUUM INTO` (не `cp` на живой БД), до/после миграций; шифрование бэкапа.
- Скрипт `deploy/backup-client.sh` расширить; cron/таймер уже есть.
- Restore runbook: остановить сервисы → restore файлов → миграции → старт → проверка `/ready`, парный тест PWA/Telegram.
- Ротация `GRIHA_MASTER_KEY`: скрипт перешифровки provider keys + бэкап до; не делать без проверки.

## 8. Обновления и откат
- Деплой: git pull → build → миграции (backward-compatible) → restart API → restart agent → health checks.
- Feature flags позволяют отключить новые маршруты без отката кода.
- Откат: предыдущий коммит/образ + restore БД при несовместимой миграции (миграции additive, поэтому обычно без restore).
- `docs/RUNBOOK.md` обновить шагами PWA/деплоя.

## 9. Тестирование эксплуатации
- Smoke-скрипт `scripts/smoke-secretary.sh`: health/meta/static/headers, SSE (mock turn), pairing flow.
- Chaos: убить worker/API при активном turn; проверить lease/retry.
- Load: `autocannon` на `/api/app/meta`, `/api/app/chat/...` (mock provider/worker); 50 SSE.
- Backup/restore drill на копии `/data`.
- Security scan зависимостей (`npm audit` в CI, опционально).

## 10. Критерии приёмки
- [ ] Caddy отдаёт PWA, API, Mini App; `/health`/`/ready` зелёные.
- [ ] Оба сервиса стартуют с новыми env; флаги выключают функции.
- [ ] Метрики/логи доступны, не содержат PII/секретов.
- [ ] Бэкап/restore проверены; SQLite backup корректен при WAL.
- [ ] Runbook/README обновлены; откат возможен.

## 11. Риски
- Два процесса пишут SQLite — WAL/busy_timeout/очередь; мониторить `SQLITE_BUSY`.
- Прокси/VPN только в одном unit — API может не достучаться до провайдера/Telegram; документировать и проверять `/ready`.
- Caddy буферизация SSE — явно настроить flush; проверить на телефоне.
- Утечка `/metrics` наружу — закрыть доступ.
