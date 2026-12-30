# Принятые решения (2026-12-19)

1. **Голос - локальные модели на сервере.**
   - Запись и воспроизведение остаются в PWA/браузере, но распознавание и синтез идут на нашем Mac mini/VPS: `faster-whisper` (STT) + Piper (TTS).
   - 1-2 ГБ RAM под модели достаточно для одного/нескольких пользователей; на iPhone локальный Whisper/Piper в браузере не запускаем.
   - PWA: `MediaRecorder` -> `POST /api/app/voice/transcribe` -> локальный STT -> ответ -> `/api/app/voice/tts` (Piper WAV). Браузерный Web Speech API - только fallback.
   - Нужно на сервере: `ffmpeg`, Python + `faster-whisper`, бинарник `piper`, русская голосовая модель `.onnx`; env: `GRIHA_STT_PROVIDER=local`, `GRIHA_STT_SCRIPT`, `GRIHA_STT_PYTHON`, `GRIHA_TTS_PROVIDER=local`, `GRIHA_PIPER_BIN`, `GRIHA_PIPER_MODEL`.

2. **Авторизация в Грише - через Telegram.**
   - Вход в PWA: одноразовый код из Telegram-бота (`/app` — для владельца и любого уже добавленного пользователя, `/register` — для новых).
   - Приглашение в Гришу: только суперадмин (owner) создаёт одноразовый код командой `/invite` в личке бота (по умолчанию 24 часа); он передаёт приглашённому ссылку `/app/?invite=КОД` и код. Человек открывает её в браузере без Telegram, вводит код и обязательное имя и сразу зарегистрирован. Роли кода: `user` (только комнаты) или `admin` (всё, кроме создания кодов). Без кода вход невозможен; открытой регистрации нет.
   - Каталог людей пространства — раздел «Люди» для `owner`/`admin` (пункт сайдбара на десктопе, сегмент `Комнаты · Люди` на мобильном) в контактном стиле: профиль-панель/лист, комнаты-чекбоксы, лист добавления существующих, приглашение с QR/Web Share и «Ожидают входа» с заменой/отзывом кода. Обычные пользователи каталог не видят и людей не добавляют. Владелец может привязать инвайт к пространству и комнатам (`space_id`, `room_ids_json`), а также отозвать неиспользованный код; админ добавляет существующих пользователей и управляет их комнатами/ролями, но коды не создаёт.
   - Google login не делаем. Google OAuth - только как отдельная интеграция Calendar/Gmail; пока отложена.

3. **SaaS - нужен, но поэтапно.**
   - Сейчас single-tenant на SQLite/WAL; при переходе к SaaS - PostgreSQL+pgvector, Redis, S3/MinIO, мультиарендность, квоты, биллинг.
   - Сначала **регистрация по приглашениям**: владелец создаёт invite (`POST /api/app/invites` или store), пользователь в боте вводит `/register КОД`.
    - Открытая регистрация не используется: в Гришу можно войти только по одноразовому коду от владельца.
    - **Монетизация (принято 2026-12-19): проект пока бесплатный.** Биллинг/платежи/тарифы откладываются; лимиты и метеринг можно оставить как техническую защиту от перерасхода, но платный доступ не включаем. Провайдер оплаты (Stripe/ЮKassa/CloudPayments) - отдельным решением позже.

4. **Уведомления:** Telegram + Web Push (VAPID); без ключей - degraded fallback на Telegram.

5. **Модели (обновлено 2026-12-19, R-05):** `deepseek-flash` для fast/vision, `deepseek-v4-pro` для main/reasoning. `deepseek-chat` и `deepseek-reasoner` объявлены DeepSeek retired (changelog 2026-04-24) и помечены в каталоге как `discontinued`; существующие конфиги получают предупреждение в UI/audit, авто-подстановка — по флагу `GRIHA_MIGRATE_LEGACY_MODELS=1`. Окончательный выбор `main` (pro vs flash) — за владельцем после live-проверки.

 6. **Вне первого релиза:** realtime speech-to-speech, native iOS/Android, ACP/coding sandbox.

7. **База данных (обновлено 2026-12-23).**
   - **Сейчас:** одна SQLite-база (`secretary.sqlite`) + WAL + FTS5/LIKE; без `sqlite-vec`, embeddings, PostgreSQL/Redis и отдельных векторных БД.
   - **SaaS-этап:** PostgreSQL; Redis только при необходимости для очередей/кэша; S3/MinIO для файлов.
   - MySQL/MongoDB как основную БД не используем; Qdrant/Chroma/Milvus/pgvector не добавляем: векторная память не используется.
   - Следующие технические шаги: retention/compaction событий и абстракция репозиториев под будущий PostgreSQL.

8. **Медиа-заметки (обновлено 2026-12-26).**
   - Голосовые сообщения и видео-кружки — вложения `attachments` (`note_type` = `voice_note`/`video_note`), а не `voice_assets`: последние остаются временными файлами STT-ввода.
   - Загрузка идёт raw-потоком `POST /api/app/attachments/notes` с лимитами по типу; обработка асинхронная через `NoteMediaService` и системные `ffmpeg`/`ffprobe`. Канонический формат: `audio/mp4` (AAC) и `video/mp4` (H.264/AAC, 480×480, 25 fps, до 60 сек); сервер строит waveform и poster, удаляет метаданные.
   - `GET /api/app/attachments/:id` поддерживает `Range`; `attachment.updated` в SSE обновляет пузырь после обработки/транскрипции.
   - STT запускается для личных чатов/`always`/reply/адресованных записей; пассивные заметки комнат транскрибируются по кнопке (`POST /api/app/attachments/:id/transcribe`) или при `GRIHA_ROOM_VOICE_AUTOTRANSCRIBE=1`, чтобы не тратить токены/CPU впустую.
   - Без `ffmpeg`/`ffprobe` функции отключаются в `/meta`, загрузка возвращает `media_notes_unavailable`.


## V5 решения (PLAN-GRIHA-V5-AUDITED, 2026-12-30)

Все решения D1–D18 зафиксированы и реализованы в V5; подробности и трассировка — в [PLAN-GRIHA-V5-AUDITED/08-DECISIONS-FINAL.md](../PLAN-GRIHA-V5-AUDITED/08-DECISIONS-FINAL.md) и [PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv](../PLAN-GRIHA-V5-AUDITED/02-MATRIX.tsv).

| ID | Решение (FINAL) |
|---|---|
| D1 | Директивы — новый `MemoryKind = "directive"` в `packages/secretary-core/src/index.ts` (добавить в конец union). Существующие `preference` не конвертируются. Zod-`KINDS` в `routes/app/memory.ts` дополняется `"directive"`. |
| D2 | Supersede только по явному `key` (строка, нормализуется: trim → lower → collapse spaces). Если `key` пуст/не передан — директива создаётся без supersede. Семантический матчинг не делается. |
| D3 | `trust` ∈ `"trusted" \| "verified" \| "unverified"`, default `"trusted"`. Auto-запись из группового чата → `trust="unverified"` и `status="candidate"`. `unverified` не попадает в блок инструкций промпта; попадает в recall только если caller передал `includeUnverified: true` (по умолчанию false). `POST /memory/:id/promote` → `trust="verified"`, `status="active"`. |
| D4 | Ревизии chat-памяти — новая таблица `memory_item_revisions`; kernel `memory_versions` не трогать. |
| D5 | Dream: `preview` всегда; `apply` требует approval только при `GRIHA_DREAM_REQUIRE_APPROVAL=1`; иначе применяется сразу с audit. Расписание выключено, пока `GRIHA_DREAM_SCHEDULE=1`. |
| D6 | Delivery-настройки автоматизации хранятся в `recipe_json` под ключом `delivery` (отдельных колонок нет). |
| D7 | Permission mode default = `"ask"` (текущее поведение). |
| D8 | Temporary chat: `ephemeral=1`, `expires_at = now + 24h`; очистка job'ом (soft-delete → затем retention); память/автоматизации/субагенты запрещены. |
| D9 | Bulk delete — soft-delete (`deleted_at`), undo снимает `deleted_at`; физически удаляет только retention. |
| D10 | Queue default = текущий (`normal`); `collect` и `followup` — опции; `collect` дебаунс = 1500 ms (константа в коде). |
| D11 | Pairing: код 6 цифр, TTL 10 минут, одноразовый, хранится как sha256-хэш; approve-окно 45 секунд; rate-limit 5 неудачных попыток / 60 сек на пользователя. |
| D12 | `progress_cards` — на `turn` (несколько строк на turn допустимы, активная = последняя по `updated_at`). |
| D13 | Share snapshot: токен 32 hex (16 random bytes hex), TTL 7 дней, revocable, `noindex`, отдаёт только выбранные сообщения (upto messageId). |
| D14 | Reranker выключен по умолчанию; включается `GRIHA_RERANK_PROVIDER=1`; внешний HTTP endpoint из настроек; при ошибке/таймауте — fallback на текущий порядок. |
| D15 | Синтаксис фильтров парсит сервер: `tag:<v>`, `folder:<v>`, `-source:<v>`, `source:<v>`; неизвестный фильтр → 400 `validation_error`. |
| D16 | Автоматизации: новый default контекста — `isolated` (новый `conversation` на каждый run). Legacy-режим `conversation` включается `recipe.context = "conversation"`. Тест на legacy обязателен. |
| D17 | Все новые поля в API-ответах добавляются, существующие не меняются. Коды ошибок: 400 `validation_error`, 403 `capability_denied`, 404 `*_not_found`, 409 `*_conflict`. |
| D18 | Новые capability: `permission.full`, `approval.resolve.any`, `persona.manage`, `memory.promote`. Добавляются в `packages/secretary-core` (рядом с существующими) и проверяются тестом 403. |
