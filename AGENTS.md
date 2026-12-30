# AGENTS.md — Grisha Evolution

Правила для агентов (и для самого Evolution при self-improvement):

- Разрешено менять: `src/plugins/`, `skills/`, `tests/`, `prompts/`, `docs/`.
- Запрещено: `src/core/`, `src/security/`, `src/storage/`, `src/app/`, `config/` — только владелец.
- Ветка `main` агенту недоступна: только `evolution/*` + PR; merge делает человек.
- Лимиты патча: ≤5 файлов, ≤300 строк; обязателен тест (`tests/`), `npm test` и `npx tsc --noEmit` зелёные.
- Секреты не попадают в коммиты/логи: всё уходит через `SecretFilter`.
- Каждое изменение — с сессией (что прочитано/изменено/какие тесты) и записью в `audit_log`.
