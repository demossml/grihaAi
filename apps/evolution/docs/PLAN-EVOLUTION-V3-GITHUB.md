# План доработки v3: полная автономия GitHub — читать, обновлять себя, отправлять себя

Дата: 2026-12-30 · Объект: `grisha-evolution` (TS, `main` = `891e77e`) · Основание: аудит после волн 0–6 + принципы Pi CLI/Roam («Roam builds itself», extensions, packages, sessions).

**Цель.** Evolution сам берёт данные из GitHub (issues, код, PR), сам обновляется, сам отправляет на GitHub всё, что создал (отчёты, патчи, **собственные изменения кода**), и это работает на 100% — с гейтами безопасности и без записи в `main` без человека.

---

## 0. Что есть сейчас (после волн 0–6) и чего не хватает

| Возможность | Сейчас | Не хватает |
|---|---|---|
| GitHub-отправка | `publisher.ts`: локальное зеркало `data/github_mirror`, `status: local_only / pending_remote`; сетевых вызовов нет | реальный REST-клиент: ветка, коммит, PR |
| GitHub-чтение | нет | `client.ts`: issues, файлы, PR, коммиты |
| Самообновление | нет | pull → тесты → promote → rollback |
| Отправка себя | нет | архив состояния/кода в `evolution/state-*` |
| Codegen-цикл | `CodegenWorker` + `proposePatch()` | HTTP-эндпоинты, очередь патчей, персист в БД |
| Сессии/роли/пакеты | библиотеки | подключение к worker/API |

---

## 1. Принципы Pi, которые реализуем

- **«Roam builds itself»** (пост Pi): агент пишет плагины и публикует их; приложение собирает себя из плагинов.
- **Extensions/пакеты**: пакет — папка с `pkg.yaml` + `src/plugins/` + `skills/` + `prompts/` + `tests/`; публикуется в git/npm.
- **Sessions**: у каждого самоизменения — своя сессия (ветка дерева), что сделано/почему — в `sessions/*.jsonl`.
- **Trust**: project trust до загрузки; расширения исполняются с правами процесса — значит права = роли + песочница.

---

## 2. Целевая схема

```
GitHub (demo repo) ──REST──> GitHubClient
   ^                           │
   │ push issues/PR/state      ├── GitHubReader     (issues, files, PR, commits)
   │                           ├── GitHubPublisher  (branch → commit → PR)
   │                           └── SelfUpdater      (pull → npm ci → test → promote/rollback)
   │
EvolutionApp ── CodegenWorker (propose→build→test→PR) ── SandboxRunner (data/sandbox)
   └── HTTP API: /api/v1/github/*, /api/v1/patches, /api/v1/self-update
```

Конфиг (`config/evolution.yaml`, только флаги; токен — из env/Vault, не в файле):

```yaml
  github:
    enabled: true
    repository: "demossml/grisha-evolution"
    api_base: "https://api.github.com"
    token_env: "GITHUB_TOKEN"        # имя переменной, не значение
    branch_prefix: "evolution/"
    allow_main_write: false
    allow_main_merge: false
    create_pull_requests: true
    state_branch: "evolution/state"
    self_update:
      enabled: true
      check_interval_minutes: 30
      strategy: "tested_promote"     # pull → npm ci → npm test → promote
      rollback_on_fail: true
```

---

## 3. Компоненты и контракты

### 3.1 `src/github/client.ts` — REST-клиент (на `fetch`, без новых зависимостей)
```ts
class GitHubClient {
  constructor(opts: { repo: string; apiBase?: string; token: string; })
  getDefaultBranch(): Promise<string>
  listIssues(filter: { state: "open" | "closed" | "all"; labels?: string[] }): Promise<Issue[]>
  getFile(path: string, ref?: string): Promise<{ content: string; sha: string } | null>
  listCommits(branch: string, limit?: number): Promise<Commit[]>
  createBranch(name: string, fromSha: string): Promise<void>
  commitFiles(branch: string, message: string, files: Record<string, string>): Promise<{ commitSha: string }>
  createPullRequest(input: { title: string; head: string; base: string; body: string }): Promise<{ url: string; number: number }>
}
```
- Таймаут 20 с, 3 ретрая с backoff на 5xx/429, `X-RateLimit` учёт; ошибки — в `audit_log`.
- `main` недоступен: `createBranch`/`commitFiles` отклоняют `main` и `head=main` (исключение `Refusing to target main`).

### 3.2 `src/github/publisher.ts` → реальная отправка
- `publishReport()` и `publishPatch()`: вместо `status: pending_remote` — вызов `client.createBranch` → `commitFiles` → `createPullRequest`; падение сети → `local_only` + запись в outbox `github_outbox` (таблица) для повторной отправки.
- Возвращать `branch`, `pr_url`, `status: "pr_created" | "local_only"`.

### 3.3 `src/github/selfUpdate.ts` — самообновление
```ts
class SelfUpdater {
  check(): Promise<{ behind: boolean; headSha: string; latestSha: string }>
  apply(candidate: string): Promise<{ ok: boolean; fromSha: string; toSha: string; testLog: string }>
  rollback(): Promise<void>
}
```
Алгоритм `apply`: `fetch` tarball с GitHub → распаковать в `data/updates/<sha>` → `npm ci` → `npm test` → если зелёные: `git checkout main && git merge <sha>` (или копирование + перезапуск `systemctl --user restart grisha-evolution`) → если красные: `rollback`, статус `failed`, отчёт.

### 3.4 `src/github/stateArchive.ts` — «отправить себя»
- Собирает: `git diff main…<sha>`, `sessions/*.jsonl` (сводки), `patch_requests`, `analysis_reports`, `docs/` этого цикла → `evolution/state-<YYYYMMDD-HHmm>` — один коммит + (опционально) PR.
- Секреты прогоняются через `SecretFilter`; `data/*.db`, `node_modules`, `.env` исключены.

### 3.5 Очередь патчей и API
- Таблица `patch_requests` (id, finding_id, title, status, branch, pr_url, attempts, created_at).
- `POST /api/v1/patches` `{finding_id, title, spec, target_paths, acceptance_test}` → `app.proposePatch(...)` → `201 {patch_id}`; `GET /api/v1/patches`, `GET /api/v1/patches/:id`.
- `POST /api/v1/github/sync` (pull+publish), `GET /api/v1/github/status`, `POST /api/v1/self-update/check|apply`.
- Команды владельца: `/evolution github status|pull|push`, `/evolution self-update`.

### 3.6 Подключение сессий/ролей/пакетов
- `InvestigationWorker` создаёт `SessionStore`-сессию: `user` → `assistant` → `summary`; экспорт — в `sessions/`.
- `api/server.ts`: `RoleGuard(actor)` на мутирующих эндпоинтах (agent: propose; owner: merge/apply).
- `PackageRegistry.scan(PACKAGES_DIR)` + `config/plugins.yaml` ссылается на пакеты.

---

## 4. Фазы (по нашей схеме: файлы · тесты · acceptance · срок)

| # | Фаза | Файлы | Тесты | Acceptance | Срок |
|---|---|---|---|---|---|
| A | GitHub REST-клиент | `src/github/client.ts` | `tests/githubClient.test.ts` (mock fetch: issues, файлы, ветка, PR, main-запрет, retry на 503) | все методы на mock; `main` отклоняется | 2–3 д |
| B | Публикация PR (отчёты + патчи) + outbox | `publisher.ts`, `storage/database.ts` (`github_outbox`), `api/server.ts` | `tests/publisherRemote.test.ts` | `publishPatch` → PR на mock; при 500 — `local_only` + запись в outbox; повтор досылает | 2–3 д |
| C | Чтение GitHub (issues → analysis) | `client.ts`, `src/github/reader.ts`, `EvolutionApp` | `tests/githubReader.test.ts` | open-issues с меткой `evolution` создают `analysis_job` (дедуп по номеру) | 2 д |
| D | Самообновление | `src/github/selfUpdate.ts`, `deploy/grisha-evolution.service` | `tests/selfUpdate.test.ts` | зелёный кандидат → promote; красный → rollback, `main` не тронут | 3–4 д |
| E | State-архив + self-push | `src/github/stateArchive.ts` | `tests/stateArchive.test.ts` | коммит в `evolution/state-*`; секретов нет (SecretFilter); дифф self-изменений включён | 3 д |
| F | API/команды + очередь патчей + роли | `api/server.ts`, `storage/database.ts`, `roles.ts` | `tests/apiGithub.test.ts` | эндпоинты работают; agent не может merge/self-update | 2–3 д |
| G | Сессии + пакеты + автозапуск | `investigationWorker.ts`, `packages.ts`, `config/evolution.yaml` | `tests/sessionsWiring.test.ts` | у расследования есть сессия; пакет из `packages/` виден в `status()` | 2 д |

**Итого ≈ 16–20 рабочих дней** (A→B→C→D→E→F→G, строго по порядку; A и C можно параллельно).

---

## 5. Безопасность и гейты

- Токен только из env (Vault), не пишется в лог/коммит; `SecretFilter` перед любым коммитом.
- `allow_main_write: false`, `allow_main_merge: false`: `main` пишет только человек; агент — `evolution/*` + PR.
- Самообновление только по зелёным тестам; rollback при провале; `memory/heap` лимиты как в systemd-юните.
- Kill-switch: `mode: paused` останавливает self-update и codegen; `/evolution pause`.
- Аудит: каждое действие GitHub (`read/push/pr/update/rollback`) — строка в `audit_log` с `actor`.
- Роли: agent — read/propose; owner — review/merge/admin (проверка в `api/server.ts` и `publisher`).

---

## 6. Definition of Done

- [ ] Evolution сам читает open-issues из GitHub и ставит анализ в очередь.
- [ ] Evolution открывает PR в `evolution/*` (отчёт и патч) без ручных команд.
- [ ] Evolution умеет `self-update`: check → apply зелёного → rollback красного.
- [ ] Свои изменения (дифф + сессии + отчёты) отправляет в `evolution/state-*`.
- [ ] `npm test` + `tsc --noEmit` зелёные; всё на mock-fetch без реальных кредов.
- [ ] Ни одного пути записи в `main` из кода агента (тест `Refusing to target main`).
