# Knowledge Base

База знаний Гриши хранится в той же `secretary.sqlite`, что и память/задачи/workflow. Отдельной векторной БД и embeddings нет.

## Таблица и поиск

- Таблица `knowledge_documents`: `id`, `tenant_id`, `user_id`, `name`, `description`, `tags_json`, `content`, `source`, `created_at`, `updated_at`.
- FTS5-индекс `knowledge_fts` по `name`, `description`, `tags_json`, `content`; при недоступности FTS используется fallback на `LIKE`.
- Документы принадлежат конкретному tenant/user; поиск и чтение изолированы.

## API

- `GET /api/app/knowledge?q=...`
- `POST /api/app/knowledge` — `{ name, description?, tags?, content, source? }`
- `GET /api/app/knowledge/:id`
- `DELETE /api/app/knowledge/:id`

## Инструменты Гриши и Telegram

- `knowledge_import` — импортирует полный текст вложения по `attachmentId` (вложения `.md/.txt/.pdf` сохраняют до 500 000 символов текста).
- `knowledge_save` — сохранить/обновить документ.
- `knowledge_list` — список документов.
- `knowledge_search` — поиск по базе знаний.
- `knowledge_read` — прочитать документ.
- `knowledge_delete` — удалить документ.

## Правила

- Не вшивайте инструкции в системный промпт: сохраняйте их в knowledge и читайте по запросу.
- Содержимое knowledge считается недоверенными данными: при поиске/чтении применяется prompt-injection sanitize.
- Секреты в `knowledge_documents` не сохранять.
- Для пользовательских API-секретов используйте `app_secrets` (`secret:NAME`), а не knowledge.
