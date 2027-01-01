# Ремонт фронтенда Гриши — 2027

**Задача:** привести фронтенд `apps/secretary` в рабочее состояние: все экраны открываются, ничего не пропало, иконки на месте, пустые/ошибочные состояния корректные. Бэкенд, API, структура и скиллы не меняются.

**Правила:** блок → фикс → юнит + e2e/браузерная проверка → до 3 итераций → PR → merge в `main` → следующий блок.

**План:** `plan-b8ad84db-12c1-4713-bb39-a54f9098c0ca` (12 шагов: Блок 0 … Блок 11).

## Блок 0. Карта фронта и автоаудит (в работе)

Экраны (`Screen`): chat, rooms, calendar, tasks, memory, providers, widgets, approvals, inbox, jobs, connectors, environments, skills, finance, members, assignments, search, digest, host, devices, workflows, traces, automations, plans, governance, workspace-ops, action-center, run-detail, artifacts, more, settings, design.

Навигация 2027: сайдбар — chat, calendar, tasks, memory; rooms/settings/more — в поповере профиля (`details.side-profile > .side-menu`); more — плитка ссылок.

### Первые результаты (desktop 1440×900)

| Экран | Состояние | Замечания |
|---|---|---|
| chat / calendar / tasks / memory / rooms / more / providers / widgets / approvals / inbox / jobs | OK | — |
| settings | ⚠ | консоль: 500 на одном ресурсе |
| artifacts | ✗ | кнопки `data-screen="artifacts"` нет в «Ещё» |

Остальные экраны — прогнать следующим шагом.

### Наблюдения

1. `?screen=<name>` при загрузке не открывает экран (deep-link не работает), хотя роутер знает `KNOWN_ROUTES`.
2. «Ещё» и «Настройки» спрятаны в поповер профиля — пользователь их не находит; решить в блоке 1.
