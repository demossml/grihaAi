# 18. Дорожная карта, порядок работ и критерии готовности

## 1. Цель
Разбить архитектуру на исполнимые этапы с зависимостями, фича-флагами и checkpoints: каждый этап даёт работающий срез, тесты и откат.

## 2. Принципы этапов
- Сначала фундамент (данные/провайдеры/очередь/auth), потом UI/голос.
- Каждый этап за фича-флагом; legacy-пути не ломаются.
- На каждом этапе: `typecheck`, `lint`, `build`, unit/integration тесты; на UI — E2E/smoke.
- Не начинать следующий этап, пока предыдущий не принят по критериям.

## 3. Этапы

### Этап 0. Фундамент репозитория (план: [00-repo-foundation.md](./00-repo-foundation.md))
- Пакеты `@griha/secretary-core`, `@griha/secretary-data`, `@griha/providers`; env-конфиг/флаги; миграции; `/api/app/meta`.
- **Checkpoint:** пакеты собираются, миграции создают таблицы, старые тесты зелёные.
- **Риск:** конфликт миграций API/agent — один мигратор/lock.

### Этап 1. Провайдеры и BYOK (план: [01-provider-gateway.md](./01-provider-gateway.md))
- AES-256-GCM vault, адаптеры (OpenAI-compatible/DeepSeek/Anthropic/Gemini/Ollama), роли моделей, fallback, API `/api/app/providers/*`, тест подключения.
- **Checkpoint:** PWA/API CRUD провайдера + test; ключ не утекает; стрим fake provider.
- **Зависимость:** этап 0 (data/config).

### Этап 2. Очередь, turn events, Agent Kernel (планы: [03-queue-events.md](./03-queue-events.md), [06-agent-kernel.md](./06-agent-kernel.md))
- `turns`/`turn_events`, worker в `apps/agent`, executor, context builder, provider bridge, SSE, cancel/retry/lease.
- **Checkpoint:** POST message → worker → SSE поток; kill worker → recovery; тесты.
- **Зависимость:** 0, 1.

### Этап 3. Auth/API/PWA-чат (планы: [04-auth-access.md](./04-auth-access.md), [05-api-bff.md](./05-api-bff.md), [07-pwa-client.md](./07-pwa-client.md))
- Pairing-код через Telegram `/app`, cookie-сессия, `/api/app/chat/*`, React+Vite PWA: pairing, чат, история, стриминг, отмена, mobile-вёрстка.
- **Checkpoint:** вход из Telegram в PWA, чат со стримингом, E2E 390×844, PWA manifest/SW (без push пока можно).
- **Зависимость:** 2, 4 (auth/API).

### Этап 4. Голос MVP (план: [08-voice.md](./08-voice.md))
- `packages/stt`/`packages/tts` адаптеры, `/api/app/voice/*`, push-to-talk UI, voice_assets/TTL, TTS-плеер.
- **Checkpoint:** запись → STT → ответ → TTS на телефоне; ошибки/лимиты; E2E с mock.
- **Зависимость:** 3.

### Этап 5. Память и задачи/напоминания (планы: [09-memory-rag.md](./09-memory-rag.md), [11-tasks-calendar-reminders.md](./11-tasks-calendar-reminders.md))
- Memory store (FTS/vector), retrieval в контекст, API/UI памяти; tasks/reminders CRUD, парсер дат, scheduler, snooze, TZ/DST.
- **Checkpoint:** «запомни…» и «напомни…» работают из PWA/Telegram; напоминание доставляется один раз.
- **Зависимость:** 2, 3.

### Этап 6. Инструменты, approvals, уведомления (планы: [10-tools-integrations.md](./10-tools-integrations.md), [12-notifications.md](./12-notifications.md))
- Registry native/MCP, capability/approval pause-resume, idempotency; Telegram/TG-dispatcher + Web Push (VAPID, SW, subscriptions, quiet hours).
- **Checkpoint:** опасное действие требует approval; push приходит в установленную PWA; нет дублей.
- **Зависимость:** 2, 5.

### Этап 7. Виджеты/Mini App интеграция (план: [13-widgets-mini-app.md](./13-widgets-mini-app.md))
- `/api/app/widgets/*` (cookie auth), PWA widget renderer/карточки, общий пакет/тесты; сохранить существующие виджеты/табель PDF.
- **Checkpoint:** виджет из чата открывается в PWA и Telegram; права/tenant проверены.
- **Зависимость:** 3, 5.

### Этап 8. Деплой/наблюдаемость/безопасность (планы: [14-deploy-observability.md](./14-deploy-observability.md), [15-security.md](./15-security.md), [16-testing.md](./16-testing.md))
- Caddy/servисес, env, `/ready`, метрики/логи, бэкапы, runbook; security-тесты, CI; retention.
- **Checkpoint:** staging деплой, backup/restore, security/IDOR/injection зелёные.
- **Зависимость:** параллельно с 3–7, финализация после.

### Этап 9. Realtime-голос (план: [08-voice.md](./08-voice.md), v2)
- WebRTC/WebSocket, ephemeral tokens, VAD/barge-in, tool calls в голосе; fallback push-to-talk.
- **Checkpoint:** реальный голосовой разговор с перебиванием; нагрузочный тест.
- **Зависимость:** 4, 6, 8.

### Этап 10. Multi-tenant/SaaS и биллинг (план: [17-multitenant-billing.md](./17-multitenant-billing.md))
- Postgres/Redis/S3, tenant isolation/RLS, квоты/usage, планы/биллинг, admin API.
- **Checkpoint:** 2 tenant изолированы; quota 429; миграция с SQLite проверена.
- **Зависимость:** 0–9; можно параллельно готовить Postgres-репозитории после этапа 2.

### Этап 11. Native-обёртка (опционально)
- Capacitor/React Native для фоновой записи/wake-word/надёжных push (только при доказанной потребности).
- **Checkpoint:** сборка iOS/Android, фоновая запись, push; PWA остаётся.

## 4. Матрица зависимостей
```text
0 ─► 1 ─► 2 ─► 3 ─┬─► 4 ─► 9
                  ├─► 5 ─► 6 ─► 9
                  └─► 7
2 ─► 17 (Postgres repos)
8/16 — сквозные, финализация после 3-7
```

## 5. Порядок первых PR (рекомендуемый)
1. `feat(secretary-core)`: типы + zod + тесты.
2. `feat(secretary-data)`: миграции + SQLite repos + тесты.
3. `feat(providers)`: crypto + adapters + тесты; `/api/app/providers`.
4. `feat(app-auth)`: pairing + sessions + `/api/app/me` + `/app` команда бота.
5. `feat(turns)`: turn repo + worker skeleton + SSE API + fake executor.
6. `feat(pwa)`: React+Vite PWA shell + pairing + чат (mock/real turn).
7. Далее по этапам 4–8.

## 6. Definition of Done для этапа
- [ ] Код в main (через PR/ревью), фича-флаг.
- [ ] Unit + integration тесты; для UI — E2E/smoke.
- [ ] Нет регрессий существующих тестов (`apps/api`, `apps/agent`, `apps/mini-app`).
- [ ] Метрики/логи/аудит для новых путей; секреты не утекают.
- [ ] Документация/runbook обновлены; миграции обратимы/бэкап.
- [ ] Демо-сценарий принят (PWA + Telegram, где применимо).

## 7. Риски проекта и меры
| Риск | Мера |
|---|---|
| Разрастание scope (PWA+voice+SaaS одновременно) | строгие этапы; v1 personal/self-hosted; realtime позже |
| Латентность голоса | push-to-talk MVP, fast-модель, TTS по частям, кэш |
| Утечка ключей/PII | vault, маскирование, security-тесты, retention |
| Сложность pi-agent runtime | переиспользовать, не переписывать; worker-адаптер |
| SQLite contention | WAL, очередь, Postgres на этапе 10 |
| VPN/прокси | health-check, таймауты/retry, понятные ошибки |
| iOS PWA ограничения | fallback Telegram, инструкция установки, native позже |

## 8. Открытые продуктовые решения (нужны до соответствующих этапов)
1. **Первый релиз:** personal/self-hosted или сразу SaaS? (рекомендация: personal + tenant-aware).
2. **STT/TTS по умолчанию:** облако vs локально (рекомендация: облачный провайдер + локальный fallback).
3. **Realtime-провайдер:** OpenAI Realtime / Gemini Live / собственный pipeline (решение перед этапом 9).
4. **Биллинг:** нужен ли на старте; Stripe/ЮKassa/ручные инвойсы.
5. **Интеграции первого релиза:** Telegram + задачи/напоминания + память; календарь/почта — после.
