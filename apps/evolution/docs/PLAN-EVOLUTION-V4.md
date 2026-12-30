# План v4: Evolution как агент, который сам себя совершенствует и сам живёт в GitHub

Дата: 2026-12-30 · Основание: аудит v3 (6/10), сверка с Pi CLI/Roam и текущим кодом (`main` = `891e77e`).

## 0. Почему v3 не давал результата

| Проблема | Факт в коде |
|---|---|
| План v3 уехал в «интеграцию с GitHub» и почти не отвечал на главный запрос — «сам себя улучшает, сам пишет код» | 7 фаз v3: 5 про GitHub, 0 про агент-луп |
| «Песочница» не песочница репозитория | `SandboxRunner.applyAndTest()` пишет файлы в `data/sandbox/<id>/` (пусто) и запускает `npx vitest run` — тесты там падают всегда; `git worktree`, копии репо, диффа нет |
| LLM не видит код, который правит | `prompts/codegen.md` получает только `spec` + пути; ни файлов репо, ни `AGENTS.md`, ни контекста |
| Нет агент-лупа | один ответ LLM = один JSON; нет итераций «прочитал файл → правка → тест → дифф» |
| Codegen недостижим | `proposePatch()` — метод класса; ни HTTP-роута, ни CLI, ни очереди, ни БД |
| Скиллы не «по требованию» | `LLMAnalyst` показывает каталог, но загрузки тела скилла нет |
| Сессии не подключены | `SessionStore` — библиотека; `InvestigationWorker` её не вызывает |
| Плагины полупустые | `CoreContext` не даёт репозиториев; `events:read` — декларация |
| Нет AGENTS.md / контекст-файлов | в TS-репо их нет вообще — а это ядро принципа Pi «context files» |
| Нет самопроверки результата | в плане не было E2E-критерия «сломанный тест → агент починил → PR» |

**Вывод:** нужен не набор библиотек, а работающий замкнутый контур: `наблюдение → постановка → агент с репо в песочнице → тесты → PR → ревью человеком → merge → self-update`. GitHub-автономия — часть этого контура, а не отдельная тема.

---

## 1. Цель (Definition of Done, измеримая)

Evolution способен **без участия человека** (кроме approve/merge):
1. Извлечь задачу из: (а) открытого issue GitHub с меткой `evolution`, (б) находки анализатора, (в) `task_unfulfilled`.
2. Открыть свой репозиторий, найти нужные файлы, **изменить код**, написать/обновить тест.
3. Прогнать тесты в изолированном `git worktree` и получить `git diff`.
4. Открыть PR в `evolution/<id>` с диффом, логом тестов, ссылкой на сессию.
5. После merge человеком — **самообновиться**: подтянуть `main`, выкатить, при провале откатиться.
6. **Отправить себя**: закоммитить свои изменения, сессии, отчёты, метрики в `evolution/state-<дата>`.
7. На всё — сессия в дереве (что читал, что менял, какие тесты), бюджет токенов, аудит.

**Критерий приёмки контура (E2E):** на тестовом репо-фикстуре с одним падающим тестом агент (на стаб-модели по детерминированному сценарию и на реальной модели) проходит шаги 1–4, тест зелёный, PR создан, дифф только в разрешённых путях.

---

## 2. Принципы Pi → конкретные модули (маппинг без пробелов)

| Принцип Pi | В Evolution (файл/модуль) | Статус |
|---|---|---|
| Контекст-файлы `AGENTS.md` вверх по дереву | `src/core/contextFiles.ts` (нет) | **сделать** |
| `SYSTEM.md` / `APPEND_SYSTEM.md` | `prompts/system.md`, `prompts/codegen.md` | есть частично |
| Skills: каталог в промпте, тело по требованию, `/skill:name` | `src/core/skills.ts` + загрузка в агенте | каталог есть, загрузки нет |
| Extensions: фабрика, tools/commands/handlers, изоляция | `src/core/api.ts`, `registry.ts` | есть каркас; нет репозиториев в ctx |
| Агент-луп: сообщение → tool calls → результаты → следующий turn | `src/codegen/agentLoop.ts` (нет) | **сделать** |
| Session tree: id/parent, fork/clone/compact, JSONL | `src/core/sessions.ts` | есть; не подключено |
| Packages: `pkg.yaml` + плагины/скиллы/промпты/тесты | `src/core/packages.ts` | есть; не подключено |
| Trust/permissions: project trust, роли | `src/core/roles.ts` | есть; не применяется в API |
| Any model / provider | `OpenAiCompatibleClient`, `LLMProvider` | есть |
| «Roam builds itself» | контур §1 | **сделать** |
| Sandbox | `git worktree` + лимиты | заменить | 

---

## 3. Архитектура контура

```
issue/находка ──► PatchPlanner (spec) ──► AgentLoop (codegen)
                                              │ инструменты:
                                              │  read_file(path, range)
                                              │  search_files(query)
                                              │  write_file(path, content)
                                              │  run_tests(target?)
                                              │  git_diff()
                                              ▼
                                       Sandbox (git worktree)
                                       data/worktrees/<patch-id>   ← копия репо, npm ci
                                              ▼
                                       git diff + test log
                                              ▼
                                    GitHubPublisher.publishPatch → PR evolution/<id>
                                              ▼
                              человек: review/merge  ──►  SelfUpdater.apply()
                                              ▼
                                 StateArchive → evolution/state-<date>
```

**Песочница = `git worktree`.** `git worktree add data/worktrees/<id> -b evolution/<id>` от `main`, затем `npm ci` один раз (кэш), затем агент правит файлы прямо в worktree; тесты — `npm test -- <файл>`; дифф — `git diff`; при провале — `git worktree remove --force`.

**Агент-луп** (аналог Pi):
- system = `prompts/codegen.md` + `AGENTS.md` (из корня worktree) + каталог скиллов;
- user = spec + список файлов-целей + acceptance-тест;
- каждый ответ модели: `{"tool": "<name>", "args": {...}}` или финальный `{"done": true}`; результаты инструментов — в историю;
- max 12 итераций, токен-бюджет `development.token_budget_per_patch` (20000), таймаут 5 мин;
- каждый шаг (сообщение, tool call, результат) пишется в `SessionStore` как entry — сессия = аудит и есть контекст при «компакте».

---

## 4. GitHub-автономия (часть того же контура)

- **Read:** `GitHubClient` (fetch, без новых зависимостей): `listIssues({labels:["evolution"]})`, `getFile`, `listCommits`, `createBranch`, `commitFiles`, `createPullRequest`; `main` запрещён.
- **Push:** `publisher.publishPatch/publishReport` → реальные коммит+PR; при сетевой ошибке — `github_outbox` (таблица) и ретрай при следующем tick.
- **Self-update:** `SelfUpdater`: `check()` → `apply(sha)`: `git fetch && git worktree` кандидата → `npm ci && npm test` → зелёно: `git checkout main && git merge --ff-only <sha>` → рестарт через systemd → при провале `git reset --hard <oldSha>` + отчёт; `main` правит только человек, агент лишь запускает merge уже принятого PR.
- **State push:** `StateArchive` собирает `git diff <prev>..main`, `sessions/*.jsonl`, `data/reports/*.md`, `patch_requests` (JSON) → одна ветка `evolution/state-<YYYYMMDD-HHmm>` → PR (или коммит, если разрешено); прогон через `SecretFilter`.
- **Триггеры:** `/api/v1/github/*`, `/api/v1/patches`, `/api/v1/self-update/*`, команды `/evolution github|self-update|patch`.

---

## 5. Фазы (строго по порядку; файлы · тесты · acceptance · срок)

| # | Фаза | Файлы | Тесты | Acceptance | Срок |
|---|---|---|---|---|---|
| A | Контекст-файлы + загрузка скиллов | `src/core/contextFiles.ts`, `src/core/skills.ts` (load on tool), `prompts/system.md` | `tests/contextFiles.test.ts`, `tests/skillsLoad.test.ts` | `AGENTS.md` поднимается вверх по дереву до root; агент видит каталог, тело — только по `loadSkill` | 1–2 д |
| B | Git-worktree песочница | `src/codegen/worktreeSandbox.ts`, `src/codegen/sandbox.ts` | `tests/worktreeSandbox.test.ts` (tmp git repo) | `apply` создаёт ветку `evolution/<id>` от main; тесты в worktree; возвращает `git diff` + лог; ошибка → worktree удалён | 2–3 д |
| C | Агент-луп (tools) | `src/codegen/agentLoop.ts`, `src/codegen/tools.ts`, `src/codegen/codegenWorker.ts` (переписать на луп) | `tests/agentLoop.test.ts` (stub LLM: read→write→run→done; лимит итераций; бюджет) | агент читает файл, пишет правку, прогоняет тест, возвращает дифф; шаги записаны в сессию | 3–4 д |
| D | Сессии в контуре | `src/core/sessions.ts`, `src/codegen/agentLoop.ts`, `investigationWorker.ts` | `tests/sessionsWiring.test.ts` | у патча и у расследования есть сессия; экспорт JSONL | 1–2 д |
| E | GitHub-клиент + публикация | `src/github/client.ts`, `publisher.ts`, `storage/database.ts` (`github_outbox`) | `tests/githubClient.test.ts`, `tests/publisherRemote.test.ts` (mock fetch) | issue читается; ветка+коммит+PR создаются; при 500 — outbox и ретрай; `main` отклонён | 2–3 д |
| F | Чтение issue → задача | `src/github/reader.ts`, `EvolutionApp`, `PatchPlanner` | `tests/githubReader.test.ts` | open issue с меткой `evolution` создаёт patch-запрос ровно один раз (дедуп по номеру) | 1–2 д |
| G | Self-update + state push | `src/github/selfUpdate.ts`, `src/github/stateArchive.ts`, `deploy/grisha-evolution.service` | `tests/selfUpdate.test.ts`, `tests/stateArchive.test.ts` | зелёный кандидат — promote, красный — rollback; state-ветка без секретов | 3–4 д |
| H | API, роли, очередь патчей | `api/server.ts`, `api/config.ts`, `roles.ts`, БД `patch_requests` | `tests/apiPatches.test.ts` | `POST /api/v1/patches` → `201`; agent не может merge/self-update | 2–3 д |
| I | E2E-фикстура | `tests/fixtures/e2e-repo/`, `tests/e2e.selfImprove.test.ts` | — | фикстура с падающим тестом: агент (стаб) → правка → тест зелёный → PR создан → diff в разрешённых путях | 2–3 д |

**Итого ≈ 18–26 рабочих дней.** A→B→C — ядро («сам пишет код»), E→F→G — GitHub-автономия, I — доказательство, что всё работает вместе.

---

## 6. Безопасность

- Токен GitHub — только env/Vault (`github.token_env`), не логируется; `SecretFilter` на всё, что уходит в коммит/PR.
- `allow_main_write: false`, `allow_main_merge: false`: агент — только `evolution/*` + PR; merge — человек; `self-update` лишь применяет уже смерженный `main`.
- Лимиты агента: ≤5 файлов, ≤300 строк, ≤12 итераций, токен-бюджет на патч, таймаут 5 мин.
- Разрешённые пути меняются: только `src/plugins/`, `skills/`, `tests/`, `prompts/`, `docs/`; запрещены `src/core/`, `src/security/`, `src/storage/`, `src/app/`, `config/`.
- Kill-switch: `mode: paused` / `/evolution pause` останавливает и луп, и self-update; worktree-каталоги чистятся.
- Аудит: `github_read`, `patch_proposed`, `patch_tested`, `pr_created`, `self_update_applied|rolled_back`, `state_pushed` — с actor.

---

## 7. Риски и ответы

| Риск | Ответ |
|---|---|
| Агент «сломает» репо | worktree + тесты + дифф ограничен; merge только человек |
| Стоимость токенов | бюджет на патч, max итераций, дешёвая модель для кодинга |
| Приватный доступ к GitHub | токен в Vault, роль токена `contents:write`, `pull_requests:write`, только этот репозиторий |
| Self-update ломает прод | сначала `npm test` кандидата, promote только зелёного, rollback на `oldSha`, рестарт через systemd с `Restart=always` |
| Расхождение планов и кода | критерий приёмки каждой фазы — тест; E2E-фикстура — обязательный gate перед «готово» |

---

## 8. Чек-лист «готово на 100%»

- [ ] A: `AGENTS.md` + загрузка скиллов работают в промпте агента.
- [ ] B: песочница = `git worktree` от `main`, тесты в ней, дифф возвращается.
- [ ] C: агент-луп с tools и лимитами; шаги в сессии.
- [ ] D: сессии у патчей и расследований; JSONL-экспорт.
- [ ] E–F: чтение issue → patch-запрос; PR в `evolution/*`; outbox.
- [ ] G: self-update с rollback; state-архив без секретов.
- [ ] H: API + роли; агент не может merge.
- [ ] I: E2E-тест «сломанный тест → исправлено → PR» зелёный; `npm test` и `tsc --noEmit` зелёные.
