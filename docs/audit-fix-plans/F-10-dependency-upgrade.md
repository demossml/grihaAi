# F-10. Уязвимые production-зависимости (npm audit: 2 critical, 8 high)

**Severity:** High  
**Статус:** open  
**Компоненты:** `package.json`, `package-lock.json`, `apps/agent/package.json`, `apps/api/package.json`, `packages/*`.

## 1. Проблема
`npm audit --omit=dev`:
```
23 vulnerabilities (1 low, 12 moderate, 8 high, 2 critical)
```
Критичные/высокие:
- `@earendil-works/pi-coding-agent` (critical via `cross-spawn`, `minimatch`, `semver`, `undici`); fix требует major upgrade `1.10.0`.
- `undici` (high: DoS/TLS/cookie/response issues) - вложен в `pi-coding-agent` и/или root.
- `exceljs` (high via `unzipper<=0.12.4` Zip Slip, `uuid<11.1.1`); fix требует `exceljs@1.7.0` (major).
- `pptxgenjs` (high via `image-size` DoS); fix `4.0.0`.
- `ws` (high: memory DoS), fix minor.
- `zod <4.6.6` (high: memory exhaustion on oversized constrained collections), fix minor.
- `brace-expansion` (high: regex DoS), fix minor.

## 2. Влияние
- Публичный API/бот/агент загружают `exceljs`/`pptxgenjs`/`pi-coding-agent` в production-зависимостях.
- Zip Slip в `unzipper` опасен при разборе пользовательских XLSX/архивов; `cross-spawn` critical в Windows-среде; `zod` memory DoS на больших constrained collections; `undici` TLS/DoS.
- `npm audit fix --force` может сломать совместимость (major upgrades) — нельзя применять вслепую.

## 3. План исправления

### Шаг 1. Зафиксировать baseline
- Сохранить вывод `npm audit --omit=dev --json` и список direct/transitive.
- Определить, где реально используются пакеты:
  - `exceljs` - Excel-экспорт в агенте;
  - `pptxgenjs` - презентации;
  - `zod` - API/agent валидация;
  - `ws` - WebSocket (бот/инструменты);
  - `pi-coding-agent` - runtime агента.
- `npm ls <pkg>` для путей зависимостей.

### Шаг 2. Безопасные обновления (minor/patch)
- `zod` -> `>=4.6.6` (проверить изменения API; проект на zod 4).
- `ws` -> последний 8.x.
- `brace-expansion` через overrides/resolutions или обновление родителя.
- `undici` через overrides (если возможно) или обновление `pi-coding-agent`.

### Шаг 3. Major-обновления под тестами
- `@earendil-works/pi-coding-agent` -> `1.10.0` (проверить breaking changes в плагинах/Agent API; прогнать 2032 agent-теста + smoke Telegram).
- `exceljs` -> `1.7.0` или альтернатива (если API несовместим): проверить генерацию XLSX/формулы/стили, тесты `excel-export` и фикстуры.
- `pptxgenjs` -> `4.0.0`: проверить генерацию PPTX и image-size.
- При невозможности обновить - вынести пакет в опциональную зависимость/отдельный процесс, отключить небезопасный путь (распаковка архивов) и задокументировать accepted risk с owner/сроком.

### Шаг 4. Защита от Zip Slip/архивов
- Даже после обновления: `exceljs`/`unzipper` не должен распаковывать пользовательские архивы в произвольный путь; проверять пути/лимиты размера/количество файлов; запускать в sandbox/лимитированном процессе.
- Валидация входа XLSX/PPTX до парсинга (размер, MIME, расширение).

### Шаг 5. CI и мониторинг
- `npm audit --omit=dev --audit-level=high` в CI (или `osv-scanner`/Dependabot).
- Зафиксировать в `docs/SECURITY.md`/runbook процесс обновления.
- Проверить `package-lock.json` и обновить `THIRD_PARTY_NOTICES.md` при необходимости.

## 4. Тестирование
- `npm run typecheck`, `npm run lint`, `npm run build` - чисто.
- `npm test -w @griha/agent` (2032 теста), API (63), packages.
- Проверить Excel/PPTX/PDF fixtures: открыть созданные файлы, формулы, стили.
- Проверить `npm audit --omit=dev` -> 0 critical/high (или только accepted с документированием).
- Smoke: Telegram-бот стартует, `pi-coding-agent` плагины регистрируются, DeepSeek/mock вызовы работают.
- Проверка архива с `../` путём (Zip Slip) -> отказ/безопасная распаковка.

## 5. Усовершенствование
- Минимизировать производственные зависимости: вынести тяжёлые `exceljs`/`pptxgenjs`/`pi-coding-agent` в отдельный worker/CLI, если они не нужны API-процессу.
- Включить Dependabot/Renovate, SBOM (`npm sbom`), automatic PR с тестами.
- Ввести политику `overrides` для транзитивных `undici`/`ws`/`brace-expansion`.
- Метрика: weekly audit report, срок реакции на critical - 24–72 часа.

## 6. Критерии приёмки
- [ ] `npm audit --omit=dev` не содержит critical/high с доступным эксплойтом в production-путях.
- [ ] Все обновления прошли полный набор тестов и smoke.
- [ ] Zip/архивные пути защищены/протестированы.
- [ ] Обновлены lockfile/документация; откат описан.

## 7. Риски
- Major upgrade `pi-coding-agent`/`exceljs`/`pptxgenjs` может сломать API расширений/форматы файлов - делать отдельными PR с фикстурами.
- `npm audit fix --force` не запускать без ревью.
- Не отключать тесты, падающие из-за новых версий, без анализа.
