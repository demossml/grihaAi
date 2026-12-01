# P03 — Tool `cleaning_check` + хранение + cleaning_mode

## Цель
Один вызов: фото → vision с cleaning-промптом → валидация → 5 строк → запись в БД.  
Фото уборки **не** создают `expense_documents`.

## Зависимости
P02 зелёный.

## Зона
- `apps/agent/src/services/cleaning/service.ts` — отдельная БД `~/.grish-ai/cleaning.sqlite`, таблица `cleaning_checks` (chat_id, thread_id, message_id, zone, verdict, issues_json, confidence, photo_file_id, created_at, status)
- Расширение vision caller: optional custom prompt (обратно совместимо) — `http-vision.ts` или обёртка
- Extension tool `cleaning_check` (fileId / fileIds, zone?, caption?)
- `TelegramSessionPool` / SUB_SESSION_EXTENSIONS — подключить extension
- `cleaning_mode` / `cleaning_threads`: для фото в режиме уборки `skipExtraction=true` **и** `ocrIngest=false` — общий OCR/vision не вызывается, expense из «полезного» OCR не создаётся (`ListenerMediaPipeline` risk)
- `buildAlbumAgentMessage`: передавать file_id кадров альбома (сейчас пробел)
- Тесты: tool, cleaning-mode media, album file_ids

## Сделать
1. Tool: download → vision (cleaning prompt) → validate → format → upsert check → return 5 lines.
2. Ошибка vision → verdict `unknown`, status `needs_review`, без throw наружу.
   - `cleaning_mode` передаёт `skipExtraction=true` (иначе будет второй vision-вызов и двойная стоимость).
3. Альбом: по умолчанию **один** vision-вызов (или явно задокументировать per-frame).
4. Лимит vision/чат/день (например 100) — константа/config.
5. Live (если vision key есть): @mention + фото в теме Уборка → 5 строк, **0** новых expense по этому фото.

## Не делать
- Автоответ без mention (это P04).
- Менять shop/secretary/listener пресеты глобально.
- Удалять медиа.

## Критерий готово
Unit-тесты зелёные; expense не создаётся в cleaning_mode; NOTES с примером ответа.

## Стоп
Регрессия listener media / expenses tests → откат cleaning_mode, пересмотр.
