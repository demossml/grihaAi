# Планы реализации «Гриша-Секретарь»

Эта папка - рабочая разбивка архитектуры из [docs/ARCHITECTURE-SECRETARY.md](../ARCHITECTURE-SECRETARY.md) на **пункты → подпункты → планы решений**.

Для каждого направления описано:

- зачем оно нужно и какой результат считается готовым;
- какие технологии, пакеты и библиотеки используем;
- в какие файлы/пакеты попадает код (точные пути);
- модели данных, API-контракты, интерфейсы и псевдокод;
- как оптимизировать по latency, памяти, стоимости и надёжности;
- как тестировать (unit / integration / E2E / load / security);
- риски, краевые случаи и критерии приёмки.

## Как читать

1. Сначала [00-repo-foundation.md](./00-repo-foundation.md) - новые пакеты, приложения, зависимости, общие правила.
2. Потом по зависимостям:
   - [01-provider-gateway.md](./01-provider-gateway.md) - BYOK, провайдеры, роли моделей;
   - [02-data-model.md](./02-data-model.md) - сущности и хранилища;
   - [03-queue-events.md](./03-queue-events.md) - durable turn queue и стриминг;
   - [04-auth-access.md](./04-auth-access.md) - вход PWA, pairing, роли, доступ;
   - [05-api-bff.md](./05-api-bff.md) - HTTP/SSE API для PWA и голоса;
   - [06-agent-kernel.md](./06-agent-kernel.md) - оркестратор, инструменты, контекст, бюджеты;
   - [07-pwa-client.md](./07-pwa-client.md) - React PWA, экраны, service worker, push;
   - [08-voice.md](./08-voice.md) - push-to-talk, STT/TTS, realtime v2;
   - [09-memory-rag.md](./09-memory-rag.md) - память, саммари, FTS/вектора;
   - [10-tools-integrations.md](./10-tools-integrations.md) - MCP/OpenAPI, approvals, capabilities;
   - [11-tasks-calendar-reminders.md](./11-tasks-calendar-reminders.md) - задачи, напоминания, календарь;
   - [12-notifications.md](./12-notifications.md) - Telegram, Web Push, доставка;
   - [13-widgets-mini-app.md](./13-widgets-mini-app.md) - интеграция с Mini App и виджетами;
   - [14-deploy-observability.md](./14-deploy-observability.md) - деплой, env, метрики, SLO, бэкапы;
   - [15-security.md](./15-security.md) - угрозы, секреты, PII, аудит;
   - [16-testing.md](./16-testing.md) - общая стратегия тестирования и CI;
   - [17-multitenant-billing.md](./17-multitenant-billing.md) - SaaS, изоляция, лимиты, биллинг;
   - [18-roadmap.md](./18-roadmap.md) - этапы, зависимости, порядок реализации.
3. [docs/SECRETARY.md](../SECRETARY.md) и [docs/ARCHITECTURE.md](../ARCHITECTURE.md) - существующие контракты Griha, которые переиспользуем.

## Общие технологические решения

| Слой | Решение |
|---|---|
| Backend | TypeScript (strict), Node 22+, Hono (`apps/api`), существующий agent runtime (`apps/agent`) |
| Валидация HTTP | `zod` в `apps/api` (новый dependency), TypeBox для tool-схем pi-agent |
| БД (v1) | SQLite `better-sqlite3`, WAL, миграции в коде; общий `/data` для API и agent worker |
| БД (SaaS) | PostgreSQL 16+ через `pg`; pgvector для памяти; Redis/BullMQ или Postgres-очередь |
| Очередь | Сначала SQLite outbox/turn_events; интерфейс `TurnQueue` с реализацией Postgres/Redis позже |
| Провайдеры | Единый `@griha/providers`: OpenAI-compatible, Anthropic, Gemini, DeepSeek, Ollama; BYOK |
| PWA | React 19 + Vite + TypeScript + Tailwind v4 + shadcn/ui + TanStack Query + React Router; `vite-plugin-pwa`/Workbox |
| Голос | MediaRecorder (Opus/WebM) → `@griha/stt` → provider LLM → TTS adapter; realtime позже через WebRTC/WebSocket |
| Push | Telegram Bot API + Web Push (`web-push`, VAPID) для установленной PWA |
| Инструменты | native tools Griha + MCP client + OpenAPI connectors; TypeBox/zod схемы |
| Тесты | `node:test` + `tsx` для backend (как сейчас), Vitest + Testing Library для PWA, headless Chrome/CDP для E2E |
| Пакеты | npm workspaces + Turborepo (`apps/*`, `packages/*`), общий `@griha/tsconfig` |
| Деплой | systemd/Quadlet + Caddy; образ Containerfile; единый `/data`; позже Kubernetes/несколько контейнеров |

## Инженерные правила для всех планов

1. **Совместимость с текущими тестами.** Ничего не удалять и не ломать существующие API/Telegram-пути; новые возможности - за фича-флагами:
   - `GRIHA_SECRETARY_PWA=1`
   - `GRIHA_SECRETARY_VOICE=1`
   - `GRIHA_SECRETARY_PROVIDERS=1`
   - `GRIHA_SECRETARY_PUSH=1`
   - `GRIHA_SECRETARY_MULTITENANT=1`
2. **Единый источник истины.** Один агентный kernel, один conversation store; Telegram и PWA - адаптеры.
3. **Durable.** Любой запрос PWA/голоса превращается в turn/job, записывается в БД до выполнения; падение процесса не теряет ответ.
4. **Без секретов на клиенте.** API-ключи провайдеров, Telegram bot token, VAPID private key - только на сервере. В логах только маски.
5. **Идемпотентность.** POST-сообщения, pairing, отправка уведомлений, действия инструментов имеют idempotency key.
6. **Обратимость.** Новые таблицы - только additive-миграции; конфиг - с версией; удаление/отключение функции не ломает существующие данные.
7. **Каждый документ заканчивается критериями приёмки и списком тестов.**
8. **Секреты и персональные данные** не попадают в метрики, audit payload, логи и URL.

## Структура новых пакетов/приложений (целевая)

```text
apps/
  agent/                 # существующий runtime + Telegram bot; здесь же worker для PWA-туров (v1)
  api/                   # Hono BFF; существующие /api/mini, /api/widgets + новые /api/app/*
  mini-app/              # существующий Пульт и виджеты
  secretary/             # НОВЫЙ: React+Vite PWA «Гриша-Секретарь»
  worker/                # ОПЦИОНАЛЬНО позже: вынесенный Agent Kernel worker
packages/
  config/                # существующий
  shared-types/          # существующий
  providers/             # НОВЫЙ: провайдеры, BYOK-абстракция, model roles
  secretary-core/        # НОВЫЙ: доменные типы и контракты (conversation, turn, task, provider config)
  secretary-data/        # НОВЫЙ: репозитории SQLite/Postgres + миграции
  widgets/               # существующий
  stt/                   # существующий STT boundary + реализации
  tts/                   # НОВЫЙ (или внутри providers): TTS boundary + реализации
  ...
```

> Где возможно, переиспользуем существующие модули `apps/agent/src/runtime/*` и `apps/agent/src/services/*`, а не пишем второй runtime.

## Definition of Done (общая)

- Функция работает через PWA и Telegram (если применимо) на одном conversation store.
- Есть unit + integration тесты; для UI - E2E-сценарий; для критичных путей - load/security проверка.
- Есть метрики latency/errors/cost и结构化 audit events (без PII).
- Функция выключается фича-флагом и не ломает legacy-путь.
- Документация обновлена (`docs/`, README).
