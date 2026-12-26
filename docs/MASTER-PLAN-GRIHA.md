# Мастер-план Griha AI / «Гриша-Секретарь»

**Дата:** 2026-12-19  
**Статус:** рабочий план после аудита, внедрения company-chat и деплоя `5bb232a`  
**Цель документа:** собрать в одном месте миссию, результаты исследования, уже сделанное, целевую архитектуру и оставшийся план до состояния «100 из 100».

---

## 1. Главная цель (миссия)

Сделать **личного AI-секретаря для руководителя и его компании**, который:

1. Работает в **Telegram** и в **PWA «Гриша-Секретарь»** (`/app/`), плюс Пульт `/pult` для управления.
2. Понимает **текст, голос, файлы и изображения**; отвечает голосом или текстом.
3. **Помнит** факты, договорённости и контекст, но не тащит в модель весь архив.
4. **Выполняет действия** (задачи, напоминания, память, отчёты, виджеты, календарь, почта) через инструменты с подтверждениями.
5. Работает как **командный секретарь**:
   - у руководителя полный доступ;
   - сотрудники приглашаются по ссылке, получают личный чат с ограниченным бюджетом и доступ только к нужным общим чатам;
   - в общем чате сотрудники общаются между собой, а Гриша подключается по обращению (`Гриша, ...`, `@griha`, reply) и не тратит токены на каждую реплику;
   - Гриша умеет напоминать в общем чате, вести контекст и выполнять поручения.
6. **Экономит токены** за счёт короткого контекста, summary, JIT-инструментов, выбора модели, бюджетов и лимитов.
7. **Надёжен и безопасен**: durable очередь событий, approvals, capability-права, изоляция данных, audit, rate limiting, шифрование секретов, backup/restore.
8. **Масштабируется** до SaaS: сейчас self-hosted SQLite; на SaaS-этапе PostgreSQL + pgvector, Redis (при необходимости), S3/MinIO, multi-tenant, квоты; биллинг отложен - проект пока бесплатный.
9. **Живёт на своём сервере** (Mac mini/VPS), без переезда на Cloudflare и без зависимости от чужих платформ. Локальный голос - на сервере, 1-2 ГБ RAM достаточно для Whisper/Piper.

---

## 2. Результаты исследования: 10 принципов, на которых всё держится

Исследование проводилось по трём источникам: текущий код и документы репозитория, паттерны T3 Code, практики командных AI-чатов и ассистентов (Microsoft Teams, Slack AI, ChatGPT Group Chats, Discord-боты), а также требования к локальному голосу и SaaS.

### 2.1. Один секретарь - много контекстов
Не должно быть одного гигантского чата на всё. Контексты разделяются:
- личный чат владельца;
- личный чат сотрудника;
- общий чат подразделения/проекта;
- напоминание/поручение;
- системный контекст инструмента.

У каждого контекста свои права, бюджет и память. Общий чат не даёт доступа к личным чатам и настройкам.

### 2.2. Не каждое сообщение - это LLM-вызов
В общем чате сообщения сотрудников сохраняются как история/пассивный контекст, но turn и вызов модели создаются только при обращении к Грише. Это одновременно:
- UX-паттерн Teams/Slack/Discord (агент отвечает по mention);
- главный рычаг экономии токенов;
- защита от спама и самодеятельных ответов.

### 2.3. Память - многоуровневая
- **Working context** - последние сообщения + summary.
- **Episodic** - история диалога/чата.
- **Semantic** - факты, предпочтения, контакты, решения (RAG/embeddings).
- **Procedural** - скиллы и инструкции.
- **Scoped**: tenant/user/chat/поручение; всё, что не выдано явно, недоступно.

Нужны retention и очистка: старые события/аудио/лог не должны бесконечно раздувать SQLite (как это случилось с T3 statev2.sqlite).

### 2.4. Экономика токенов - часть архитектуры, а не оптимизация «потом»
- Бюджет контекста: стабильный system-префикс, summary, последние 4-8 сообщений, top-K памяти.
- JIT-инструменты: модель получает 1-2 нужные схемы, а не весь каталог.
- Роли моделей: `fast` для диалога, `main` для секретаря, `reasoning` для сложного, `vision` (`deepseek-flash`) для изображений.
- Дневные лимиты: пользователь, общий чат, провайдер.
- Usage ledger: input/output, breakdown, cache-hit, mode, model; прозрачный экран расхода.

### 2.5. Права только сужаются
Модель прав: role -> capability -> resource grant -> permission mode -> approval.
- Сотрудник не получает прав владельца по умолчанию.
- Viewer не пишет; editor пишет; owner управляет.
- Опасные действия требуют approval; approval привязан к конкретному действию (action hash) и одноразовый.
- Инструменты вне разрешённых поручений возвращают `permission_denied`.

### 2.6. Голос - локальный серверный конвейер
Браузерный `SpeechRecognition`/`speechSynthesis` нестабилен на iOS/Telegram WebView. Правильная схема:
```text
PWA MediaRecorder -> VAD/пауза -> POST /voice/transcribe
-> faster-whisper (локально) -> агент -> POST /voice/tts
-> Piper (локально) -> воспроизведение
```
В continuous-режиме: один тап «Автоголос», VAD сам определяет конец фразы, филлер («Ага, думаю...»), barge-in, автоматическое возобновление прослушивания. Нужны реальные тесты на iPhone, HTTPS и разрешение микрофона.

### 2.7. Надёжность строится вокруг событий и идемпотентности
- `turns`, `turn_events`, `jobs`, `notifications`, `outbox`/lease, retry/backoff, timeout, cancel.
- SSE с `afterSeq` и reconnect.
- Idempotency-Key на сообщениях, напоминаниях, уведомлениях.
- Readiness `/ready`: БД, master key, storage, worker, конфигурация.

### 2.8. Наблюдаемость и eval - обязательная часть продукта
Нужны: latency turn, fail rate, retry rate, queue lag, provider latency, approval latency, token/cost, voice latency (STT/LLM/TTS), доля пассивных сообщений без LLM. Плюс golden-диалоги и регрессионные eval-сценарии (экономный контекст, права, напоминания, голос).

### 2.9. UX должен быть предсказуемым на телефоне
- T3-подобный thread: AppBar, лента, нижний composer, send/stop, mic, автоскролл, safe-area.
- Клавиатура iOS не должна «задирать» экран: fixed shell, `visualViewport`, `--app-height`, `font-size:16px`.
- Скрепка должна быть нативным `<input type="file">`, а не скрытым JS-кликом.
- Длинные ответы и активность инструментов - потоково, без полной перерисовки.

### 2.10. Масштабирование - по этапам, без преждевременной сложности
Сейчас один сервер и SQLite+WAL - это быстрее и экономнее по RAM. Postgres+pgvector+Redis+S3 нужны, когда появятся несколько арендаторов/реплик/нагрузка. T3 Code, Open WebUI в базовом режиме и Dify показывают спектр: SQLite достаточно для single-tenant, PostgreSQL - стандарт для multi-tenant.

---

## 3. Что уже сделано (фактическое состояние)

Проверено по репозиторию и отчёту инженера о деплое.

### 3.1. Агентное ядро и Telegram
- `apps/agent` на `@earendil-works/pi-*` 1.10, long polling, proxy, команды Telegram, группы, ACL, модерация, память/обучение, OCR/PDF/Excel/PPTX, кофейный табель, виджеты.
- Скиллы: `@griha/skills`, `/skills`, версии/предложения, workspace allow-list.
- Вложения: текст/PDF извлекаются, изображения уходят в DeepSeek Vision (`deepseek-flash`) через `image_url` base64.
- Telegram-бот на сервере работает (`deepseek-v4-pro`, 23 команды, getMe ok).

### 3.2. PWA «Гриша-Секретарь» (`/app/`)
- T3-подобный mobile thread: AppBar, лента, composer, send/stop, mic, safe-area.
- Экономный диалог: режимы `Авто/Диалог/Секретарь`, `context-builder`, summary, top-K памяти, лимиты вывода, usage breakdown, дневной бюджет.
- Голос: серверный STT/TTS адаптеры (local faster-whisper, Piper, OpenAI-compatible, mock), MediaRecorder, VAD, continuous mode («Автоголос»), филлер, barge-in, iPhone m4a fix.
- Файлы: upload/delete/download, лимиты, `attachments` в SQLite, PDF text extraction, chips в composer и ленте.
- Скиллы: каталог `GET /api/app/skills` + экран «Скиллы» (read-only).
- Задачи/напоминания, память (RAG: embeddings + `sqlite-vec` + LIKE fallback), провайдеры/BYOK, approvals, jobs, виджеты, Web Push UI, usage.
- Окружения/MCP screen, коннекторы (Google Calendar/Gmail/mock OAuth; Google отложен), shared chats.

### 3.3. Общие чаты, сотрудники и компания
- Личные и общие чаты; `kind`, `aiMode`, `passiveContext`, `proactiveReminders`, `tokenBudgetDaily`.
- Mention-only по умолчанию: `Гриша, ...`, `@griha`, reply; обычные сообщения сохраняются без LLM-вызова.
- Напоминания в общем чате: `POST/GET /chat/:id/reminders`, доставка в чат и notifications (Telegram/Web Push).
- События общего чата: `conversation_events` + SSE `GET /api/app/chat/:id/events`.
- Приглашения: только суперадмин (owner) создаёт код через `/invite` в личке бота → одноразовый код (по умолчанию 24 часа) + ссылка `/app/?invite=CODE`. Приглашённый вводит код и обязательное имя в PWA (без Telegram) и сразу зарегистрирован. Роли: `user` — только комнаты, `admin` — всё, кроме создания кодов. Открытой регистрации нет; без кода вход запрещён.
- Роль `employee`, capability overrides, `assignments` (поручения), `assignment_events`, PWA-экраны «Поручения сотрудникам» и «Участники и права».
- Бюджеты: `user_settings.daily_token_budget`, `conversations.token_budget_daily`.

### 3.4. Платформа, безопасность, эксплуатация
- SQLite + WAL, `sqlite-vec`, AES-256-GCM для BYOK и OAuth-токенов.
- Rate limiting, SSRF-политика провайдеров, dev-mode guard, strict widget membership, retention/cleanup событий, audit pagination, readiness `/ready`, `/ready` проверяет БД/worker/storage.
- CI (GitHub Actions): typecheck, lint, build, тесты, audit, secret scan, Playwright PWA E2E.
- Деплой: `deploy/update-safe.sh`, backup/restore скрипты, Quadlet/systemd, Caddy описан.
- Документы: ТЗ, аудит, исправления, T3 adaptation, план экономного диалога, T3-mobile composer, company-chat, решения (DECISIONS.md).

### 3.5. Проверки и деплой
- `typecheck` 37/37, `lint` OK, `build` 22/22, API 92/92, agent 2032/2032, `npm audit --omit=dev` 0 critical/high (8 moderate), PWA E2E 7 passed.
- Инженер задеплоил `main` до `5bb232a`: `griha-api`/`griha-ai` работают, `/ready` ok, `/api/app/meta` connectors/mcp true, `sw.js` v6.
- `serverStt` на момент отчёта инженера - **false** (не включён env локального STT) → «Автоголос» в PWA недоступен, пока не будет drop-in `GRIHA_STT_PROVIDER=local` + рестарт.

### 3.6. Сводная матрица «сделано / частично / нет»

| Направление | Статус | Комментарий |
|---|---|---|
| Telegram-бот | ✅ | Работает, long polling, команды, группы |
| PWA | ✅ | Чат, голос, файлы, скиллы-каталог, approvals, память, usage |
| Экономный диалог | ✅ | Режимы, context-builder, usage, бюджеты |
| Память/RAG | ✅ | hashing/OpenAI embeddings, sqlite-vec, гибридный поиск |
| Компания/общие чаты | ✅ | mention-only, напоминания, сотрудники, поручения, права |
| Приглашения/регистрация | ✅ | invite-link, Telegram, open registration flag |
| Уведомления | ✅/partial | Dispatcher, Web Push UI, Telegram sender; live VAPID/группы требуют настроек |
| Голос | partial | Адаптеры и continuous mode есть; на сервере `serverStt=false`; нужен Piper/Whisper + тест iPhone |
| Vision | ✅ | DeepSeek `deepseek-flash` + image_url |
| Google Calendar/Gmail | partial | Код OAuth/коннекторов есть, Google отложен; mock работает |
| Напоминания в Telegram-группах | partial | Доставка в `chatId` подготовлена, live-синк группы не включён |
| Resource grants | partial | Через участников чата/поручения; отдельные grants файлов/памяти/задач - нет |
| Наблюдаемость/SLO | partial | Retention/audit/ready есть; метрик/алертов/eval-набора не хватает |
| SaaS/multi-tenant | partial | tenant_id/роли/регистрация есть; Postgres/Redis/S3/RLS/квоты - нет |
| Биллинг | отложено | Проект пока бесплатный |
| Native/realtime/ACP | отложено | Вне первого релиза |

---

## 4. Целевая архитектура (что должно быть)

```text
Telegram/PWA/Mini App
        │
        ├── Auth/pairing/Telegram initData/Invite
        ├── Conversations (personal/group, ai_mode, budgets, members)
        ├── Message router:
        │      group + mention_only? → сохранить, не вызывать LLM
        │      addressed/@griha/reply/always → durable turn
        ├── TurnWorker + Queue + tools + approvals
        │      context-builder (system + summary + recent + memory + attachments)
        │      provider router (fast/main/reasoning/vision)
        │      tools JIT (tasks, reminders, memory, calendar, email, widgets, connectors)
        ├── Memory: messages + dialogue_state + memory_items + embeddings/vec
        ├── Notifications: dispatcher (Telegram + Web Push) + reminders
        ├── Jobs/outbox/events + SSE resume
        ├── Attachments/files (local → S3 at SaaS)
        ├── OAuth connectors (Google Calendar/Gmail, mock)
        ├── Observability/usage/audit/retention
        └── Storage: SQLite+WAL+sqlite-vec сейчас → PostgreSQL+pgvector на SaaS
```

Ключевые контракты:
- `Turn` - единица работы; события `turn.*`, `message.*`, `tool.*`, `approval.*`.
- `Message` - пользовательский/ассистентский/reminder, `authorId`, `attachments`, `addressedToAi`.
- `Conversation` - personal/group, `aiMode`, `passiveContext`, `tokenBudgetDaily`, `members`.
- `Assignment` - поручение сотруднику: `assignee`, `allowedTools`, `scope`, `events`.
- `ConversationEvent` - дешёвый поток для общего чата без LLM.
- `Notification` - durable доставка с каналами и retry.
- `Approval` - одноразовый action hash.

---

## 5. Что осталось: план по этапам

### P0 - закрыть production-запуск и голос (ближайшее)

1. **Включить serverStt/serverTts на сервере**
   - drop-in для `griha-api`:
     `GRIHA_STT_PROVIDER=local`, `GRIHA_STT_SCRIPT`, `GRIHA_STT_PYTHON`, `GRIHA_TTS_PROVIDER=local`, `GRIHA_PIPER_BIN`, `GRIHA_PIPER_MODEL`.
   - проверить `GET /api/app/meta` → `features.serverStt=true`, `serverTts=true`.
   - тест на реальном iPhone: Автоголос, пауза, ответ голосом, barge-in.
2. **Production smoke**
   - Telegram/BotFather Main Mini App, `/pult`, `/app`, Caddy/HTTPS, PWA install, SW v6.
   - DeepSeek ключ, latency, usage; Web Push VAPID; Telegram chatId для напоминаний.
   - backup/restore + `update-safe.sh` rehearsal на копии.
3. **Безопасность эксплуатации**
   - проверить `NODE_ENV=production`, `GRIHA_MASTER_KEY`, dev-запрет, rate limits, audit, секреты не в логах.
4. **Наблюдаемость минимум**
   - health/ready, структурные логи, latency по turn/STT/TTS, алерт на падение worker/provider.

**Критерий P0:** на телефоне и в Telegram работают: вход, личный чат, голос (локальный), задачи/напоминания, память, approvals, общий чат mention-only, приглашение сотрудника; `/ready` и backup/restore подтверждены.

### P1 - полноценный корпоративный секретарь

1. **Resource grants**
   - `resource_grants` (conversation/file/task/memory, read/read_write, tenant/user/createdBy);
   - API выдачи/отзыва; проверка в tool execution и контексте;
   - тесты: сотрудник не видит чужой файл/чат/память.
2. **Общие чаты: углубление**
   - thread/reply UI и `replyToMessageId` в ленте;
   - recap/поиск по истории общего чата по запросу;
   - пассивный контекст: поиск/embeddings без LLM-вызовов;
   - распознавание `@griha` в структурированном поле и обращения имени в середине фразы (явно не триггер);
   - live-синк Telegram-группы (webhook/bridge) при наличии chatId.
3. **Напоминания**
   - доставка в Telegram-группу/Web Push end-to-end;
   - `quietHours`/приоритеты/дедупликация;
   - timezone/DST/повторы (RRULE) и snooze;
   - кнопки «Готово/Отложить» в уведомлении/чате.
4. **PWA UX**
   - выбор модели/провайдера в composer;
   - queue/steer UI (очередь и «перебить»);
   - включение/выключение скиллов по workspace;
   - live data providers виджетов, edit sent messages;
   - offline/error states, accessibility, нормальные загрузки/пустые состояния.
5. **Память/RAG**
   - eval-набор: релевантность top-K, изоляция, отсутствие утечек;
   - embeddings-провайдер по умолчанию/локальный, лимиты и стоимость;
   - очистка/retention, PII-фильтр, дедупликация фактов.
6. **Провайдеры**
   - DeepSeek Vision smoke; лимиты/ретраи/таймауты;
   - скрытие нерабочих provider kinds (уже сделано) и прозрачные ошибки;
   - ротация master key по расписанию/инструкции.
7. **CI/QA**
   - PWA E2E по всем ключевым экранам; contract/API тесты;
   - backup/restore test; rate limit/SSRF/permission regression.

### P2 - SaaS/масштаб (после стабилизации single-tenant)

1. **PostgreSQL + pgvector**, миграция SQLite -> PostgreSQL, тест идентичности данных.
2. **Redis** (очереди/кэш/локи) только при необходимости; **S3/MinIO** для файлов/бэкапов.
3. **Multi-tenant**: RLS, изоляция вложений, tenant onboarding, лимиты/квоты, открытая регистрация (уже есть механизм).
4. **Биллинг/тарифы**: отложено - проект бесплатный; заложить usage-metering.
5. **Нагрузка/хаос/DR**: k6/autocannon, 10-50 SSE/чатов, деградация провайдера, диск/БД, restore drill.
6. **Опционально**: native iOS/Android, realtime speech-to-speech, ACP/coding sandbox, Fleet Manager. Не входят в 100/100 первого релиза.

---

## 6. Метрики и Definition of Done

### 6.1. Технические KPI
- p95 first token в `chat`-режиме: цель ≤ 2.5 с (зависит от провайдера).
- Голос: STT+LLM+первый TTS-чанк ≤ 3-4 с; пауза VAD 0.8-1.0 с.
- Доля пассивных сообщений общего чата без LLM-вызова: 100% для неадресованных.
- Бюджеты: ни один turn не превышает `dailyTokenBudget`/`tokenBudgetDaily`.
- Ошибки turn < 2%; retry rate, queue lag, approval latency - в логах/метриках.
- `npm audit`: 0 critical/high; CI зелёный на каждом push.
- Backup/restore: восстановление из копии проверено и укладывается в регламент.

### 6.2. Продуктовый DoD (100/100)
- [ ] Владелец открывает `/app/` на телефоне/Telegram, общается текстом и голосом, получает ответ голосом/текстом.
- [ ] Работают задачи, напоминания, память, approvals, файлы/PDF/изображения (Vision).
- [ ] В общем чате сотрудники общаются без спама от Гриши; обращение по имени/reply запускает ответ; контекст сохраняется.
- [ ] Напоминание в общем чате приходит в чат/Telegram/Web Push.
- [ ] Сотрудник приглашён по ссылке, видит только свой чат, свои поручения и выданные общие чаты; viewer не пишет.
- [ ] `serverStt`/`serverTts` включены, голос проверен на реальном iPhone.
- [ ] Production: HTTPS/домен, BotFather, DeepSeek, VAPID, `/ready`, backup/restore, CI, audit/secret scan.
- [ ] Есть метрики/SLO/алерты и eval-набор; нет известных critical/high багов и уязвимостей.

---

## 7. Риски и открытые решения

| Риск | Влияние | Митигация |
|---|---|---|
| `serverStt=false` на сервере | Автоголос не работает | drop-in env + рестарт + проверка `/api/app/meta` |
| iOS/Telegram WebView: клавиатура, микрофон, скролл | Кривой UX | fixed viewport, `visualViewport`, MediaRecorder, реальный тест iPhone |
| Дорогие/раздутые контексты | Расход токенов | context-builder, summary, JIT tools, лимиты, usage |
| Утечка прав/данных между сотрудниками | Безопасность | capability + grants + tenant/user/conversation isolation + тесты |
| Prompt injection через файлы/контент | Нежелательные tool calls | approvals, allowlist инструментов, отдельный контекст, фильтрация |
| SQLite при росте SaaS | Блокировки/масштаб | WAL сейчас, Postgres+pgvector на SaaS |
| Сбои провайдера/сети/VPN | Недоступность | timeout/retry/backoff, fallback, health/ready |
| Потеря данных | Критично | SQLite backup, restore drill, retention/compaction, S3 later |
| Зависимости npm | Уязвимости | CI audit/secret scan, lockfile, регулярные обновления |
| Расползание фич | Сроки/качество | этот план, P0/P1/P2, Definition of Done |

### Уже принятые решения
- Голос: **локальные модели на сервере** (faster-whisper + Piper); браузерные API как fallback.
- Google login: **не делаем**; вход через Telegram. Google Calendar/Gmail OAuth - отложено.
- SaaS: **нужен**, но поэтапно; сейчас single-tenant SQLite; на SaaS - PostgreSQL + pgvector, Redis/S3 по необходимости.
- Проект пока **бесплатный**; биллинг/тарифы отложены.
- Cloudflare: **не переезжаем**; остаёмся на Mac mini/VPS.
- Native/realtime/ACP: отложены.

### Что нужно от владельца/инженера
1. Включить локальный STT/TTS и подтвердить `serverStt=true`/`serverTts=true`.
2. Реальный тест на iPhone после деплоя; прислать, что не так, если останутся проблемы.
3. Решить, когда стартует SaaS-миграция (Postgres/pgvector) и кто поднимает инфраструктуру.
4. Если понадобятся Google Calendar/Gmail - выдать OAuth client id/secret инженеру.
5. VAPID-ключи для Web Push (инженер генерирует) и Telegram chatId для групповых напоминаний.

---

## 8. Ближайшие 3 практических шага

1. **Голос на сервере:** drop-in `GRIHA_STT_PROVIDER=local` + `GRIHA_TTS_PROVIDER=local` (Piper), рестарт `griha-api`, проверить `features.serverStt/serverTts`, прогнать Автоголос на iPhone.
2. **Production smoke:** `/app` PWA (SW v6), Telegram `/pult`/`/app`, DeepSeek Vision на фото, Web Push, backup/restore.
3. **Кодовый P1:** resource grants + live Telegram-группа/напоминания + метрики/SLO; затем P2 Postgres/pgvector.

---

## 9. Связанные документы

- [ТЗ](./TECHNICAL-SPECIFICATION-GRIHA.md)
- [Решения](./DECISIONS.md)
- [План company-chat](./PLAN-COMPANY-CHAT-SECRETARY.md)
- [План экономного диалога](./PLAN-ECONOMY-DIALOGUE.md)
- [T3 mobile composer](./IMPLEMENTATION-PLAN-T3-MOBILE-COMPOSER.md)
- [Аудит](./AUDIT-REPORT-GRIHA.md), [план исправлений](./audit-fix-plans/README.md)
- [T3 adaptation](./t3-code-adaptation/README.md)
- [Голос: установка STT](./VOICE-STT-SETUP.md)
