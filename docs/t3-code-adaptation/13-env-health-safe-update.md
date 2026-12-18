# 13. Environment health, наблюдаемость и safe update/rollback

## Цель
Как T3 Code в части эксплуатации: видеть состояние окружения/агента, быстро диагностировать проблемы и безопасно обновляться без потери диалогов/данных, с откатом при сбое.

## Текущее состояние
- `apps/api/src/routes/health.ts`, `/health`; Caddy/systemd/Podman заготовки в `deploy/`.
- `apps/api/src/app/config.ts` - env Secretary PWA; `docs/RUNBOOK.md`, `docs/SLO.md`, `docs/SYSTEM_UPDATE.md` уже есть.
- Durable turns/outbox упрощают рестарт; но нет `/ready`, единого health-контракта и update-протокола для PWA.

## Подпункты и решения

### 13.1. Health/readiness
- `GET /health` - liveness (процесс жив).
- `GET /ready` - readiness: БД открыта/миграции ок, provider gateway инициализирован, worker poll активен, disk writable; возвращает `{status, version, migrations, db, worker, providers}`.
- `GET /api/app/meta` расширить: version, commit, features, worker status, providerConfigured, pushConfigured.
- Не раскрывать секреты/пути наружу без auth; `/ready` можно ограничить loopback/мониторингом.

### 13.2. Метрики и логи
- Структурированные JSON-логи (requestId, userId hash, turnId, route, duration, status) без PII/ключей.
- Метрики (Prometheus/JSON): HTTP latency/errors, SSE connections, turn latency first-token/total, queue depth, job failures, provider errors/tokens, STT/TTS latency, approvals pending.
- `/metrics` только внутренний/закрытый токеном.
- Трейсинг: correlationId/turnId пробрасывать в events/audit.
- Алерты/SLO: first-token p95, turn error rate, queue lag, disk, backup age.

### 13.3. Backup/restore
- Скрипт `deploy/backup.sh`: sqlite backup API/`.backup` для `secretary.sqlite`, `telegram.sqlite`, `widgets.sqlite`, `group-memory.sqlite`, `approvals.sqlite`, `moderation.sqlite`, `handoffs.sqlite`, `config.json`, `mini-settings.json`, `master.key` (или внешний KMS).
- Ротация N копий; шифрование/права 0600; проверка restore на копии перед обновлением.
- Восстановление: stop services -> restore -> migrate -> start; документировать RTO.

### 13.4. Safe update protocol
Как в T3 Code / нашем плане Griha 3.0:
1. `preflight`: проверить free disk, версию Node, build, наличие файлов.
2. `snapshot`: backup БД/конфигов.
3. `migrate`: миграции (идемпотентные, в транзакции).
4. `start`: новый код; `/ready` опрос до N секунд.
5. `smoke`: health, meta, один chat/turn (mock/DeepSeek), PWA `/app/`.
6. `commit` или `rollback`: при сбое остановить, восстановить snapshot, запустить старую версию, сообщить.
- Состояния `update`: `idle/snapshotting/migrating/trial/active/rolled_back/failed` в `system_updates`/файле.
- Никакого авто-обновления без владельца/окна; `/update` в Telegram/PWA - только owner + approval.

### 13.5. Environment diagnostics в PWA
- Экран Settings/Diagnostics: версия, build, БД, worker, proxy, provider health, push, voice, disk.
- Кнопка «Проверить» (health check без утечек); экспорт последних ошибок (redacted).
- Для linked environments - агрегированный статус (см. 08).

### 13.6. Тесты
- Unit: readiness checks, backup path, update state machine.
- Integration: миграция на копии БД; сбой на `start` -> rollback; сбой на `smoke` -> rollback.
- E2E: `/ready` 200; PWA Diagnostics показывает статусы; `/health` не ломается при недоступном провайдере (liveness ≠ readiness).
- Restore drill: восстановление из бэкапа и продолжение существующего диалога.

## Файлы
- `apps/api/src/routes/health.ts` - `/ready` и расширенная диагностика.
- `apps/api/src/app/index.ts` - readiness checks.
- `deploy/backup.sh`, `deploy/update.sh`, `deploy/restore.sh`.
- `apps/secretary/src/app.ts` - diagnostics.
- `packages/secretary-data` - `system_updates`/версия миграций.

## Критерии приёмки
- Есть `/ready`, метрики, бэкап и скрипт обновления с откатом.
- Обновление проверяется на копии; при сбое сервис возвращается на стабильную версию.
- PWA показывает понятную диагностику без утечки секретов.
