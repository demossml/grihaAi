# Pi Roam: разбор и план переноса лучших практик в Гришу

Снимок исследования: `earendil-works/pi` commit `295ba95efc37a1096fe9aea1f6ee518447968008`, `apps/roam`, лицензия MIT.
Статус: только отчёт и план. Код Гриши не изменялся.

## 1. Что такое Pi Roam

- «Небольшая операционная система для агентов»: персональный сервер на своей машине + браузер/тонкий десктоп + мультиплеер.
- Ядро продукта: агентный harness + общее состояние + права + плагины. Почти всё поверх базы — плагины, включая сам coding app.
- Один сервер на «Pi» (машину владельца), один worker-процесс на сессию, страница общается с сервером через WebSocket `/chord`.
- Модель данных: **workspaces (места)** и **things (сущности)**; доступ — через **роли**, а не через права на каждый объект.
- Сессия — это тоже workspace: в ней есть агентская сущность (`pi.sessions.agent`), чат/транскрипт, инструменты, файлы, терминалы, VCS, сабагенты.
- Всё, что видит и делает агент, проходит через контракты, тики (ticks) и admission — page, server и worker видят одни и те же объекты с разными правами.

## 2. Архитектура Pi Roam по слоям

### 2.1. Процессы и границы

- **Server** (`src/server.ts`): HTTP + WebSocket `/chord`, store, все server-фасеты плагинов, маршрутизация к worker-ам.
- **Session worker** (`src/worker.ts`): отдельный процесс на сессию, свой store/лок, свои worker-фасеты; не имеет доступа к worker другой сессии.
- **Supervisor**: перезапускает упавший сервер с backoff; команда `pi-roam` общается с сервером через локальный Unix-сокет (на Windows — именованный pipe + proof key).
- **Page** (`web.tsx`): React/Elanor, сессии, приложения, виды; работает через живые holds к серверу.
- **Code-mode потоки** внутри worker-а: агент вызывает `api("<namespace>")` вместо сотен tool-схем в каждом запросе.
- **Chord**: база для store, транзакций, репликации/подписок, плагинов, сборки и hot-reload.
- **Durable**: durable-агентный harness (задачи переживают падение worker-а, sleep/resume, инструменты, hooks).
- **Radius**: опциональный платный слой удалённого доступа/шаринга; без него Roam работает локально.

### 2.2. Плагины и контракты

- Плагин = папка с `plugin.json`, `plugin.ts`, фасетами `server.ts` / `worker.ts` / `web.tsx` и контрактами.
- Контракты разделены по хостам: `contract.ts` (общее), `contract.server.ts`, `contract.worker.ts`, `contract.web.ts`; `own*.ts` — приватное для плагина.
- Фасет объявляется через `defineFacet((host, self) => ...)`; отдельной регистрации имени нет.
- Всё публичное — через `/v1` entry points; импорт чужого плагина — через npm-контракт (копия при сборке), не через путь в чужую папку.
- Реестры (`Components`, `SessionParts`, `ComposerParts`, `ToolCards`, `EntryRenderers`, `FileViewers`, `MentionTypes`...) и **component tokens** позволяют заменять/расширять UI без форка.
- `namedContext` даёт один React-контекст по имени между разными копиями контракта.
- Плагин можно включить/выключить без рестарта (`pi-roam plugin off/on`), а изменённый код применить через `apply`; apply перезагружает фасеты и перерисовывает открытые страницы, сохраняя адрес/скролл/черновики.
- Если меняется база (`src/`), apply отвечает `restart needed`.

### 2.3. Things layer — доменная модель

- **Thing**: объект плагина (документ, календарь, SSO-хост, модель-провайдер, сессия, агент).
- **Kind**: тип thing: состояние, методы, ticks, контракт и версия.
- **Interface**: контракт, который реализуют разные kinds (например, `machine`: This device / SSH / Radius).
- **Workspace**: место; живёт иерархически, может быть проектом, сессией, приложением; у workspace есть workspace kind.
- **Place**: один thing живёт в одном workspace; наследование сверху вниз, можно скрыть/переопределить (`Disable here`, `Override here`).
- **Party**: person, group или `agent:S` (агенты сессии).
- **Role**: Viewer < Participant < Editor < Admin / None на месте или на thing; роли наследуются вниз, `Private` режет наследование сверху (Admin сверху всё равно проходит).
- **Tick**: одно право/возможность kind-а (Read/Write/Use/...), с минимальной ролью (`atLeast`) и кому даётся (`people`, `agents`, `all`).
- **Reference**: типизированный объект, через который код работает с thing «как вызывающий»; если tick не дан — метода просто нет.
- **Admission** и **Answer**: для каждого caller/thing/workspace вычисляется один ответ с ticks; проверка пишется в commit как `tx.check`, поэтому гонки не проходят.
- **One store, one writer**: `ThingsStore` — единственный писатель таблиц; все записи идут транзакцией, World обновляется внутри коммита до ответа вызывающему.
- **World**: in-memory кэши и производные представления (lists, selections, children, presence, activity, archives) с memoization только там, где реально спрашивают; инвалидация по изменённым строкам.
- **Make path**: `making` → commit → `made`; есть `kept` things из конфиг-файлов, `keyed` things (стабильный id из внешнего ключа), `fixed` things, `override` kinds.
- **Archive/remove**: архивирование одной транзакцией скрывает поддерево; удаление — отдельные фоновые коммиты с хуками `deleted`/`gone`, очисткой records и retry-safe job-ами.

### 2.4. Сессии и агенты

- Сессия — workspace с `AgentKind`; `SessionAccess` вычисляет права на агента сессии **не запуская worker**.
- Desired и observed state разделены: `model`, `location`, `settings` — выбор людей/агентов; `conversations` — то, что реально сообщил worker; report не перезаписывает выбор.
- Worker отчитывается через `OwnAgent` с fencing по `ctx.incarnation` и `seq`; отчёт по архивированной/удалённой сессии запрещён.
- Stop — это не просто `abort`: он ждёт harness, фиксирует счётчик остановок, отменяет Durable-запуск и возвращает отменённые сообщения людей в черновики.
- Сабагенты — строки в `AgentKind`: свои настройки, модель/локация, инструменты, архив; сабагент не может стать main.
- Поиск по транскриптам (`SessionSearch`) проверяет Read tick, не открывает worker; индекс отдельный, cleanup при удалении сессии.

### 2.5. Инструменты агента (harness)

- Инструменты выдаются **набором** (`toolSwitches`/`switchedTools`) на уровне места; у каждого инструмента есть выключатель. Место может выключить отдельный инструмент, переопределить набор или убрать его.
- `thingTools`/`workspaceTools` оставлены только для особых случаев (наборы, настройки, gate).
- Acting kinds (документы, доски) открывают объект на каждый вызов; shaping kinds (coding tools, machines, providers) дают часть harness-а.
- Namespace в code mode: модель видит короткое описание namespace, а инструкции/схемы подтягивает через `api(kind)` по требованию.
- Есть универсальные инструменты вещей: list/open/rename/move/remove/archive/restore/hide/share/invite/ask; kind-ы не плодят свои rename/remove.
- Есть **requests/Inbox**: агент может задать человеку `Question`, запросить роль/объект; это карточки в транскрипте и очередь Inbox.
- `SessionControl` — серверный API для отправки/ответа/остановки сессии с указанием автора (`person`, `plugin`, `agent`).

### 2.6. UI и UX

- **Apps** — данные страницы, а не сервер: приложение выбирается по адресу/workspace (`Opens with`), имеет `AppProps` (root/path/focus/route).
- **Views** — свои экраны kind-ов; **Home** — тайлы приложений; Settings/Share/Invite/Move — отдельные листы и страницы.
- **Chrome**: title bar, rail (на desktop — sidebar, на телефоне — drawer), app switcher, панели, табы сессии.
- **Transcript**: сообщения, run-line со свёрнутыми шагами, tool cards, артефакты, mentions, файлы, вложения, compaction/handoff маркеры, детализация (Answers/Standard/Thinking/Every step).
- **Composer**: send/queue/stop, chat mode vs message agent, mentions (`@`), prompt templates (`/`), файлы drag/drop/paste, footer с моделью/локацией/контекстом/стоимостью, draft per device.
- **Holds**: единый `Hold` (`loading/unavailable/failed/ready`) с `read`/`can`; компонент рендерит только те члены, которые реально показывает; `held` переживает reconnect.
- **Page slots**: состояние переживает remount плагина; при apply страница перерисовывается, но адрес/скролл/открытые панели/черновики сохраняются.
- **Addresses и links**: у всего есть адрес; `useLinks` строит ссылки по id, move/open/replace; deep-link на сессию/объект.
- **Commands и keys**: единая палитра команд ⌘K, горячие клавиши, действия на выделенном объекте.
- **Inbox**: очередь запросов/approval от агентов и людей; unread-бейдж, waiting/history, preview, ответы, undo-decline.
- **Share/Settings**: роли с причинами наследования, Private, invite links, группы, people/groups overview, «Override here/Disable here».
- **Pane grid**: splits/tab groups, панели Files/Changes/Steps/Terminals, на телефоне — sheet.
- **Mobile**: отдельное поведение title bar, drawer, session tabs, bottom sheets, swipe.
- **Three UI extension mechanisms**: replace token, add at place, declare in place; всё документировано в `docs/ui-extension-points.md`.
- **Optimistic UI** и `first wave` запросов; плагин может добавить tool card/entry renderer/composer part/file viewer/mention type без изменения ядра.

### 2.7. Данные, конфиг, безопасность

- Хранимые определения версионируются; изменения только через версию + миграцию + тест на old store; Chord отказывает при несовместимой версии.
- `accepts`/`evolve` позволяют старым holders читать новые контракты.
- Config: несколько слоёв (`pi.json`, device policy `/etc/pi/...`, managed prefs, plugin files), atomic replace, watcher, origin отображается пользователю; конфиг read-only для сервера.
- Секреты — в vault; конфиг хранит только ссылки (`$NAME`, `!command`), не значения.
- Файловая безопасность: приватные каталоги, проверка parent/owner, сокеты через короткий путь, Windows pipe proof key.
- Принципалы — только identity; права читаются данными/admission. `callerKey` не берётся из входа.
- Roles/ticks проверяются и на чтении, и в commit-проверке; отказ не раскрывает, существует ли цель.
- Archive/restore/delete идут через хуки и durable jobs, а не удалением строк «на месте».

### 2.8. Инженерия и тесты

- Тиры тестов: pure → kindServer → testServer → testHarness → componentPage (Chromium) → openPage (весь app).
- Тесты — real server/real browser, без фейкового сервера; ожидание состояния, а не времени; проверка причины (счётчики вызовов), а не только видимого.
- Cost-тесты считают работу (рендеры/запросы/строки), а не миллисекунды; бенчи с бюджетами.
- Много mutation/plan/API-surface/boundary тестов (запрет импорта в чужой `src/`, запрет `ReturnType`-контрактов и т.п.).
- Документация — часть продукта: `docs/*` читают и люди, и агенты через `pi__docs__tools__*`.
- `process.md`: явные правила «кто решает», change/check/review/land, ревью для data/access changes.

## 3. Что стоит взять в Гришу

### Приоритет 1 — продукт и UX (максимальный эффект / средняя цена)

1. **Единая модель Hold** для PWA (`loading/unavailable/failed/ready`) и `read/can`-контракт для компонентов.
2. **Transcript как набор расширяемых частей**: текст, reasoning, tool cards, approvals, artifacts, run-line с шагами, compaction/handoff, file/mention chips.
3. **Composer-архитектура**: отдельные slots (`controls`, `footer`, `below`, `suggestions`, `attach`), send/queue/stop, chat-mode vs agent-mode, mentions `@`, prompt templates `/`, draft per device, footer с моделью/стоимостью/контекстом.
4. **Inbox запросов и approval** как первоклассная очередь: waiting/history, счётчик, карточки в чате, actions approve/reject/decline/undo.
5. **Настройки и Share как отдельные поверхности**: роли с «почему у меня эта роль», Private, invite links, группы, people/groups overview, Override/Disable.
6. **Адреса и deep links**: сессия/чат/комната/объект имеют канонический адрес; links строятся по id, move/open/replace без ручного state.
7. **Command palette + hotkeys** и контекстные действия на выбранном объекте.
8. **Phone/desktop поведение**: drawer, bottom sheets, session tabs, touch-first действия, safe-area.
9. **Apps/Views**: приложение как данные и выбор по workspace (`Opens with`), Home-тайлы, app switcher.

### Приоритет 2 — доменная логика и права

10. **Workspace/Thing/Party/Role/Tick** как явные типы и единый resolver прав; перестать размазывать проверки по роутам.
11. **Private/Inheritance/Override/Disable** для настроек/инструментов/памяти/промптов на уровне комнат/проектов/чатов.
12. **Session как workspace с AgentKind**: desired vs observed state, SessionAccess без запуска worker, Stop с возвратом черновиков, сабагенты как сущности.
13. **Наборы инструментов на место** (`toolSwitches`): включать/выключать tool набором на комнату/проект/пользователя, а не глобальным списком.
14. **Requests/Inbox**: агент просит подтверждение/роль/объект; это не error и не отдельный экран, а карточка+очередь.
15. **Archive/restore/remove hooks** с фоновыми cleanup-job-ами и retry-safe очисткой данных/индексов/артефактов.
16. **Kept/keyed/fixed things**: настройки из конфига, стабильные id для внешних сущностей, встроенные объекты, которые нельзя удалить/переместить.

### Приоритет 3 — runtime и инженерия

17. **Worker на сессию/комнату** (как отдельный процесс или изолированный runner) с fencing-отчётами, heartbeat, перезапуском и восстановлением.
18. **Durable turn/task** с чекпоинтами, resume, idempotency key, повторной доставкой и возвратом отменённых сообщений.
19. **Контракты и реестры фасетов**: manifest, `contract.ts` / `contract.server.ts` / `contract.worker.ts` / `contract.web.ts`, `defineFacet`, component tokens, named contexts.
20. **Live apply / plugin sources**: reload без рестарта для UI/плагинов, `restart needed` для базы; source install/update/disable с диагностикой.
21. **Версионирование хранимых данных**: версия + миграция + old-store test + `accepts`/`evolve` для контрактов.
22. **Config layers**: пользовательский конфиг + policy/админский слой + env, provenance и read-only конфиг; секреты только в vault/ссылках.
23. **Инженерные практики**: тиры тестов, real server/browser, cost-тесты, mutation-проверки, границы импорта, документация для агентов.
24. **Безопасность процессов**: приватные каталоги, проверка parent/owner, локальный сокет/pipe proof, `callerKey` только из admission.

## 4. Что не копировать целиком

- **Chord и Durable как зависимости**: мощные, но это большой внешний рантайм; для Гриши сначала лучше перенять контракты/паттерны, а не тащить всю платформу.
- **React/Elanor/Base UI**: Гриша — vanilla TS PWA; переносить нужно архитектуру slots/tokens/holds, а не библиотеку компонентов.
- **«Всё есть плагин» с нуля**: у Гриши уже есть рабочие модули; полный переход на плагинную ОС — отдельный долгий проект, а не условие улучшения UX.
- **Radius/облачный gateway**: не нужен, пока Гриша работает как личный сервер; достаточно локального/своего туннеля.
- **YOLO shell-доступ агента**: у Pi Roam это открытая проблема alpha (sandboxing обещан позже); Грише нужен sandbox/policy раньше, чем autonomous shell.
- **Копирование кода без проверки MIT-атрибуции и совместимости**: брать идеи/небольшие проверенные куски, а не тянуть экосистему Pi целиком.

## 5. Чего у Гриши сейчас нет (gap map)

| Область | Сейчас в Грише | Разрыв с Pi Roam |
|---|---|---|
| Права | проверки в API/ролях, часть в `secretary-core` | нет единого `Thing/Workspace/Role/Tick` resolver и commit-check |
| Сессии | TurnWorker + чаты/комнаты | нет session worker на процесс, desired/observed, SessionAccess без запуска |
| UI | монолитный vanilla `app.ts` + экраны | нет слотов/токенов/частей, hold-модели, расширяемого transcript/composer |
| Инструменты | tool registry + наборы в конфиге/коде | нет toolSwitches на место с override/disable и Inbox-запросами |
| Плагины | packages + apps, статическая сборка | нет manifest/contract/facet, live apply, source install/disable |
| Данные | миграции по месту/версии | нет единого version/evolve/accepts и old-store тестов на всё |
| Approvals | Action Center/approval service | нет единой Inbox-очереди запросов агента/человека в чате |
| Live state | SSE/WS вручную, reconnect | нет общего hold/подписок, page slots, optimistic UI-фреймворка |
| Адреса | маршруты в state | нет канонических deep links на все объекты/панели |
| Тесты | unit + часть e2e | нет обязательных real-browser/real-server tiers и cost-бюджетов |

## 6. План внедрения в Гришу

### Волна 0 — доменный словарь и контракты (1-2 недели)
- В `packages/secretary-core` (или новый `packages/domain`) описать типы `Thing`, `Kind`, `Workspace`, `Party`, `Role`, `Tick`, `Answer`, `Request`, `SessionState`.
- Реализовать чистый `AccessResolver` (роль + наследование + Private + override/disable + agent party) и unit-тесты на все кейсы.
- Не менять БД: адаптировать существующие rooms/chats/tasks/memories/widgets/approvals к новым типам через адаптеры.
- Ввести `AccessDecision` в API-слое и заменить разрозненные проверки.

### Волна 1 — UX-каркас PWA (2-3 недели)
- Выделить в `apps/secretary/src/ui` реестры: `slots` (composer/controls/footer/below, transcript parts, session header/side), `componentTokens`, `namedRegistry`.
- Ввести `Hold`-модель для async-состояний и `useAction`-аналог (run/overlap, error/refusal).
- Перестроить transcript/composer на части: text/reasoning/tool/approval/artifact/run-line, mentions `@`, prompts `/`, draft per device, queue/steer/stop.
- Сделать единый Inbox: запросы агента, approvals, waiting/history, бейдж, карточки, undo.
- Настройки/Share: роли с причиной, Private, приглашения, группы, Override/Disable.
- Command palette и canonical links/deep links.

### Волна 2 — runtime сессий и инструментов (3-4 недели)
- Выделить `SessionRunner` / `session worker` (сначала в процессе, затем отдельный child process): own lock, heartbeat, fencing, restart/resume.
- Разделить desired/observed state сессии; `SessionAccess` без старта worker.
- Ввести tool sets (`toolSwitches`) на workspace/room с override/disable; перевести tool registry на sets.
- Requests/Inbox API и SessionControl (send/answer/stop с автором).
- Archive/restore/remove с durable cleanup job-ами; keyed/kept/fixed вещи для настроек и внешних id.
- Опционально: durable задачи/чекпоинты для TurnWorker (на базе существующего EffectLedger/agent-kernel, без Durable как обязательной зависимости).

### Волна 3 — плагины и live apply (4-6 недель)
- Manifest `plugin.json`, фасеты `server/worker/web`, контракты по фасетам, `defineFacet`, реестры/tokens/named contexts.
- Plugin source manager (local/npm/git), enable/disable, apply с перезагрузкой фасетов и перерисовкой page без рестарта; `restart needed` для базы.
- Plugin diagnostics: build/check/tests/errors view, документация плагинов для агентов.
- Постепенно перевести встроенные модули (rooms, tasks, widgets, approvals) на контракты, не ломая API.

### Волна 4 — данные, конфиг, безопасность (2-3 недели)
- Единый механизм версий/миграций для stores и контрактов (`evolve`, `accepts`, old-store тесты).
- Слои конфигурации (пользователь/админ policy/device), provenance, read-only config, vault для секретов.
- Приватные каталоги/сокеты, callerKey только из admission, проверка owner/parent.
- Аудит и метрики доступа/отказов; тесты на tenant isolation.

### Волна 5 — тесты и CI-культура (параллельно)
- Ввести уровни: pure / server / harness / component / full-page; real server + real browser.
- Cost-бюджеты (рендеры/запросы/строки), mutation-проверки ключевых правил, API-surface/boundary-тесты.
- Документация как API для агентов (`pi__docs__tools__*`-аналог).

## 7. Конкретные первые задачи (backlog)

1. `packages/secretary-core/access.ts`: `Role`, `Tick`, `Party`, `AccessResolver`, `Answer`.
2. `packages/secretary-core/things.ts`: `Thing`, `Kind`, `Workspace`, `Request`, `ThingRef`.
3. `apps/api` middleware: единый `admit` для REST/WS/SSE; отказ в одном формате.
4. `apps/api` rooms/settings: наследование/Private/Override для tool sets и prompt/instructions.
5. `apps/api` Inbox: таблица `requests`, API list/answer, SessionControl.send/stop.
6. `apps/api` session runner: desired/observed tables, fencing/incarnation, heartbeat.
7. `apps/secretary/src/ui/registry.ts`: slots/tokens/named registries.
8. `apps/secretary/src/ui/hold.ts`: Hold/Action модель и подключение к API.
9. `apps/secretary/src/screens/thread.ts`: transcript parts, run-line, tool/approval/artifact cards.
10. `apps/secretary/src/screens/thread.ts`: composer slots, mentions, prompts, queue/steer/stop, draft.
11. `apps/secretary` Inbox screen + бейдж + карточки запросов.
12. `apps/secretary` Settings/Share: роли, причины, Private, invite links.
13. `apps/secretary` canonical links/deep links + command palette.
14. `apps/api` tool sets: `tool_sets`, `tool_switches`, resolver на workspace; миграция текущих флагов.
15. `apps/api` archive/remove hooks + cleanup jobs.
16. `packages/secretary-data` миграции/версии + old-store тесты.
17. `apps/evolution`/ops: метрики запросов/стоимости/ошибок для новых путей.
18. CI: tiers + boundary/cost тесты.

## 8. Критерии успеха

- Один экран чата: transcript/composer расширяемы плагинами без правки ядра.
- Права на комнату/проект/инструмент/сессию считаются одним resolver и проверяются в commit/транзакции.
- Inbox объединяет approval и запросы агента; агент не получает ошибку вместо запроса.
- Сессия переживает рестарт worker-а, Stop возвращает черновики, worker не пишет в чужую сессию.
- Конфиг и секреты не текут в логи/клиент; Private/наследование работают предсказуемо.
- PWA выглядит и ведёт себя на телефоне как полноценный продукт, а не как набор кнопок.
- Любая новая функция приходит с тестом своего уровня и cost-бюджетом.

## 9. Источники для чтения (в репозитории Pi Roam)

- `apps/roam/README.md`
- `apps/roam/docs/pi-roam.md`, `docs/things.md`, `docs/sessions.md`, `docs/plugins.md`, `docs/harness.md`, `docs/apps.md`, `docs/page.md`, `docs/ui-extension-points.md`, `docs/data.md`, `docs/base.md`, `docs/testing.md`, `docs/target-api.md`
- `apps/roam/src/things/contract.ts`, `store.ts`, `rules.ts`, `make.ts`, `world.ts`
- `apps/roam/src/server.ts`, `worker.ts`, `app.ts`
- `apps/roam/plugins/transcript/README.md`, `plugins/things/README.md`
- `apps/roam/plugins/` — 44 встроенных плагина как примеры контрактов и фасетов
