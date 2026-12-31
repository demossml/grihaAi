# Флаги 2027 (дизайн, календарь, плавность)

| Флаг | Что включает | Откат |
|---|---|---|
| `design2027` | `data-design="2027"` на `<html>`, токены «Тёплый графит», 4-колоночный каркас, диалог подтверждения, CSS-табы, тултипы, тумблер в настройках, deep-links | выключить флаг |
| `chatHub` | колонка «Чаты» с поиском и подвалом «Новая комната» в десктопном каркасе | выключить — колонка исчезнет |
| `roomsMobileTab` | нижний мобильный бар `Чат · Комнаты · Календарь · Ещё` | выключить |
| `calendarScreen` | пункт «Календарь», экран календаря с видами Неделя/День/Месяц, плитками статистики и карточкой источников (.ics + Google) | выключить |
| `calendarDock` | док календаря и попап агенды над composer | выключить |
| `roomTasks` | карточки поручений в сообщениях | выключить |
| `smoothScroll2027` | якорный скролл после мутаций, плашка новых сообщений, ограничение стрима при скрытой вкладке | выключить — вернётся прежний scrollTop-подход |

Приоритет: URL `?ff=design2027:0,calendarDock:0` → `localStorage["griha_ff_v1"]` → `DEFAULTS` (после W-P8 все перечисленные — `true`; откат — `?ff=design2027:0` или `setFlagOverride`).

Инвариант: при выключенных флагах разметка экранов не содержит `ph-nav`/`ph-chats`/`caldock`/`task-card`/`new-pill` — проверяется тестом `apps/secretary/src/app-flags-parity.test.ts`, CSS 2027-скопа — там же.

## W-P8 (паритет с концептом v9)

- Включены по умолчанию: `design2027`, `chatHub`, `roomsMobileTab`, `calendarScreen`, `calendarDock`, `roomTasks`, `smoothScroll2027`.
- Откат одним переключателем: `?ff=design2027:0` (и/или остальные по отдельности) либо `setFlagOverride(flag, false)`.
- Проверка: `apps/secretary/src/app-flags-parity.test.ts` (дефолты, гейтинг в `app.ts`/`theme.ts`, CSS-скоуп), `ui/design-css-contract.test.ts`, e2e `design-2027-concepts.spec.ts`.
