# Гриша-Секретарь (PWA) — текущее состояние

> Актуализировано: 2026-12-24. Общая картина проекта и все подсистемы — в [README.md](../README.md).

PWA — устанавливаемый web-клиент Гриши: чат, голос, задачи/напоминания, память, база знаний, провайдеры, виджеты, workflow, устройства, host/self-changes.

## Компоненты

- `apps/secretary` — PWA на vanilla TypeScript + shadcn-style CSS; собирается в `dist` (`app.js`, `styles.css`, модули `lib/html.js`, `lib/helpers.js`, `pwa/lifecycle.js`, `pwa/outbox.js`, `pwa/drafts.js`, `state.js`, `types.js`, `events/admin.js`, `events/input.js`, `events/rooms.js`, `events/workspace.js`, `screens/traces.js`, `screens/skills.js`, `screens/tasks.js`, `screens/finance.js`, `screens/host.js`, `screens/more.js`, `screens/memory.js`, `screens/ops.js`, `screens/search.js`, `screens/providers.js`, `screens/connectors.js`, `screens/members.js`, `screens/settings.js`, `screens/thread.js`, `screens/rooms.js`) и browser-бандлы `griha-runtime.js` (`@griha/client-runtime`) и `griha-widgets.js` (ECharts/json-render renderer). Статика отдаётся по вложенным путям `/app/*` с проверкой сегментов.
- `packages/client-runtime` — reconnect/backoff, offline cache, snapshot+delta sync, идемпотентные команды.
- `packages/secretary-core` — доменные типы, роли/capabilities.
- `packages/secretary-data` — SQLite `secretary.sqlite`: users/tenants, pairing/sessions/client_devices, conversations/messages/turns/events, memory/FTS5, knowledge/FTS5, workflows, host/self-change, approvals, audit, providers, widgets, finance.
- `packages/providers` — BYOK vault AES-256-GCM, OpenAI-compatible/DeepSeek streaming adapter, mock adapter, model roles.
- `packages/tts` / `packages/stt` — голосовые адаптеры.
- `apps/api` — Hono BFF `/api/app/*` + PWA static `/app/` + worker.
- `apps/agent` — Telegram-бот, команда `/app` для pairing-кода, ops extension.
- `packages/generative-ui` — json-render каталог для `render_ui`.
- `packages/workflows` — встроенные workflow.

## Память и знания

- Одна SQLite-база `secretary.sqlite`; векторной памяти и embeddings нет.
- `memory_items` + FTS5 (`memory_fts`), `knowledge_documents` + FTS5 (`knowledge_fts`); при недоступности FTS — `LIKE`.
- Память: importance/recency, дедупликация и read-before-overwrite по нормализованному тексту.
- Знания: `knowledge_import` из вложения (до 500 000 символов текста `.md/.txt/.pdf`), `knowledge_save/list/search/read/delete`; содержимое санитизируется при чтении/поиске.
- Подробнее — [docs/KNOWLEDGE.md](KNOWLEDGE.md).

## Основные API (`/api/app`)

- Auth: `POST /auth/pair/create` (owner/admin, опционально `deviceId`/`scopes`), `POST /auth/pair/claim`, `POST /auth/dev-login` (только dev), `GET /auth/sessions`, `POST /auth/logout`.
- Устройства: `GET/POST /devices`, `DELETE /devices/:id`; device scopes проверяются middleware.
- Чат: `GET/POST /chat`, `GET/POST /chat/:id/messages`, `GET /chat/:id/events` (SSE), cancel/regenerate.
- Пространства и комнаты: `GET/POST /spaces`, `GET/PATCH/DELETE /spaces/:id`, `GET/POST /spaces/:id/members`, `GET/POST/PATCH/DELETE /spaces/:id/rooms`, `POST /spaces/:id/direct`, `POST /spaces/:id/room-templates`; комнаты: `GET/PATCH/DELETE /rooms/:id`, `GET/PUT /rooms/:id/agent-profile` (правила и примеры Гриши для комнаты), `POST /rooms/:id/leave`, участники и приглашения `/rooms/:id/members|invites`, сообщения `GET/POST /rooms/:id/messages`, ветка `GET /rooms/:id/messages/:messageId/thread`, read state `POST /rooms/:id/read`, настройки уведомлений `PATCH /rooms/:id/notification-settings`, SSE `GET /rooms/:id/events`, принятие приглашения `POST /room-invites/:token/accept`. Старый `/chat` остаётся для личного чата и совместимости.
- Sync: `GET /sync/snapshot/:conversationId`, `GET /sync/stream/:conversationId` (SSE с `afterSeq`/`Last-Event-ID`), `POST /sync/commands` (`send_message`, `cancel_turn`, idempotency key).
- Knowledge: `GET /knowledge?q=`, `POST /knowledge`, `GET/DELETE /knowledge/:id`.
- Workflows: `GET /workflows`, `GET /workflows/:id`, `POST /workflows/:id/cancel|signal`, `GET/POST /workflows/schedules`.
- Host: `GET /host/operations`, `GET/POST /host/proposals`, `GET /host/proposals/:id`.
- MCP: `GET/POST /app-mcp` (`initialize`, `tools/list`, `tools/call`).
- Прочее: providers, secrets, tasks, reminders, memory, widgets, push, voice, connectors, finance, search, digest, audit, usage, meta.

## Инструменты PWA

Единый каталог — `@griha/tool-catalog`; маршрутизация — `@griha/decision-core`.

- `http_request`, `web_fetch`, `web_search` (Brave/Tavily/SearXNG; без провайдера — `web_search_not_configured`).
- `render_ui` — in-chat виджеты (json-render + ECharts).
- `memory_save/search`, `knowledge_import/save/list/search/read/delete`.
- `workflow_start/status/list/cancel/signal`.
- `coffee_sales_sellers`, `coffee_timesheet_*`.
- `tgcli_*` — Telegram CLI (GramJS) с chat-only setup.
- owner-only `evolution_*`, `host_*`.

Короткие follow-up сообщения наследуют предыдущий DecisionPlan; лимит инструментов — `GRIHA_DIALOGUE_MAX_TOOLS` (default 14, до 20).

## PWA UI и runtime
- Вкладка «Комнаты» показывает только список комнат и кнопку `+`; создание комнаты, личной комнаты и пространства открывается в модальном шите. Шаблонных комнат и форм на странице нет.
- «Правила Гриши» в комнате (кнопка-книга в верхнем баре и пункт меню): инструкция комнаты и до 5 примеров «Когда / Что сделать». Правила встраиваются в system prompt каждого turn комнаты; редактируют владелец комнаты или space_owner/space_admin, изменения пишутся в audit.
- Верхний бар комнаты: назад, название, участники, приглашения, Telegram, режим Гриши (иконка `sparkles`), поиск и меню `...`; переименование/закрепление/архивация/поделиться/новая тема/установка находятся в меню. Меню и панели комнаты закрываются кликом вне, повторным нажатием на кнопку и `Escape`.

- Адаптивная оболочка: mobile compact + bottomnav; `>=900px` sidebar; `>=1280px` sidebar + content + inspector.
- PWA использует `GrihaSyncClient`: snapshot/delta, offline cache, reconnect; optimistic сообщения не дублируются.
- Generative UI рендерится внутри bubble сообщения; `messages.ui_json` и события sync несут `ui`.
- На ответах Гриши есть 👍/👎 (`POST /chat/turns/:id/feedback`, батч-чтение `GET /chat/feedback?turnIds=...`); PWA-ходы пишутся в `traces.sqlite` как `pwa:<turnId>` и видны в разделе «Рабочие чаты и трейсы»: можно открыть чат и раскрыть metadata шагов трейса.
- Мобильные e2e: `npx playwright test e2e/mobile.spec.ts`.
- Offline/online баннер появляется при потере сети (`navigator.onLine` и события `online`/`offline`); предустановка приложения показывается кнопкой, если браузер прислал `beforeinstallprompt`.
- Первый запуск личного чата показывает онбординг-карточку «С чего начать»; закрытие запоминается в `localStorage` (`griha_secretary_onboarding_v1`).
- Сообщения, отправленные без сети, сохраняются в очередь (`griha_secretary_outbox_v1`) вместе с reply-to и уже загруженными вложениями и автоматически отправляются при возврате связи в том же чате; очередь привязана к `conversationId`/`activeRoomId`.
- Черновики композера сохраняются per-chat (`griha_secretary_drafts_v1`) и восстанавливаются при перезагрузке/переключении чата или комнаты.
- Действия с сообщением двухэтапные: сначала сообщение выделяется (кнопка выбора или клик по пузырю), затем появляется панель действий с кнопкой «Удалить» и снятием выделения; `Escape` снимает выделение. Кнопка удаления не отображается до выделения.
- Фото в сообщениях отображаются inline в развёрнутом виде, как в Telegram: одиночное фото раскрывается на доступную ширину сообщения (до 560px) и показывает оригинал `/api/app/attachments/:id` с lazy loading и width/height для aspect-ratio; в композере превью выбранного фото показывается крупной миниатюрой 96×96 (`variant=thumb`). Несколько фото - сетка; клик открывает lightbox с кнопкой скачивания (`?download=1`). Сервер отдаёт `inline` только для jpeg/png/webp/gif/avif; SVG/HEIC и остальные файлы - `attachment`. Для JPEG/PNG сервер вырезает EXIF/текстовые метаданные; размеры изображения сохраняются в `attachments.width/height`. Действует per-user квота `GRIHA_ATTACHMENT_USER_QUOTA_BYTES` (по умолчанию 1 GiB). Retention вложений по умолчанию равен retention сообщений; вложения живых сообщений не удаляются, при очистке удаляются и оригинал, и миниатюра.
- Сообщение с одним вложением можно отправить без текста. PDF: при загрузке сохраняется `pageCount`; в ленте показывается первая страница через `/api/app/attachments/:id/pages/1`, по клику открывается просмотрщик с переключением страниц (`/pages/:page`), стрелками на клавиатуре и скачиванием оригинала. Страницы рендерятся на сервере через `pdfjs-dist` + `@napi-rs/canvas` и кешируются на диске как `<файл>.page-N.jpg` (до 200 страниц); кеш удаляется вместе с вложением.
- JPEG-фото с EXIF Orientation нормализуются при загрузке: сервер разворачивает пиксели и сохраняет ориентированные `width`/`height`; клиентская миниатюра также использует `imageOrientation: "from-image"`.
- Сообщение с фото не имеет пузыря/паддинга и фона: фото занимает ширину до 560px, подпись/время/действия наложены поверх нижней части снимка. Кнопки действий (ответ, ветка, оценки, удаление, закрытие) используют монохромные SVG-иконки без фона.
- Удаление сообщения: `DELETE /api/app/chat/:id/messages/:messageId` (и существующий комнатный endpoint) делает soft-delete, удаляет файлы вложений/миниатюр/страниц с диска и показывает заглушку «Сообщение удалено».

## Голос
- «Живой диалог» открывает WebSocket `/api/app/voice/live` (cookie-сессия, capability `voice`, origin allowlist, heartbeat/pong, лимит сессий и длительности).
- Клиент шлёт PCM16 16 kHz 20-мс кадры бинарными фреймами v2 (`[version][seq][flags][pcm]`), сервер отвечает `state`, `transcript.*`, `assistant.*`, `tts.chunk`, `tts.done`, `metrics`.
- Статусы: `Подключаюсь → Слушаю → Думаю → Отвечаю`; уровень микрофона и partial transcript обновляются без полной перерисовки.
- TTS проигрывается gapless-планировщиком с generation guard; barge-in останавливает локальный звук сразу, отправляет `barge_in` и сервер отменяет очередь/синтез.
- Режим `Дуплекс` (AEC + локальный VAD) или `Полудуплекс` (микрофон ждёт окончания ответа) переключается кнопкой в композере.
- Сервер: адаптивный noise floor VAD, фильтр backchannel/коротких перебиваний, событийный watcher turn вместо polling, streaming TTS при поддержке провайдера и fallback по предложениям.
- Полная архитектура и протокол: [VOICE-LIVE.md](VOICE-LIVE.md).

- Браузерный `SpeechRecognition`/`speechSynthesis` при наличии; fallback `MediaRecorder` → `/api/app/voice/transcribe` и `/api/app/voice/tts` (mock/local/OpenAI-compatible).
- DeepSeek не даёт STT/TTS; для серверного голоса нужен отдельный провайдер (см. `GRIHA_STT_*`, `GRIHA_TTS_*`).

## Переменные окружения

Полный список — `deploy/griha-ai.env.example`. Ключевые: `GRISH_AI_HOME`, `GRIHA_SECRETARY_PWA=1`, `GRIHA_SECRETARY_WORKER=1`, `GRIHA_SECRETARY_DEV=1` (только local), `GRIHA_MASTER_KEY`, `GRIHA_MINI_OWNER_IDS`, `GRIHA_APP_URL`, `GRIHA_WEB_SEARCH_*`, `GRIHA_HOST_ALLOWED_ROOTS`, `GRIHA_HOST_PROTECTED_PATHS`, `GRIHA_HOST_EXEC_ENV_ALLOW`, VAPID, STT/TTS.

`GRIHA_SECRETARY_PWA=1` и `GRIHA_SECRETARY_DEV=1` — **взаимоисключающие режимы**: одновременная установка (а также программное `enabled: true` при `devMode: true`) приводит к ошибке старта `GRIHA_SECRETARY_DEV is forbidden when NODE_ENV=production or GRIHA_SECRETARY_PWA=1 (PWA enabled)`. Dev-вход без пароля допустим только в локальном режиме без PWA.

## Ограничения

- PWA — основной клиент; отдельного React Native/Nitro-приложения пока нет (client-runtime готов для него).
- `host_exec` работает под OS-пользователем процесса Гриши; отдельный sandbox/пользователь — следующий шаг.
- Workflow-worker один, без lease между инстансами; встроенные workflow read-only.
- MCP выставлены частично (knowledge, memory/tasks, workflows, host operations).
- Telegram rich UI — текстовый fallback + ссылка на PWA.

## Тесты

```bash
npm run build
npm run typecheck
npm run lint
npm test
npm run test:e2e
```


## PWA-поведение и обновление (2026-12-30)

- На мобильных отключён page zoom (`viewport` `maximum-scale=1, user-scalable=no`, `touch-action: manipulation`, блокировка `gesturestart`/pinch/двойного тапа), приложение занимает весь экран в `standalone`/`minimal-ui`/`window-controls-overlay` и на touch-устройствах (см. `docs/PWA-TECH-REVIEW.md`).
- Прочитанные сообщения снимают badge: комнаты — `POST /rooms/:id/read`, личные чаты — новый `POST /chat/:id/read` (помечает `kind=chat` уведомления прочитанными); push-клик применяет канонический `badgeCount` из ответа `POST /push/notifications/:id/read`, а не локальное вычитание. Личные push-уведомления ведут на `/app/?conversation=<id>`.
- Иконки PWA версионируются content-hash при сборке (`scripts/icon-version.mjs`, `copy-assets.mjs`): `dist/manifest.webmanifest`, `dist/index.html`, `dist/sw.js` и cache-name получают версию `v<hash>`; замена файлов в `public/icons/` + пересборка автоматически обновляет URL у клиентов. На iOS старый ярлык может требовать пересоздания — см. `docs/PWA-TECH-REVIEW.md`.


## Дополнительно внедрено в PWA (2026-12-30)

- `pushsubscriptionchange` в SW: авто-переподписка с VAPID-ключом и сохранением подписки, telemetry `subscription_change`.
- `maskable-192.png`/`maskable-512.png` со safe zone (генератор `apps/secretary/scripts/generate-maskable.mjs`) и `manifest.screenshots` (`public/screenshots/{chat,rooms,settings}.png`, 780×1688).
- `file_handlers` (txt/md/csv/json/pdf/images) и `protocol_handlers` (`web+griha:` → `?protocol=%s`, чат с предзаполненным текстом); `launchQueue` уже загружает файлы во вложения.
- Исходящий Web Share API: кнопка «Поделиться» у сообщений и артефактов (`pwa/share.ts`), fallback — копирование в clipboard.
- Автопроверка обновлений SW при `visibilitychange`/`online` (cooldown 60с) + ручная кнопка ⟳.
- Push-телеметрия: SW и страница отправляют `notification_click`/`badge_error`/`subscription_change` в `POST /api/app/push/events`; сервер пишет audit `push.client.*`.
- CSS для `display-mode: window-controls-overlay` (`env(titlebar-area-height/x)`).


## Доступ Гриши к контексту комнат

Владелец может включить read-only доступ секретаря к истории/вложениям всех комнат тенанта (флаг `secretary_cross_room_access`, инструменты `room_list`/`room_history`/`room_search`, API `/api/app/secretary/rooms`). Подробно: [SECRETARY-ROOM-CONTEXT.md](SECRETARY-ROOM-CONTEXT.md).
