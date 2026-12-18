# 06. Agent Kernel: оркестратор, контекст, инструменты и бюджеты

## 1. Цель
Один агентный путь для Telegram, PWA и голоса: превратить `user_message` в ответ/действия с учётом истории, памяти, правил, инструментов, approvals и лимитов. Не дублировать агента в API.

## 2. Текущее состояние и что переиспользуем
- `apps/agent/src/runtime/orchestration/` — события/outbox/effect-worker/сервис (`orchestrator.ts`, `store.ts`, `types.ts`).
- `apps/agent/src/runtime/model/` + `runtime/providers/` — выбор модели/провайдера, роутинг.
- `apps/agent/src/runtime/routing/` — flash/rule routing, generation policy.
- `apps/agent/src/runtime/context/`, `runtime/session/` (summaries), `runtime/memory/` — контекст/история/память.
- `apps/agent/src/runtime/toolsets/`, `runtime/mcp/`, `apps/agent/.pi/extensions/*` — инструменты.
- `apps/agent/src/runtime/security/` + approvals — capability scopes, approval binding.
- `apps/agent/.pi/extensions/telegram-bot/` — текущий поток Telegram-сессий (TelegramSessionPool/Controller).

## 3. Целевой поток turn
```text
Turn created (API/Telegram/voice)
  → Worker claim
  → ContextBuilder:
       system prompt (persona + rules + style)
       conversation history (последние N + summary)
       user memory/profile
       available tools/capabilities
       channel metadata (PWA/telegram/voice, chat)
  → Router/Model selection:
       fast vs main vs reasoning; provider config BYOK/legacy
  → LLM call (stream)
       ├─ text deltas → TurnEvent(message.delta)
       ├─ tool_call → ToolRuntime → result → LLM continuation
       └─ approval.required → pause + event; resume via approval
  → Persist assistant message; final event message.completed/done
```

## 4. Границы и модули
```text
apps/agent/src/services/app-turns/
  worker.ts           # poll queue, lease/heartbeat, cancel
  executor.ts         # runTurn(turn): собирает контекст, вызывает LLM/tools
  events.ts           # stream writer (batching)
  conversation.ts     # чтение/запись conversation/messages
apps/agent/src/runtime/context/secretary-context.ts  # сборка контекста PWA/voice
apps/agent/src/runtime/toolsets/channel-toolsets.ts   # ограничение toolset по каналу/роли
apps/agent/src/runtime/providers/gateway-bridge.ts    # BYOK/legacy адаптер
apps/agent/src/runtime/approvals-bridge.ts            # approval.required + resume
```
- Telegram-бот сохраняет свой поток для legacy-чатов; при `GRIHA_SECRETARY_PWA=1` Telegram-сообщения owner-лички могут создавать conversation/turn в общем store (постепенный переход).
- PWA/voice всегда идут через `turns`/`worker`.

## 5. Контекст и история
- `ContextBuilder`:
  - системный промпт: стабильный префикс (persona, правила безопасности) + динамическая часть в конце (стиль, память, дата) — для prompt caching;
  - история: последние 20–30 сообщений + summary старых (`runtime/session/summaries.ts`);
  - память: до K релевантных фактов (см. [09-memory-rag.md](./09-memory-rag.md));
  - ограничения канала: PWA/voice = без лишних Telegram-инструментов (send_message только по явной команде), owner-only tools;
  - вложения: метаданные, OCR/текст — не base64 в промпте.
- Бюджет токенов: системный промпт ≤ N, история ≤ M, память ≤ K; при превышении — суммаризация/обрезка старых сообщений; логировать `context_tokens` в метриках.
- В prompt не включать: API-ключи, сырые аудит-логи, чужие tenant-данные, полные номера карт и т.п.

## 6. Маршрутизация моделей
- Reuse `runtime/routing`: `rule-route` (короткое/инструмент/OCR/отчёт), `flash-route` (LLM-классификатор, отключаемый).
- Политика PWA:
  - простой чат → `fast` (если настроен);
  - инструменты/задачи/анализ → `main`/`reasoning`;
  - изображения → `vision`;
  - голос → тот же текстовый агент (STT-результат), realtime позже.
- Настройки пользователя (`config.json`/BYOK) могут задавать предпочтения; не ломать legacy `GRIHA_FLASH_ROUTER`.
- Бюджеты: max tool calls на turn (напр. 12), max tokens, timeout на turn (120 с, voice 60 с), max retries.

## 7. Инструменты и approvals
- Toolset выбирается по capability и каналу; инструмент описывает TypeBox-схему и approve-требование.
- Опасные действия (отправка сообщений/писем, платежи, изменение календаря, удаление) → `ApprovalGate`:
  - создаёт approval record с привязкой к действию/аргументам/пользователю/сроку;
  - turn приостанавливается, пишет `approval.required`;
  - PWA/Telegram показывает карточку; после approve turn продолжает с проверкой hash аргументов (как в существующем approval binding).
- Ошибка инструмента возвращается агенту как tool-result; не роняет turn (кроме критичных).
- Ограничение tool-calls/циклов и размер tool-output; большие результаты — в файл/артефакт с ссылкой.

## 8. Отмена, повторы, идемпотентность
- `AbortController` на turn; при cancel — сигнал в provider adapter, остановка tool-loop, запись `done`.
- Идемпотентность инструментов: key `(turnId, toolCallId)`; side-effect tools (отправка) проверяют ключ перед выполнением.
- При падении worker: lease истекает, turn перезапускается; уже выполненные side-effect tools не повторяются (receipts/approvals).
- При `context_overflow`: суммаризация и один повтор.

## 9. Синхронизация с Telegram и PWA
- Один conversation store; Telegram-адаптер читает/пишет `messages` для owner-чата. В v1 Telegram-бот может продолжать жить на своей SQLite-истории, но PWA использует `secretary.sqlite`; для единой истории owner-лички — adapter, создающий turn при входящем Telegram-сообщении (за фича-флагом `GRIHA_SECRETARY_UNIFIED_TG=1`).
- Уведомления/напоминания отправляются через `notifications` (Telegram + WebPush).
- Если агент вызвал widget tool — виджет/сообщение уходит в Telegram через существующий bridge; PWA может открыть тот же виджет по ссылке/встроенно.

## 10. Оптимизация
- Стабильный префикс prompt + prompt caching провайдера; не пересобирать системный промпт на каждый чанк.
- Не вызывать LLM-классификатор для коротких/простых сообщений; кэшировать классификацию на turn.
- Стриминг: `message.delta` батчами; не блокировать event loop.
- Ленивая загрузка toolset/схем: не отправлять все tools в модель, если канал/запрос не требует.
- Кэш provider configs на turn (не расшифровывать ключ на каждый chunk).
- Нагрузка: очередь ограничивает параллелизм (на tenant); при 429 — backoff.

## 11. Тестирование
- Unit: context builder (бюджеты/обрезка/порядок), routing policy, cancel, approval pause/resume (mock provider/tool).
- Integration: API POST → worker → fake provider стримит → events; tool call → result → final; approval flow.
- E2E: PWA отправляет «Создай напоминание», агент вызывает tool, напоминание появляется в `/api/app/reminders`.
- Regression: существующие `apps/agent` тесты (2032+) зелёные; Telegram-поток не сломан.
- Security: prompt не содержит чужие данные/ключи; опасный tool без approval не выполняется.

## 12. Критерии приёмки
- [ ] PWA-сообщение обрабатывается тем же агентом, что Telegram, с общей памятью/правилами.
- [ ] Стриминг текста и tool-статусов работает; отмена и таймаут не оставляют hanging turn.
- [ ] Опасные действия требуют approval и не повторяются при рестарте.
- [ ] Контекст ограничен бюджетом, история суммаризируется; метрики latency/токенов есть.
- [ ] Нет дублирования второго agent runtime в API.

## 13. Риски
- pi-agent сессии stateful и тяжелые: v1 worker переиспользует существующий runtime в процессе бота; при масштабировании выносить `apps/worker` и управлять сессиями по conversationId.
- Tool-call цикл может зациклиться/дорого стоить — жёсткие лимиты.
- Разные форматы истории Telegram и PWA — нормализация в `messages`, конвертация только на входе/выходе.
