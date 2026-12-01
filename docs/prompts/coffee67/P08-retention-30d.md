# P08 — Retention cleaning-медиа 30 дней

## Цель
Удалять/чистить **только** материалы проверок уборки старше 30 дней. Чеки и expenses не трогать.

## Решения
retentionDays = **30** для cleaning media.

## Зона
- media-storage + cleanup job для cleaning keys
- `cleaning_checks` — статусы/обнуление ссылок после удаления файла
- Команда dry-run → confirm (owner)
- Docs SECURITY/ARCHITECTURE
- Тесты media-retention

## Сделать
1. Default dry-run; фактическое удаление только по confirm.
2. Идемпотентный cleanup.
3. Логи без содержимого фото.
4. Явно исключить `expense_documents` и receipt paths.
5. Перед unlink проверить ссылки на тот же `storage_key` в `telegram_media` / `chat_archive` / `expense_documents`; удалять блоб только если ссылок вне cleaning нет (ключ — sha256, возможен общий блоб).

## Не делать
- Массовое удаление в проде из промпта без confirm.
- Менять формат чеков.

## Критерий готово
Тест: старые cleaning-файлы удаляются, чеки на месте.

## Стоп
Юридическая неопределённость → оставить dry-run + docs.
