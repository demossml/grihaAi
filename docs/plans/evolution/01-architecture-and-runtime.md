# 01. Архитектура и границы сервиса

Источник: [Общий план](../GRIHA-EVOLUTION-CONTOUR-PLAN-2026-12-22.md), разделы 1–3.

## 1. Цель

Определить границы между Griha Core и Grisha Evolution так, чтобы:

- Evolution можно было включить, выключить и перезапустить без влияния на ответы Гриши;
- 100% событий Гриши фиксировались в отдельной БД;
- тяжёлый LLM-анализ не работал постоянно и не блокировал Core;
- у Evolution были свои секреты, БД, лимиты CPU/RAM и аудит;
- у Core была только тонкая интеграция через контракт событий и вызов расследований.

## 2. Что входит и что не входит

### Входит

- отдельный сервис `grisha-evolution` как приложение `apps/evolution` в монорепозитории `grihaAi`;
- лёгкий всегда работающий collector/API;
- SQLite-хранилище `evolution.db`;
- HTTP API на `127.0.0.1:4100` и публикация через существующий домен;
- on-demand worker для исследования;
- клиент `EvolutionSink` в Griha Core;
- инструменты Гриши для чтения логов и запуска расследований.

### Не входит

- импорт кода Evolution в `apps/api`, `apps/agent`, `packages/core`;
- доступ Evolution к `secretary.sqlite` и секретам Core;
- запись в `main`, merge, автодеплой;
- фоновая генерация LLM без триггера;
- замена существующего логгера Гриши, если он уже покрывает часть событий.

## 3. Компоненты и ответственность

### 3.1 `griha-evolution.service` — всегда работает

Ответственность:

- приём событий `POST /api/v1/events`;
- валидация, нормализация, redaction;
- запись в `evolution.db`;
- хранение логов, ошибок, метрик, отчётов;
- HTTP API чтения и запуска расследований;
- quota manager 5 ГБ и pruning;
- аудит действий;
- постановка расследований в очередь.

Правила:

- не вызывает LLM;
- не запускает тяжёлые задачи синхронно;
- не блокирует ответ на `POST /events`;
- слушает только `127.0.0.1:4100`;
- работает под отдельным системным пользователем или как user-service с отдельным `HOME`;
- `Restart=always`, но падение не должно влиять на Core.

### 3.2 `griha-evolution-worker` — по требованию

Ответственность:

- забрать `queued` расследование;
- построить `evidence pack` по scope;
- выполнить LLM-анализ с доступом к `LogQueryService`;
- сохранить `ANALYSIS.md`, `PROMPT.md`, summary, токены;
- уведомить Core/владельца о готовности отчёта;
- завершиться.

Жизненный цикл:

1. `investigations` создаётся API или триггером.
2. Worker стартует по `systemd-run --unit=evolution-worker-<id>` или как дочерний процесс.
3. Забирает одну задачу, ставит `status=analyzing`.
4. Выполняет анализ с таймаутом и token budget.
5. Сохраняет отчёт, ставит `completed` или `failed`.
6. Процесс завершается.

Ограничения:

- `max_concurrent = 1` на старте, позже 2;
- таймаут 120 секунд по умолчанию;
- `max_tokens` из задачи или конфига;
- worker не имеет доступа к Core-БД и секретам Core.

### 3.3 `EvolutionSink` в Griha Core — тонкий клиент

Ответственность:

- отправлять события в Evolution;
- писать в локальный bounded outbox при недоступности Evolution;
- повторять доставку в фоне;
- не бросать исключения в пользовательский путь;
- не раскрывать секреты в payload.

Правила:

- вызов не блокирует ответ пользователя;
- таймаут HTTP 300–500 мс;
- batching до 50 событий;
- при отключённом `EVOLUTION_ENABLED` sink работает как no-op;
- версия контракта (`schema_version`) передаётся в каждом событии.

## 4. Потоки

### 4.1 Обычный сбор событий

```text
TurnWorker / TelegramSessionPool / provider / tool executor
        ↓
EvolutionSink.emit(event)
        ↓
локальная очередь / outbox
        ↓ HTTP POST /api/v1/events
griha-evolution.service
        ↓
валидация → redaction → log_events / log_messages
        ↓
ответ 202
```

### 4.2 Автоматическое расследование по ошибке

```text
Core фиксирует ERROR/CRITICAL
        ↓
EvolutionSink.emit(error event)
        ↓
Evolution создаёт investigation (с учётом cooldown/fingerprint)
        ↓
worker запускается по требованию
        ↓
отчёт → reports / уведомление владельцу
```

### 4.3 Ручной запуск через Гришу

```text
Пользователь: "Подними контур и исследуй последние 10 сообщений"
        ↓
инструмент Гриши evolution_start_investigation
        ↓
POST /api/v1/investigations
        ↓
investigation_id → ответ "запустил"
        ↓
worker → отчёт → доставка владельцу
```

### 4.4 Фидбек «Гриша, ты ошибся»

```text
Пользователь: "Гриша, ты ошибся..."
        ↓
Core собирает turn_id, conversation_id, последние сообщения, tool calls, модель, commit
        ↓
POST /api/v1/investigations с trigger=user_feedback
        ↓
worker разбирает конкретный кейс
```

## 5. Границы данных

### Evolution может читать

- свои таблицы `evolution.db`;
- входящие события от Core;
- отчёты и расследования, созданные самим Evolution.

### Evolution не может

- открывать `secretary.sqlite`, `approvals.sqlite`, `memory.sqlite`, `finance.sqlite`;
- читать env Core с секретами;
- изменять файлы Griha Core;
- запускать команды деплоя;
- писать в ветки `main`.

### Core может

- отправлять события в Evolution;
- запускать расследование через API;
- получать готовый отчёт для показа пользователю.

### Core не может

- читать внутренние таблицы Evolution напрямую;
- импортировать внутренние модули Evolution.

## 6. Структура приложения

```text
grihaAi/apps/evolution/
  src/
    app/
      main.ts
      config.ts
      lifecycle.ts
    api/
      server.ts
      routes/
      auth.ts
      errors.ts
    collector/
      eventModels.ts
      validator.ts
      normalizer.ts
      redaction.ts
    storage/
      database.ts
      migrations/
      repositories/
      quota.ts
    query/
      logQueryService.ts
      sqlGuard.ts
    investigation/
      repository.ts
      service.ts
      scopes.ts
      evidencePack.ts
      worker.ts
    llm/
      provider.ts
      prompt.ts
      budget.ts
    reports/
      reportGenerator.ts
      promptGenerator.ts
    triggers/
      errorTrigger.ts
      manualTrigger.ts
      feedbackTrigger.ts
    security/
      secretFilter.ts
      audit.ts
    types/
  config/
    evolution.yaml
  tests/
  package.json
  tsconfig.json
```

Правило: `core`-код не импортируется. Контракты копируются в `src/types` и версионируются как `schema_version: 1`.

## 7. Конфигурация

Основные env-переменные сервиса:

```text
EVOLUTION_HOST=127.0.0.1
EVOLUTION_PORT=4100
EVOLUTION_DB_PATH=/home/<user>/.grisha-ai/evolution/evolution.db
EVOLUTION_MAX_DB_BYTES=5000000000
EVOLUTION_LOG_LEVEL=info

EVOLUTION_AGENT_TOKEN=<секрет для API>
EVOLUTION_INGEST_TOKEN=<секрет для Core>

EVOLUTION_LLM_PROVIDER=deepseek
EVOLUTION_LLM_MODEL=deepseek-chat
EVOLUTION_LLM_API_KEY=<секрет>
EVOLUTION_LLM_BASE_URL=<url>
EVOLUTION_DAILY_TOKEN_BUDGET=30000
EVOLUTION_MAX_CONCURRENT_INVESTIGATIONS=1
EVOLUTION_AUTO_INVESTIGATE=true
```

Core:

```text
EVOLUTION_ENABLED=true
EVOLUTION_URL=http://127.0.0.1:4100
EVOLUTION_INGEST_TOKEN=<тот же ingest-токен>
EVOLUTION_OUTBOX_PATH=~/.grisha-ai/evolution-outbox.db
```

Правило: токены не печатаются в лог, не возвращаются в API и не попадают в `git`.

## 8. Жизненный цикл и отказоустойчивость

### Evolution недоступен

- Core пишет событие в outbox;
- ответ пользователю не блокируется;
- при восстановлении Evolution отправитель доставляет накопленное;
- `GET /status` Core показывает `evolution: degraded`.

### Core недоступен

- Evolution продолжает хранить уже полученные события;
- очередь расследований не получает новых задач;
- worker завершает текущие.

### Worker упал / завис

- таймаут `systemd` / `proc` убивает worker;
- investigation помечается `failed` с причиной;
- Core и API продолжают работать;
- следующий worker может быть запущен после cooldown.

### БД заполнена

- quota manager удаляет старые обычные логи;
- если места нет — `POST /events` возвращает `507`;
- Core оставляет событие в outbox и шлёт алерт.

## 9. Изоляция ресурсов

- отдельный `griha-evolution.service`;
- `MemoryMax=512M` на старте, при необходимости увеличить;
- `CPUQuota=50%` для API/collector;
- `MemoryMax=1G` и `TimeoutStopSec=150` для worker;
- отдельный `WorkingDirectory`;
- отдельный `EnvironmentFile`;
- собственные log-файлы/`journald` unit;
- отдельный порт только на loopback.

## 10. Порядок реализации

1. Создать скелет `grisha-evolution` с `app/config.ts`, `api/server.ts`, `storage/database.ts`.
2. Реализовать health/status и `POST /events` с записью в `log_events`.
3. Реализовать `EvolutionSink` и outbox в Core за флагом `EVOLUTION_ENABLED`.
4. Добавить `investigations` и запуск worker как отдельного процесса.
5. Добавить kill-switch и проверку, что Core работает при остановленном Evolution.
6. Зафиксировать версию контракта и миграции БД.

## 11. Критерии готовности

- `griha-evolution` стартует отдельным юнитом и отвечает на `GET /health`.
- Core отправляет событие и получает `202`; при остановленном Evolution ответ Гриши не меняется.
- Событие из outbox доставляется после возврата Evolution.
- `POST /investigations` создаёт запись и запускает отдельный worker.
- Worker завершается после отчёта и не остаётся висеть.
- Evolution не открывает БД Core и не читает его секреты.
- В логах нет токенов и паролей.
- Остановка Evolution не ломает `griha-api` и `griha-ai`.
