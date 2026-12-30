# Реализовано по плану (ветка evolution/phase-1-core-plugins-skills)

| Фаза | Что | Файлы |
|---|---|---|
| 1 | Core API v1: `CoreContext`, `Permission`, `Plugin` | `src/core/api.ts` |
| 1 | Реестр плагинов: `config/plugins.yaml`, изоляция ошибок, гейт прав, `stats()` | `src/core/registry.ts`, `config/plugins.yaml` |
| 1 | Встроено в `EvolutionApp`: загрузка, подписка на bus, `plugins` в `status()` | `src/app/main.ts` |
| 2 | Скиллы: `SKILL.md`, frontmatter, в промпт только name+description+path, тело по требованию | `src/core/skills.ts`, `skills/missing-capability/SKILL.md` |
| 0 | P0-1: расширенный SecretFilter (JWT, AWS, PEM, Basic/Bearer, DSN, hex, gho_/ghs_) + EventSanitizer на входе (все строки + metadata, лимиты длин) | `src/security/secretFilter.ts`, `src/security/eventSanitizer.ts`, `src/collector/eventNormalizer.ts` |
| 0 | P0-2: лимит размера события (`event_too_large`) + DLQ в коллекторе + `retryDeadLetters()` | `src/collector/eventValidator.ts`, `src/collector/eventCollector.ts` |
| 0 | P0-3: nonce-обёртка untrusted-данных + нейтрализация подделки маркеров | `src/security/dataSanitizer.ts` |
| 3 | Дерево сессий: JSONL, id/parent, активная ветка, fork/clone/compact без удаления истории | `src/core/sessions.ts` |
| 4 | Codegen: PatchPlanner (лимиты, allowed/forbidden paths), SandboxRunner (запись + тесты), `publishPatch` в evolution/* | `src/codegen/patchPlanner.ts`, `src/codegen/sandbox.ts`, `src/github/publisher.ts` |
| 5 | Пакеты: `pkg.yaml` → PackageRegistry | `src/core/packages.ts` |
| 6 | Роли: owner/agent/viewer, матрица, `RoleGuard` | `src/core/roles.ts` |
| Тесты | `tests/core.test.ts`, `tests/skills.test.ts`, `tests/phase0.test.ts`, `tests/phase3.test.ts`, `tests/phase4.test.ts` | |

## Правки по итогам аудита (v2)

- `DEFAULT_PATCH_LIMITS` приведены к реальной структуре репозитория: `src/plugins/`, `skills/`, `tests/`, `prompts/`; запрет — `src/core/`, `src/security/`, `src/storage/`, `src/app/`, `config/`.
- Codegen подключён в `EvolutionApp`: `proposePatch(input)` (PROPOSE→BUILD→TEST→PR), `prompts/codegen.md`, флаг `development.code_generation`.
- Скиллы подключены к `LLMAnalyst`: в системный промпт попадает каталог `name+description+path`, тело — по требованию.
- `GitHubPublisher.publishPatch` проверяет роль (`agent` = propose only, merge недоступен).
- Добавлены тесты `tests/codegen.test.ts` (4).
