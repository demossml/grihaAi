# UX-2027: отчёт о выполнении плана фронтенд-аудита

**Дата:** 2026-12-31 · **Основание:** `plans/FRONTEND-UX-AUDIT-2027.md`, `plans/PLAN-FRONTEND-UX-2027.md`
**Коммиты:** `010f10f` (P0), `60d9122`, финальный коммит — см. `git log`.

## Выполнено (код + юнит-тесты)

| Задача | Что сделано | Тесты |
|---|---|---|
| F1 История навигации | `historyRouting` (default on): `pushState` в `openScreen`, `popstate` → `openScreen(fromHistory)`, сохранение скролла в `history.state`, `screenFromUrl` в `lib/router.ts` | `router.history.test.ts` (3) |
| F2 Заголовки/фокус | `documentTitle()` + `document.title` в `render`/`renderThread`; `<h1 class="title">`; skip-link в обоих шеллах; `tabindex="-1"` на `main`; фокус в `main` после перехода | ручная проверка, сборка |
| F3 Зум | `maximum-scale`/`user-scalable=no` убраны из `index.html`; `touch-action: manipulation` на интерактивных элементах; тест `pwa-assets` обновлён осознанно | `pwa-assets.test.ts` |
| F4 Тач-цели | `.msg-actions button` → 44×44 на `pointer: coarse` | CSS |
| F5 Доступность | `aria-label` на 4 кнопки `room-panel-close`; тосты с `role=status/alert` + `aria-live`; `syncLightboxInert` — `inert` на `#app-shell` и фокус в диалог для лайтбокса/PDF | — |
| F6 Палитра | `movePaletteIndex`, `role=option/aria-selected`, `aria-activedescendant`, ↑↓/Home/End/Enter по активной строке, скролл активной | `command-palette.test.ts` (+2) |
| F14 Относительное время | `fmtRelative` (Intl.RelativeTimeFormat) + `fmtSmartDate`, подключено в мете сообщений; флаг `relativeTime` on | `html.relative.test.ts` (2) |
| F11 Состояния | модуль `ui/states.ts` (`skeletonHtml`, `emptyStateHtml`, `errorStateHtml`), стили `.ui-empty/.ui-error/.ui-skeleton` | `states.test.ts` (3) |
| F10 Таблицы | модуль `ui/table.ts` (`nextSort`, `ariaSort`, `sortRows`) | `table.test.ts` (2) |
| F12 Шорткаты | `?` — справка, `e` — фокус в композер (chat), `⌘\` — свернуть сайдбар; флаг `shortcutsExt` off | — |
| F16 Плотность | `data-density="compact"` на ≥1280 + CSS-правила; флаг `densityCompact` off | — |
| F20 i18n | `lib/i18n.ts` (`t`, `setLocale`, `plural` через `Intl.PluralRules`) + словарь ru/en (базовый), в SW SHELL | `i18n.test.ts` (3) |

**SW:** `griha-secretary-v40`, в SHELL добавлены `lib/i18n.js`, `ui/states.js`, `ui/table.js`.
**Бюджет:** app.js 56.5 KB gzip (лимит 70), styles.css 23.8 KB (лимит 35).
**Тесты secretary:** 195/195.

## Не подключено / осталось (честно)

| Задача | Статус | Почему |
|---|---|---|
| F7 popover/tooltips | не подключено | нужен e2e/визуал в браузере (в песочнице нет Playwright-браузеров) |
| F8 свайп-ответ, long-press, drag sheet | не подключено | жестовая логика — обязателен живой e2e на `pointer: coarse` |
| F9 drag&drop файлов | не подключено | требует проверки с реальным `DataTransfer` и путём вложений |
| F10 | модуль готов, экраны (`providers.ts`, `run-detail.ts`) не переведены | нужно править рендер экранов + визуальные скины |
| F11 | модуль готов, массово экраны не переведены | 23 экрана — отдельная волна с визуалами |
| F13 включение `customHighlights`/`virtualTranscript`/`shikiCode` | флаги off | нужны e2e 500 сообщений и lazy-чанк |
| F15 DESIGN.md + вынос 195 инлайн-стилей | не сделано | требует дизайн-ревью и визуальных эталонов |
| F17/F18/F19 | не сделано (кроме `⌘\` коллапса) | см. план |
| F20 | каркас есть, строки не вынесены | постепенно |

## Следующий шаг
Поднять Playwright/фикстуры (см. `PROMPT-ENGINEER-ROLLOUT.md`, блок A), прогнать `test:e2e` + `VISUAL=1`, затем включать флаги `shortcutsExt`/`densityCompact` и закрывать F7–F13, F15–F19.
