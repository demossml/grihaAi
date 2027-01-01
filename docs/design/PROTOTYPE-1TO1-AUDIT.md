# Аудит соответствия прототипу v9 — 3 итерации (2027-01-01)

Эталон: `docs/design/griha-visual-concept-2027-breezy-v9.html`  
SHA-256: `abc1fc7e93f2f90c5defe6150e7d1d8d19e2b897d04423679737ed471e53b7a0` (79 892 B, `<style>` 39 217 символов).  
База: `main` `378ca63e`, PR в `main` merge-commit.

## Итоговые доказательства

| Проверка | Команда | Результат |
|---|---|---|
| Генератор/реестр | `node scripts/extract-prototype.mjs --check` | OK, детерминирован; 29 light / 24 dark токена, 7 media, 4 keyframes (`p27-*`), 370 правил, 7 экранов, 8 фрагментов, 25 иконок |
| Unit/контрактные тесты | `npm test -w @griha/secretary` | **297 pass / 0 fail** (в т.ч. `prototype-parity`, `design-tokens`, `design-css-contract`, `prototype-dom`, `calendar-event`, `receipts`) |
| Сборка | `npm run build` | **40/40 tasks ok** |
| E2E | `npx playwright test e2e/design-2027-{parity,business,concepts,shell,a11y,visual}.spec.ts e2e/a11y.spec.ts` | **43 pass / 0 fail** |
| Визуальные эталоны | `e2e/design-2027-concepts.spec.ts-snapshots/` (18) + `e2e/design-2027-visual.spec.ts-snapshots/` (3) | 21 PNG, допуск 0.5% (concepts) / 1% (legacy visual), маски времени/счётчиков |
| A11y (axe, WCAG 2.0/2.1/2.2 AA) | `e2e/a11y.spec.ts` + `e2e/design-2027-a11y.spec.ts` | 0 critical/serious на 5 десктоп-экранах × 2 темы, 3 мобильных × 2 темы, chat/rooms, обе темы |
| Бюджет PWA | `npm run size:pwa` | app.js 65.2 KB / 70 KB; runtime 3.9 KB / 8 KB; styles.css 34.7 KB / 35 KB — **ok** |
| Скрипты | `npm run test:scripts` | pass |

## Итерация 1 — генератор, CSS-слой и DOM-каркас

Найдено и исправлено:
- генератор `scripts/extract-prototype.mjs` считал `bytes` по `html.length`, не хранил dark-токены/правила/экраны/фрагменты/иконки, не скоупил `@container`/`@starting-style`/`.chips`, утекал `:root`; переписан парсер, реестр v2, добавлен `--check`;
- второй слой `design-2027.css` (94 дубля селекторов) удалён; CSS собирается в 2 прохода (`styles.base.css` + `styles.p27.css` → `concat-css.mjs`), 2027-слой идёт последним без `!important`;
- `shellClasses`: `.app` / `.app.with-chats` вместо `.mini-shell…ph-nav app` и `.with-c`; `chatsColumnHtml` без `.ph-chats`;
- мобильная навигация: `href` + `data-action="nav" data-screen`; Q6 больше не уводит на 404;
- «Задачи» получили `.screen.tasks-screen`, панель задачи — `.tabs`;
- календарь/комнаты/галерея/«Ещё» переведены на прототипные `.appbar`, `.calwrap`, `.daystrip`, `.agenda/.ev`, `.src`, `.board/.bcard`, `.ph-*`, `.field/.card`;
- `screens/design.ts`, `tasks.ts`, `rooms.ts`, `calendar.ts`, `more.ts`, `thread.ts`, `chats-column.ts` обновлены.

| Экран | Расхождение | Изменение | Доказательство |
|---|---|---|---|
| Каркас/чат | старый shell, `.with-c`, второй CSS-слой | `ui/shell.ts`, `styles-2027.css`, `p27-states.css`, удалён `design-2027.css` | `design-css-contract`, `shell.test`, `design-2027-shell` |
| Тред | нет `orb/body/who/text/meta`, код без `chead/lang/copy`, композер без `composer-foot/chips` | `screens/thread.ts`, `ui/markdown-lite.ts`, `ui/task-card.ts`, `ui/code-highlight.ts` | `prototype-dom.test.ts`, `design-2027-parity` (Q1/Q7) |
| Комнаты | нет `.chat-item`, мобильные `.rooms-search`/`.rooms-page` | `screens/rooms.ts`, `ui/chats-column.ts`, `ui/calendar-view.ts` | `rooms.test`, `design-2027-parity` Q6 |
| Календарь | старый `.screen-head`, `.ph-days` на десктопе | `screens/calendar.ts`, `ui/calendar-view.ts`, `ui/calendar-sources.ts`, `ui/inspector.ts` | `calendar.test`, `design-2027-parity` Q4 |
| Галерея/Задачи | `confirm-dialog`/Tailwind, нет `.screen` | `screens/design.ts`, `screens/tasks.ts`, `screens/more.ts` | `design-2027-parity` Q8/Q7, `design.test` |

## Итерация 2 — бизнес-логика и доступность

Найдено и исправлено:
- `calendar-new` был toast-заглушкой, `calendar-item-open` открывал только комнату → добавлены форма события (`ui/calendar-event.ts`), `POST/PATCH/DELETE /calendar/events`, панель деталей, RSVP-совместимые действия, подтверждение удаления, Escape, блокировка двойной отправки, inline-ошибки;
- комнаты: `GET /conversations/:id/receipts` и `GET /rooms/:id/tasks` загружаются в `loadActiveRoom`; галочки `.tick.read/.tick.pending` в `.rm .under`, задачи комнаты в инспекторе;
- календарь подгружается на старте для дока (`calendarDock`), клик по дню и Escape для `.caldock-pop` работают;
- критичный баг тёмной темы: легаси `body.dark` переопределял `--muted/--accent/...` на `body`, из-за чего прототипные алиасы не действовали в dark; алиасы продублированы на `:root[data-design="2027"] body` в `p27-states.css`;
- axe: исправлены контрасты мелких подписей (sidebar/appbar/tabs/док/календарь/инспектор/пилюли/поля) — осознанные отклонения от палитры прототипа только для текста < 14px и активных состояний, зафиксированы в `p27-states.css` комментариями `A11Y`.

| Сценарий | Изменение | Доказательство |
|---|---|---|
| Создание/детали/удаление события | `ui/calendar-event.ts`, `app.ts` handlers, `state.ts`, `types.ts` | `e2e/design-2027-business.spec.ts` (3 сценария), `calendar-event.test.ts` |
| Создание события без названия | inline `.field-error`, форма не закрывается | `design-2027-business` |
| Поиск по чатам | `chats-column.ts` `.chats-search` + input, сохранение фокуса | `design-2027-business`, `chats-column.test.ts` |
| Read receipts | `roomReceipts` state, `.tick` в комнатах | `receipts.test.ts` |
| A11y | контрастные overrides в `p27-states.css` | `a11y.spec.ts`, `design-2027-a11y.spec.ts` (axe matrix) |

## Итерация 3 — финальный аудит, исправления и эталоны

Найдено и исправлено:
- правило `:root[data-design="2027"] .mini-shell, .app-shell { all: unset; }` сбрасывало высоту/сетку `.app`: высота была `auto` (скриншеты 1671–3251px вместо 876px), мобильный `.scr` — 329px вместо 844px; правило удалено, высота `.app` = `calc(100dvh - 24px)`, мобильный `.scr` = `100dvh`;
- `scripts/icon-version.mjs` при каждой сборке копировал уже версионированные PNG (`chat.vX.vX…png` → ENAMETOOLONG); добавлен фильтр `VERSIONED_PNG_RE`, тест идемпотентности в `icon-version.test.ts`;
- мобильный тред: `.ph-composer`; активная комната: `.main.room`, `.room-head`, `.rmessages`, `.rm/.bub/.under/.rav`, `.rcomposer`, вложения; `chats`-колонка скрыта в комнате (3-колоночный макет, как в прототипе);
- снапшоты стабилизированы (`page.mouse.move(0,0)`), перегенерированы 18+3 эталонов; галерея/инспектор больше не «прыгают».

| Экран | Итог | Доказательство |
|---|---|---|
| Десктоп 1280×900, 5 экранов × 2 темы | 10/10 снапшотов 0.5% | `e2e/design-2027-concepts.spec.ts` |
| Мобайл 390×844, 3 экрана × 2 темы | 6/6 снапшотов 0.5% | там же |
| Галерея × 2 темы | 2/2 | там же |
| Legacy visual | 3/3 | `e2e/design-2027-visual.spec.ts` |
| Business flows | 3/3 | `e2e/design-2027-business.spec.ts` |
| A11y axe | 8/8 | `e2e/a11y.spec.ts`, `e2e/design-2027-a11y.spec.ts` |

## Осознанные отклонения от буквального эталона

1. `.app.with-chats` (в прототипе строка 434), а не `.with-c` из раннего описания задачи. `.with-chats` только на чате; комнаты/календарь — `.app` (3 колонки), как в макете.
2. В v9 HTML/CSS отсутствуют `.suggest`, `.stats`, `.confirm-dialog`, `.task-card`, `.task-detail` — продуктовые расширения вынесены в `p27-states.css` (`[data-design="2027"]`), стили прототипных классов там не дублируются.
3. Витринные `.page/.topline/.caption/.phone` не переносятся в продукт (это chrome концепт-страницы); экранная часть `.scr/.ph-*` перенесена.
4. Веб-шрифты запрещены: используется системный fallback-стек из прототипа (`Inter` → `ui-sans-serif`, `Geist Mono` → `ui-monospace`).
5. A11y-отклонения: для текста < 14px и активных состояний контраст поднят до WCAG AA (`--ink-2`, `--accent-deep`/`--accent`, затемнённые пилюли в светлой теме); это единственные переопределения палитры, помечены `A11Y` в `p27-states.css`.
6. Месячная сетка календаря, список комнат/людей, настройки, память, подтверждения и служебные экраны — продуктовые экраны на примитивах и токенах прототипа (в v9 их нет).
7. Активность/файлы панели задачи используют доступные данные задачи (`task.comments`/поля); отдельный HTTP GET истории задач не добавлялся, схема БД не менялась.
8. Счётчики реестра по фактическому парсеру: 165 HTML-классов (включая `tiny`), 184 CSS-класса, 358 селекторов, 370 правил; в постановке фигурировали 164/360 — расхождение вызвано методом подсчёта (классы в CSS-строках/`class=`), все правила эталона перенесены дословно и проверяются `--check`.
9. Визуальные эталоны (PNG) сняты и проверяются на регресс в текущем окружении; пиксельное сравнение с самим HTML-прототипом не автоматизировано (разная витринная обвязка), эквивалентность DOM-классов и деклараций CSS проверяется контрактными тестами.

## Известные ограничения

- CI GitHub может быть недоступен из-за биллинга — локальные прогоны выше являются доказательством; после пуша статус проверок фиксируется в PR.
- Деплой не выполнялся.
- Бюджет стилей вплотную к лимиту (34.7 / 35 KB gzip); дальнейшее добавление CSS требует ревизии/удаления продуктовых правил.
- Панель активности задачи показывает статус/срок (без отдельного GET `/tasks/:id/events`).
- В мобильном треде корневой контейнер — `.app` (свёрнутый media-запросами в одну колонку) с `.ph-top/.ph-thread/.ph-composer/.ph-caldock/.ph-nav`; отдельный витринный `.scr` используется на остальных мобильных экранах.

## Дополнительный проход сверки с запущенным эталоном (2027-01-01, после замечаний)

Эталон запущен в Chrome из файла `docs/design/griha-visual-concept-2027-breezy-v9.html`; сняты скриншоты 7 экранов × 2 темы и `prototype-metrics-*.json` (артефакты: `test-results/prototype-v9-audit/`), затем сняты те же селекторы с приложения и сверены bbox/computed style.

Исправлено по фактам замеров:
- **Мобильный тред был шириной 200px** (`.app.with-chats` сохранял 2-колоночную сетку на ≤760px): корень переведён на `.scr`, сайдбар/чаты/инспектор не рендерятся; `.ph-top/.ph-thread/.ph-caldock/.ph-composer/.ph-nav` теперь 390px (`.ph-top` 62.5px, `.ph-caldock` 52px, `.bar` 44px — как в эталоне).
- **Сообщения комнаты были шириной 24px** (`.message-list` схлопывался как flex-item из-за `margin:0 auto; max-width:900px`): добавлен `.col`/`width:100%`, `max-width:none` для `.rmessages`; `.room-head` 670×58.2 (эталон 670×58.2); `.rmessages` 670px; `.bub` больше не схлопывается; `.under` — только `HH:MM` + `.tick`; продуктовые `.meta`/action-bar в `.rm` скрыты.
- **`.appbar` был 62px/padding 16** из-за легаси `.thread-appbar`: убран лишний класс и добавлено переопределение; `.appbar` 56px/padding 0 18px.
- **Появилась page-chrome эталона на десктопе**: `.page` (max-width 1280, padding 28 24 64), `.app` width 1232, auto height/min 760. Замеры совпали: side 220, chats 250, main 460, `.col` 412, `.composer` 412 (высота 60 vs 56), `.insp` 300; календарь: appbar 670×56, `.daystrip` 626, `.day` 82.6×71.8, `.ev` 626×90.3, инспектор `.card` 271×264.6; галерея: `.page` 1280, `.board` 1232, колонки 88px, `.bcard` 608×186.3 (эталон 608×182.3).
- **Галерея** вынесена из `.app`-каркаса в отдельный `.page` с `.topline/.caption`; разметка `.board` — ровно 4 × `.bcard.c6` как в эталоне; табы — `<a>`.
- **Сайдбар**: ws-icon — SVG-домик, заголовки «Рабочее пространство / Principal · Гриша», основная навигация — 4 пункта (`.navi`); остальные разделы (Комнаты/Люди/Ещё/Настройки) — в поповере по клику на профиль.
- **Колонка чатов**: исправлен баг «Гриша → Атлас · запуск» (личный чат больше не берётся из комнаты), «Гриша» закреплён первым, иконки комнат по вариантам (щит/молния) как в эталоне.
- **Композер**: `.composer` — компактная пилюля (attach «+», textarea, send) 412px; продуктовые инструменты (голос/live/режимы/модель) убраны в `<details class="composer-tools">` в `.composer-foot`; на мобиле композер только textarea+send; в комнате `.composer-foot` скрыт, `.rcomposer` 670×84.
- **Календарь**: исправлен дубль периода («Январь 2027 – январь 2027» → «Январь 2027»); `.ev` получил описание из notes/location, теги типа/комнаты/статуса и кнопки по типу; `reminder-done`; статистика перенесена в инспектор карточкой «Неделя» (`.kv`), добавлена карточка «Кнопка “Сегодня”»; `.caldock` больше не рендерится в экране календаря.
- **Мобайл-календарь**: `.ph-calhead` = `.row1` + отдельный `<small>`, иконки 30×30, `.ph-fab` 46×46 `position:absolute`; `.ph-calbody` — `.lbl` + упрощённые `.ev` (60px высотой, без тегов/кнопок); `.ev` на десктопе 90.3px как в эталоне.
- **Инспекторы**: чат — 3 карточки `.lbl` + `.card` + `.kv` («Сегодня/Последние действия/Контекст»); комната — «Комната/Какие галочки/Задачи комнаты»; календарь — «Источники/Неделя/Кнопка Сегодня».

Остаются осознанные/незакрытые отличия:
- `.composer` высота 60px vs 56px (textarea/поле `field-sizing`); `.insp` карточка чата выше из-за реальных данных.
- `.seg` видов календаря стилизован продуктово (в эталоне CSS `.seg` описаны только для отсутствующего `.cal-top`, фактически в файле — браузерные кнопки).
- Демо-контент: сообщения/события/участники в приложении реальные/сидовые, не тексты макета; для точного визуального сравнения нужен demo-seed.
- A11y-палитра: ради AA изменены цвета мелких подписей/пилюль/неактивных пунктов (см. блоки `A11Y` в `p27-states.css`).
- Веб-шрифты не подключены (системный fallback).
- Экраны вне v9 (Задачи, Настройки, Память, Люди, «Ещё») продуктовые; для них эталона нет.
