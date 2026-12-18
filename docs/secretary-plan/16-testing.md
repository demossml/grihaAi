# 16. Стратегия тестирования и CI

## 1. Цель
Каждый этап закрывается тестами, которые ловят реальные регрессии: backend-контракты, очередь, авторизация, голос, PWA-UI, виджеты, безопасность, миграции. Тесты быстрые и детерминированные; никаких реальных внешних API в unit/CI.

## 2. Пирамида
```text
Unit (много, <100ms) ─ схемы, crypto, TTL, парсеры дат, репозитории :memory:
Integration (средне)  ─ Hono app/API с temp GRISH_AI_HOME + fake provider/bot
Contract              ─ SSE/схемы/JSON, миграции, backward compatibility
E2E UI                ─ PWA (Vitest+RTL + Playwright/Chrome CDP), Mini App
Load/Fault            ─ autocannon, kill worker, lease, SSE reconnect
Security              ─ IDOR, secrets, injection, SSRF, CSP, rate limit
Agent runtime         ─ существующие 2032+ теста apps/agent (регрессия)
```

## 3. Инструменты
- Backend: `node:test` + `tsx` (как сейчас); `assert/strict`; temp dirs через `fs.mkdtemp`/`GRISH_AI_HOME`; `:memory:` SQLite.
- API: `app.request()` (Hono) без сети; fake `fetch` через инъекцию или `undici MockAgent`/локальный HTTP-сервер.
- PWA: Vitest + `@testing-library/react` + `@testing-library/user-event` + MSW; Playwright или headless Chrome CDP (уже использовали CDP для e2e).
- Fake provider: локальный HTTP-сервер, отдающий OpenAI-compatible SSE (chunks с задержкой) + 429/401/context overflow сценарии.
- Fake Telegram/Bot API: mock sender (как `setTelegramMiniAppSender`); никаких сетевых вызовов.
- Fake clock: `node:test` mock timers или injectable `now()` (уже используется в провайдерах/репозиториях).
- Load: `autocannon` (HTTP/SSE), скрипт для 50 SSE/20 RPS.
- Security: тесты в `apps/api/src/app-api.security.test.ts` + `npm audit` в CI; опционально OWASP ZAP на staging.

## 4. Обязательные тестовые файлы по этапам
| Область | Файлы (предложение) |
|---|---|
| core/schema | `packages/secretary-core/src/__tests__/schemas.test.ts` |
| data/migrations | `packages/secretary-data/src/__tests__/migrations.test.ts`, `repos.test.ts` |
| providers | `packages/providers/src/__tests__/{crypto,model-roles,errors,stream}.test.ts` |
| auth | `apps/api/src/app-auth.test.ts`, `pairing.test.ts` |
| queue/SSE | `apps/api/src/app-chat.test.ts`, `apps/agent/tests/unit/app-turns.test.ts` |
| API | `apps/api/src/app-api.test.ts` |
| agent kernel | `apps/agent/tests/unit/secretary-kernel.test.ts`, `approval-flow.test.ts` |
| voice | `packages/stt/src/__tests__/*`, `packages/tts/src/__tests__/*`, `apps/api/src/app-voice.test.ts` |
| tasks/reminders | `apps/agent/tests/unit/secretary-reminders.test.ts`, `apps/api/src/app-tasks.test.ts` |
| memory | `apps/agent/tests/unit/secretary-memory.test.ts`, retrieval eval |
| notifications | `apps/api/src/app-notifications.test.ts`, `apps/agent/tests/unit/tg-dispatcher.test.ts` |
| widgets | существующие `apps/api/src/widgets.test.ts`, `apps/agent/tests/unit/telegram-mini-widgets.test.ts` + app widgets |
| PWA | `apps/secretary/src/**/*.test.tsx`, `e2e/*.spec.ts` |
| security | `apps/api/src/app-api.security.test.ts` |
| migration/legacy | `apps/api/src/legacy-plan.test.ts` (старые `/api/mini`, `/api/widgets`, Telegram flow) |

## 5. Ключевые сценарии (definition of done)
1. **Auth:** pairing success/expired/reused/invalid; cookie flags; CSRF; revoke; owner vs member.
2. **Chat:** POST message → 202; idempotency repeat → same turn; SSE order/seq; reconnect afterSeq; cancel; 401/403/404.
3. **Queue resilience:** worker killed mid-turn → lease → retry; no duplicate side-effect (tool receipt).
4. **Provider BYOK:** create/test/update/delete; ключ не возвращается/не логируется; 429 retry; 401 no retry; context overflow recovery.
5. **Tools/approvals:** tool without capability → forbidden; dangerous tool → approval.required → approve → executes once; deny → no execution; tampered args → reject.
6. **Voice:** upload limits/MIME; STT mock; TTS mock; long text split; cancel; asset ownership.
7. **Tasks/reminders:** parse TZ; scheduler fires once; snooze; missed after downtime; DST; duplicate prevention.
8. **Notifications:** Telegram/WebPush mock; 410 subscription cleanup; quiet hours; idempotency.
9. **Memory:** CRUD, tenant isolation, дедуп/конфликт, бюджет контекста, секреты не сохраняются.
10. **Widgets:** calendar/table render, actions/permissions, launch token/membership, совместимость `/api/mini`/`/api/widgets`.
11. **PWA:** pairing → chat stream → cancel → tasks → provider form → voice UI; mobile viewport 390×844 без горизонтального скролла; installability (manifest/SW); offline shell; push SW.
12. **Migration/legacy:** все существующие тесты `apps/api`, `apps/agent` зелёные; старые данные читаются.

## 6. Fixtures и изоляция
- `GRISH_AI_HOME`/`GRISH_AI_SECRETARY_DB` на каждый тест-файл/сценарий (temp dir), чтобы не пересекаться.
- Fake provider (OpenAI-compatible): сценарии: нормальный стрим, tool_call, 429 (Retry-After), 401, обрыв SSE, медленный chunk.
- Fake Telegram sender: записывает вызовы в массив; тестирует private web_app / group URL button.
- Fake STT/TTS: возвращают deterministic текст/байты; ошибки.
- Injectable `now()` для scheduler/lease/TTL.
- Никаких реальных токенов/сетей; секреты-фикстуры явно тестовые (`sk-test-...`).

## 7. CI (Turbo)
```bash
npm ci
npm run typecheck
npm run lint
npm run build
npm test -w @griha/api
npm test -w @griha/agent
npm test -w @griha/secretary     # Vitest
npm run test:e2e -w @griha/secretary  # Playwright/Chrome (опционально в PR/nightly)
```
- PR job: typecheck+lint+unit+integration (быстро); nightly: E2E/load/security.
- Кэш npm/Turbo; параллельные тесты по workspace.
- Запрет merge при падении typecheck/lint/тестов; фиксировать flaky-тесты, не ретраить бесконечно.
- Покрытие: не гнаться за 100%; критичные пути (auth, queue, approvals, providers, payments) — обязательное покрытие.

## 8. Ручные проверки перед релизом
- Реальный Telegram-бот: `/pult`, `/app`, виджет в группе, PDF-табель.
- PWA на iPhone/Android: установка, pairing, чат, голос, push (если поддерживается).
- Proxy/VPN: деградация сети не ломает turn (таймаут/понятная ошибка).
- Backup/restore drill.

## 9. Критерии приёмки тестового контура
- [ ] Каждый PR прогоняет обязательные проверки <10 мин.
- [ ] Есть e2e-сценарий PWA и Telegram/widgets.
- [ ] Тесты не требуют интернета/реальных ключей.
- [ ] Fault-injection (kill worker) и security-наборы в CI/nightly.
- [ ] Флейки <1%; падения воспроизводимы локально.

## 10. Риски
- Headless browser/MediaRecorder в CI: использовать mock/Chromium flags; e2e UI опционален в PR.
- SQLite temp DB на macOS/Linux: пути/локи; изолировать файлы.
- Долгие E2E: разбить на smoke (PR) и full (nightly).
