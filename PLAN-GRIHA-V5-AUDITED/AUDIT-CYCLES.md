# Audit → fix → re-audit → fix (V5)

Проведено 2 полных цикла аудита изменений V5 и финальная проверка (цикл 3 — без новых дефектов).

## Cycle 1 — аудит реализации и сборки

Найдено и исправлено:
1. `packages/decision-core/src/index.ts`: новые инструменты (`automation_*`, `progress_card`) отсутствовали в `DEFAULT_TOOL_MANIFEST`; после добавления — отсутствовали `automation`/`progress` в `Domain` и `DOMAIN_ACTIONS`. Исправлено, `decision-core` build/test (82 pass) зелёные.
2. `apps/secretary/public/sw.js`: новый модуль `screens/panels.js` и `lib/automation-deeplink.js` не были в precache; позднее — повреждённая строка списка SHELL. Исправлено, `pwa-assets.test.ts` (6 pass) и lint зелёные.
3. TypeScript-дефекты новых тестов/маршрутов (`automation-takeover.test.ts`, `knowledge.ts`, `rooms.ts`, `app.ts` imports, `thread.ts` queueMode) исправлены; полный typecheck 71/71.
4. UI: найденные при интеграции зазоры — отсутствие отображения undo после bulk-операции и сброс модалок при навигации; добавлен видимый баннер отмены (8 сек) и сброс `chatBulkOpen`/`intentsOpen` в `openScreen`.

## Cycle 2 — аудит регрессий и безопасности

Найдено и исправлено:
1. **Регрессия layout appbar**: добавление селектора permission mode + кнопок комнаты сжимало `.thread-title-wrap` до нуля на 390px; существующие e2e `invite.spec.ts` и `secretary.spec.ts` («outside-click popovers») падали. Исправлено компактными стилями `.permission-mode-label`/`.thread-title-wrap` в `styles.css`; оба теста зелёные.
2. **Progress card не отображался в PWA**: UI читает сообщения через `/sync/snapshot`, который не обогащал сообщения `progressCard`/`citations` (в отличие от `/chat/:id/messages`). Исправлено в `routes/app/sync.ts`; e2e progress-card зелёный (в т.ч. с выбором нужного чата после reload).
3. **E2E стабильность**: progress-card сценарий зависел от выбранного по умолчанию чата при общем fixture DB; добавлен явный выбор conversation по id.
4. Безопасность: проверены tenant-scoping и права новых маршрутов (pairing sha256/TTL/rate-limit, promote capability/ownership, memory revisions restore, standing orders capability/limits, share snapshot token/noindex/CSP/no-store/revoke, progress cards access). Новых дефектов не выявлено.

## Cycle 3 — финальная верификация

После исправлений повторно выполнены:
- `npm run build` — 40/40;
- `npm run typecheck` — 71/71;
- `npm run lint` — 0 ошибок;
- `npm run test` (изолированный HOME) — 70/70 задач (API 740, agent 2095, decision-core 82);
- `npm run test:scripts` — 12/12;
- `npm run test:e2e` — **55/55 passed**;
- `npm run security:scan` — fail=0;
- `bash deploy/test-update-safe.sh` — passed.

Новых дефектов на финальном цикле не обнаружено; известные ограничения перечислены в `QA-REPORT.md`.
