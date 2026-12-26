# Принятые решения (2026-12-19)

1. **Голос - локальные модели на сервере.**
   - Запись и воспроизведение остаются в PWA/браузере, но распознавание и синтез идут на нашем Mac mini/VPS: `faster-whisper` (STT) + Piper (TTS).
   - 1-2 ГБ RAM под модели достаточно для одного/нескольких пользователей; на iPhone локальный Whisper/Piper в браузере не запускаем.
   - PWA: `MediaRecorder` -> `POST /api/app/voice/transcribe` -> локальный STT -> ответ -> `/api/app/voice/tts` (Piper WAV). Браузерный Web Speech API - только fallback.
   - Нужно на сервере: `ffmpeg`, Python + `faster-whisper`, бинарник `piper`, русская голосовая модель `.onnx`; env: `GRIHA_STT_PROVIDER=local`, `GRIHA_STT_SCRIPT`, `GRIHA_STT_PYTHON`, `GRIHA_TTS_PROVIDER=local`, `GRIHA_PIPER_BIN`, `GRIHA_PIPER_MODEL`.

2. **Авторизация в Грише - через Telegram.**
   - Вход в PWA: одноразовый код из Telegram-бота (`/app` — для владельца и любого уже добавленного пользователя, `/register` — для новых).
   - Приглашение в Гришу: только суперадмин (owner) создаёт одноразовый код командой `/invite` в личке бота (по умолчанию 24 часа); он передаёт приглашённому ссылку `/app/?invite=КОД` и код. Человек открывает её в браузере без Telegram, вводит код и обязательное имя и сразу зарегистрирован. Роли кода: `user` (только комнаты) или `admin` (всё, кроме создания кодов). Без кода вход невозможен; открытой регистрации нет.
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
