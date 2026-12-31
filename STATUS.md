# STATUS

## W9–W16 (завершение 2027, 2026-12-31)

- W9: оболочка 2027 в `app.ts` — `shellClasses`/`ph-chats`/`ph-nav`, колонка чатов (`lib/chat-list.ts`), нижний бар (`ui/mobile-nav-state.ts`), док и попап агенды (`ui/caldock-pop.ts`), deep-links (`lib/app-links.ts`), тумблер дизайна в настройках, `FLAG_NAMES` дополнены 7 флагами.
- W10: `ui/thread-shell.ts` (ключ каркаса), `ui/thread-diff.ts` (ключевой дифф), якорный скролл `planScrollAfterMutation` в `afterThreadRender`, плашка новых сообщений, стрим не рисуется на скрытой вкладке, резерв размеров медиа/карточек.
- W11: инструменты `room_task_create`/`task_update`/`event_create`/`calendar_list` в `worker.ts`, общий сервис `apps/api/src/app/room-tasks.ts`, `task_card` ui_json (`ui/task-card.ts`), 12 golden-evals (`evals/design-2027.jsonl`).
- W12: `apps/api/src/app/task-notify.ts` — идемпотентные уведомления о задачах, `runTasksTick` (due_soon/overdue) каждые 5 минут в воркере.
- W13: `.ics`-подписка (`calendar-ics.ts`: SSRF-guard, парсер VEVENT, импорт с дедупом по `source_ref`), `VALARM` в экспорте, `/calendar/sources` с подключениями и Google-заглушкой.
- W14: e2e-спеки `design-2027-shell`, `calendar`, `room-tasks`, `scroll-stability`, `design-2027-visual`, `design-2027-a11y` (локально не запускались — нет браузера; `playwright test --list` ок).
- W15: `app-flags-parity.test.ts`, `docs/FEATURE-FLAGS.md`, обновлённые docs; SW v45.

## W-P1–W-P8 (паритет с визуальным концептом v9, 2026-12-31)

- W-P1: колонка «Чаты» — поиск `data-input="chat-query"` с фильтром по названию/превью (`ui/chats-column.ts`), пустой результат, подвал «+ Новая комната» (`open-create-room`).
- W-P2: календарь — сегмент `Неделя/День/Месяц` (`calendar-view.ts: calendarViewToggleHtml`, `monthGridHtml`), плитки статистики (`ui/calendar-stats.ts`), рабочая карточка источников (`ui/calendar-sources.ts`: `.ics` подключение/синхронизация/удаление через API W13, Google OAuth-коннектор), подпись под агендой, мобильная FAB.
- W-P3: кнопка «Копировать» в код-блоках (`code-copy`), полоса прогресса прокрутки (`#scroll-progress-bar`, JS + scroll-driven фолбэк), стили таблиц, `.typing-dots`, `field-sizing: content`.
- W-P4: инспектор — «Сводка дня / Последние действия / Контекст» (`ui/inspector.ts`), `state.recentActions` из toast.
- W-P5: диалог подтверждения (`ui/confirm-dialog.ts`, применён к удалению .ics), CSS-табы «Обзор/Активность/Файлы» (`ui/tabs.ts` в run-detail), тултипы `[data-tip]`, чипы.
- W-P6: поиск по комнатам (`data-input="rooms-query"`, `filterRooms`, `refreshRoomsList`), шапка комнаты с числом участников.
- W-P7: прогрессивные приёмы с фолбэками — `@supports (anchor-name)`, `@supports (animation-timeline: scroll())`, `@supports (field-sizing)`, `@starting-style`.
- W-P8: e2e `e2e/design-2027-concepts.spec.ts` (5 экранов × 2 темы + 2 мобильных, допуск 0.5%); флип дефолтов 7 флагов в `true`; SW v46.

## Current

- Design 2027 + Rooms/Calendar/Tasks (2026-12-31): дизайн-токены `styles/tokens.css` + `styles/design-2027.css` (`data-design="2027"`, флаг `design2027`); календарь как проекция `tasks ∪ calendar_events ∪ reminders` (`GET /api/app/calendar`, `/calendar/day`, события CRUD + rsvp, `/calendar/export.ics`, `/calendar/sources`); поручения в комнатах (`tasks.kind='order'`, `POST /api/app/rooms/:id/tasks`, accept/decline/status/comments), `task_events`, `message_receipts` (`POST /api/app/messages/:id/read`, `/conversations/:id/receipts`); UI-рендеры `ui/calendar-view.ts`, экран `screens/calendar.ts`, маршрут `calendar`; плавность — `planScrollAfterMutation`/`isPinnedToBottom`/`createStreamBuffer` в `lib/thread-scroll.ts`; инструменты `room_task_create`, `task_update`, `event_create` в tool-catalog. Доки: `docs/CALENDAR-AND-TASKS.md`, `docs/ROOMS-TASKS.md`.

- Telegram CLI (2026-12-23): интеграция tgcli/GramJS через диалог с Гришей: `tgcli_status/auth_start/auth_code/auth_password/logout/chats/messages/search/send`, шифрованное хранение api_id/api_hash/session в `app_secrets`, PWA worker и Telegram-расширение, approval для отправки; см. `docs/TGCLI.md`.
- Tools hardening (2026-12-23): единый `@griha/tool-catalog`, `web_fetch`/`web_search` (Readability/SSRF/cache), PWA `coffee_timesheet_*`, одноразовые секреты (`usage_mode=single_use`, `claimForRequest`), обещанные tool-call повторы, sanitized-лог аргументов инструментов, ошибки провайдера с `causeCode`, Evolution `GROUP_COLUMNS.error_message`. Обновлены системные промпты и docs/SECRETARY-PWA.md / docs/EXTERNAL-API-SECRETS.md.
- Griha 3.0 foundation: durable orchestration (`GRIHA_ORCHESTRATION`), provider adapters, durable learning pipeline v2 (`GRIHA_LEARNING_PIPELINE`), golden eval (`npm run eval -w @griha/agent`), capability scopes + approval action binding, pre-update SQLite snapshots/restore, `/api` control-plane endpoints, Containerfile + Quadlet template (see docs/ORCHESTRATION.md).
- Griha 3.0 quality wave: EffectWorker leases/heartbeat/start-stop/steer/event cursor; environment identity + pairing/scoped tokens + SSE events + MCP JSON-RPC; offline model manifest + durable quota/usage; live approved-proposal processor + regression rollback; approval consume-once; update trial/startup rollback; Control plane reads real SQLite state + `/api/usage`.
- Griha 3.0 completion wave: cron runs through durable outbox EffectWorker (`cron.tick`); system_update and destructive cleaning_retention require consumed approval; Telegram `/cancel` + `/usage` commands; owner `/panel`; OAuth metadata + `/api/auth/oauth/token`; peer-link fencing + notification policy; `/update` snapshot wiring.
- Griha 3.0 Telegram UX: throttled progress message edits (`⏳/🛠/✅/💬 token deltas`) with delete on final reply; per-session durable queue `turn-queue.sqlite` restored after restart; `/queue list|move|cancel`; progress callbacks wired from pool tool events to controller.
- Griha 3.0 operations/parity: `media.ocr` + `report.render` durable effects with `runEffect`; PKCE OAuth authorize/token; peer-link registry + HTTP relay + mode-limit clamping; `CodeWorkspaceService` (files/diff/worktrees); SLO evaluator, `docs/SLO.md`, `docs/RUNBOOK.md`, load-test script.

- Telegram V2 stages 0–2 (`GRIHA_TELEGRAM_V2`): canonical `telegram.sqlite` + idempotent legacy migration, `ChatRegistryService`, `GroupDiscoveryService` (unknown group / migration), `TelegramCapabilitiesService` + `/diagnose`, unified `ChatPolicyEngine` + visibility modes/`/visibility`, `CommandRouter` (`/cmd@bot`, ACL/pending gate), `TelegramSessionRouter` (`GRIHA_TELEGRAM_GROUP_SHARED`), custom-onboarding requester fix, scoped `/rules` prefix delete fix. Plan: `docs/TELEGRAM-V2-STAGE0-2-PLAN.md`.
- Learning: audit done (L0 call graph — docs/LEARNING_AUDIT_REPORT.md).
- Learning: L1 experience wire (turn_end + pool finish → TurnExperienceStore, idempotent).
- Learning: L2 quality wire (SkillQualityTracker.recordOutcome success/fail).
- Learning: L3 review lessons → routeLesson → handlers (no skill auto-apply).
- Learning: L4 gated skill proposals from repeated procedural evidence.
- Learning: L5 active skill version loader + eval gate + rollback (L0–L5 done).
- Core: Flash router + Generation policy (flags default OFF); pool wire; obs v2.
- Phase: report tool timeout (data 30s / render 90s) + flash_error diagnostics + cheap fallback.
- Phase: receipt parser hardening (ИТОГО-якоря, reject ИНН/date-мусор, supplier/items) + report filters + reparse backfill (dry-run).
- Phase: telegram.send.reply obs (ok:false при провале доставки) + per-skill learning proposal dedup (Map + JSON persist).
- Phase: reparse-expenses backfill CLI (переразбор из raw OCR text: --dry-run/--all/--limit/--chat-id).
- Phase: normalizeSupplier + cleanCategory (канонические Магнит/Пятёрочка/Ozon/банки; мусор OCR → «без категории»).
- Phase: report_dispatch fast-path — детерминированный expense-PDF (БД → render → sendDocument) без 300s hang.
- Phase: obs P0 full trace — spans (withSpan), tool.start/end, report.build_data/render_pdf, pathTaken в turn.end.
- Phase: expense report modes — summary/detailed/item_search (+ detect по фразе) в dispatch; detailed=rich (позиции).
- Phase: gate mention diagnostics (botMentioned/repliedToBot/entityMention/textualMention/entityCount) + textual @username fallback.
- Secretary n2: silence, reminders (Moscow TZ, auto_reminders before add), participants, record expense.
- Security: execute_code runsc/refuse, env scrub, OCR injection scan, session trust (default untrusted).

## Enable on server

```
GRIHA_FLASH_ROUTER=1 GRIHA_GENERATION_POLICY=1

# GRIHA_OBS=1 default
```

## Docs canon

See README Documentation table. Detailed principles: docs/ARCHITECTURE.md.
