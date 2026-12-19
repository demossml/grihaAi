# Планы исправлений и улучшений по аудиту Гриши

Источник находок: [docs/AUDIT-REPORT-GRIHA.md](../AUDIT-REPORT-GRIHA.md) (12 находок F-01…F-12).
Каждый файл - отдельный план: проблема → причина → исправление → улучшение → тесты → критерии приёмки.

## Порядок внедрения

| Этап | Документ | Severity | Тема |
|---|---|---|---|
| 1 | [F-01-logout-sessions.md](./F-01-logout-sessions.md) | High | Logout/session revocation |
| 1 | [F-03-dev-mode-isolation.md](./F-03-dev-mode-isolation.md) | High | Dev-эндпоинты и owner-сессии |
| 2 | [F-04-approvals-permission-enforcement.md](./F-04-approvals-permission-enforcement.md) | High | Approvals/permission modes в worker |
| 2 | [F-10-dependency-upgrade.md](./F-10-dependency-upgrade.md) | High | Уязвимые production-зависимости |
| 3 | [F-02-voice-asset-lifecycle.md](./F-02-voice-asset-lifecycle.md) | Medium | `assetId`, orphan-файлы |
| 3 | [F-09-stream-timeout-cancel.md](./F-09-stream-timeout-cancel.md) | Medium | Timeout и cancel стрима |
| 3 | [F-05-roles-jobs-platform-key.md](./F-05-roles-jobs-platform-key.md) | Medium | Member/jobs и env-ключ |
| 3 | [F-06-rate-limiting.md](./F-06-rate-limiting.md) | Medium | Rate limiting |
| 3 | [F-07-provider-ssrf.md](./F-07-provider-ssrf.md) | Medium | SSRF через baseUrl |
| 3 | [F-08-widget-membership-policy.md](./F-08-widget-membership-policy.md) | Medium | Membership-политика виджетов |
| 4 | [F-11-readiness-check.md](./F-11-readiness-check.md) | Medium | Реальный `/ready` |
| 4 | [F-12-audit-pagination.md](./F-12-audit-pagination.md) | Low | Аудит: фильтр/пагинация |

## Общие правила внедрения
1. Один PR = один пункт (или F-01+F-03, если общий middleware auth).
2. Сначала регрессионный тест, воспроизводящий дефект, затем фикс.
3. Никаких breaking-изменений существующих API/таблиц без миграции/совместимого слоя.
4. Feature-flag для рискованных изменений поведения (`GRIHA_APP_*`), но дефолт - исправленное безопасное поведение.
5. После каждого PR: `npm run typecheck`, `npm run lint`, `npm run build`, профильные тесты API/agent/packages.
6. Отдельно фиксировать изменения в `docs/` и добавлять метрики/аудит.

## Definition of Done
- Есть тест, который падал до исправления и проходит после.
- Нет утечек секретов/IDOR/обходов capability.
- Все существующие тесты зелёные; нет регрессии legacy `/pult`, `/mini`, `/api/mini`, Telegram-бота.
- Обновлены документация и (если нужно) runbook/миграция.
