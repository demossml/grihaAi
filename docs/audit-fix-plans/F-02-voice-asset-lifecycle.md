# F-02. Voice API: несуществующий `assetId` и orphan-файлы

**Severity:** Medium  
**Статус:** open  
**Компоненты:** `apps/api/src/routes/app/voice.ts`, `packages/secretary-data/src/store.ts` (`createVoiceAsset`, `voice_assets`).

## 1. Проблема
`POST /api/app/voice/transcribe`:
- route генерирует `assetId = va_<random>` и использует его в имени файла;
- `store.createVoiceAsset` создаёт **другой** id (`shortId("va")`) и сохраняет файл с путём, привязанным к route-`assetId`;
- в ответе возвращается route-`assetId`, которого нет в таблице `voice_assets`.

Следствие:
- `GET /api/app/voice/assets/<assetId из ответа>` -> **404**;
- клиент не может воспроизвести/скачать загруженное аудио;
- если `options.transcribe` не настроен, route сначала пишет файл и запись в БД, затем бросает `503 stt_not_configured` -> остаются orphan-файлы/записи;
- нет cleanup по `expiresAt` (7 дней), файлы растут.

## 2. Доказательство
Воспроизведено 2026-12-19:
```
POST /api/app/voice/transcribe -> 200 {"ok":true,"text":"hello","assetId":"va_e64250d88211400f"}
GET  /api/app/voice/assets/va_e64250d88211400f -> 404
```
- `apps/api/src/routes/app/voice.ts`: `const assetId = va_...`; `store.createVoiceAsset({... path: filePath ...})`; ответ `{assetId}`.
- `packages/secretary-data/src/store.ts`: `createVoiceAsset` игнорирует внешний id и вызывает `shortId("va")`.

## 3. План исправления

### Шаг 1. Один источник id
Выбрать один вариант:
- **A (проще):** маршрут генерирует `assetId`, передаёт его в `store.createVoiceAsset({ id: assetId, ... })`; store принимает `id?: string` и использует `input.id ?? shortId("va")`; ответ возвращает `created.id` (гарантированно совпадает).
- **B:** store сам генерирует id; путь файла строится после создания/с учётом `created.id`. Минус: файл нужно переименовать/писать после DB.

Рекомендуется A: путь файла = `${voiceDir}/${assetId}.${ext}`, в БД тот же `assetId`. Тип `VoiceAsset`/`createVoiceAsset` обновить, миграция не нужна (id TEXT).

### Шаг 2. Проверять STT до записи
До `fs.mkdirSync`/`writeFileSync`/`createVoiceAsset`:
- если `!options.transcribe` -> `503 stt_not_configured` (файл/запись не создаются).
- либо явно `keepAudio: boolean` (по умолчанию false), если аудио нужно хранить даже без STT.
- Проверить размер **после** `arrayBuffer`: `buf.length > maxAudioBytes` -> 413 (не доверять только `file.size`).
- Проверить MIME allowlist (`audio/webm`, `audio/ogg`, `audio/wav`, `audio/mpeg`, `audio/mp4`, `video/webm`), расширение по MIME.

### Шаг 3. Атомарность и cleanup
- Записать файл во временный `.tmp`, затем `renameSync` после успешного `createVoiceAsset`/STT; при ошибке удалить файл.
- Если STT вернул ошибку -> удалить запись/файл (или пометить `failed` в БД) и вернуть 502/503.
- `GET /voice/assets/:id` должен проверять `asset.expiresAt` (если истёк -> 410/404 и удалить).
- Добавить cron/worker cleanup: удалить `voice_assets` с `expires_at < now` и соответствующие файлы; логировать количество.
- Проверить, что `path` всегда внутри `config.voiceDir` (path traversal guard) и не возвращать absolute path клиенту.

### Шаг 4. Аудит и лимиты
- `recordAudit` на upload (userId, assetId, sizeBytes, mime, duration) без содержимого.
- Rate limit/upload quota (см. F-06).

## 4. Тестирование
- `POST /voice/transcribe` (injected STT) -> `assetId`; `GET /voice/assets/:assetId` -> **200**, bytes совпадают.
- Без `transcribe`: 503, файлов/записей `voice_assets` нет.
- Слишком большой файл -> 413; пустой -> 400; неверный MIME -> 415.
- Ошибка STT -> нет orphan-файла/записи.
- Просроченный asset -> 404/410 + cleanup.
- Чужой пользователь/tenant -> 404 (IDOR).
- Path traversal в id -> 404, файл вне voiceDir не читается.

## 5. Усовершенствование
- `durationMs` из ffprobe/провайдера, отдача метаданных.
- `GET /voice/assets/:id` с Range/Stream для аудио-плеера.
- Хранить аудио в объектном хранилище (S3) для multi-tenant; в БД - ключ, не путь.
- TTL настраиваемый; удаление после успешного транскрипта по умолчанию (если не нужна история).
- Сжатие/конвертация в Opus на сервере при необходимости.

## 6. Критерии приёмки
- [ ] `assetId` в ответе всегда равен id в БД и доступен через `/voice/assets/:id`.
- [ ] При отсутствии STT/ошибке не остаётся файлов/записей.
- [ ] Cleanup просроченных ассетов работает.
- [ ] IDOR/path traversal закрыты тестами.
