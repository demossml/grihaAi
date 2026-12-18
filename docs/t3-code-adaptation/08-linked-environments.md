# 08. Linked environments / удалённые машины

## Цель
Как T3 Code «linked environments»: несколько машин/инсталляций Гриши связаны между собой; PWA/Telegram может выбрать окружение, видеть health и выполнять команды с учётом прав.

## Текущее состояние
- `apps/api/src/peer-links.ts`, `routes/peers.ts` - peer links/relay и события (частично).
- `apps/api/src/routes/control.ts` - control-plane события/стримы.
- `apps/agent` работает на Mac mini/VPS отдельно; общий volume `/data` локально.

## Подпункты и решения

### 8.1. Регистрация окружения
- `POST /api/remote/environments/pair/start` -> pairing code (TTL 5 мин, hash в БД).
- `POST /api/remote/environments/pair/claim` на целевой машине -> `environmentId`, `environmentToken` (scoped, revocable).
- Хранить: id, name, url, mode, capabilities, lastSeen, version, status.
- Только владелец может добавлять/удалять окружения.

### 8.2. Транспорт relay/pull
- Вариант A: target machine открывает исходящее подключение к hub (polling/WS/SSE) - работает за NAT/VPN.
- Вариант B: прямой HTTPS RPC, если есть публичный адрес.
- Hub маршрутизирует команды по `environmentId`; события возвращаются с `environmentId`.
- Для polling: `GET /api/remote/environments/:id/commands?wait=25s` (long poll) + `POST /commands/:cmdId/result`.

### 8.3. Команды и модель данных
- `remote_commands`: id, environmentId, type (`chat.send`, `turn.cancel`, `approval.decide`, `health.check`), payload, status (`queued/sent/done/failed`), idempotencyKey, createdAt/expiresAt.
- Команда содержит issuer scopes; target проверяет пересечение со своими capability.
- Результаты/события: `remote_events` с seq; клиент использует тот же SSE-контракт.

### 8.4. Health и версии
- Heartbeat каждые 15-30 с: `version`, `uptime`, `providerStatus`, `queueDepth`, `dbOk`.
- Если heartbeat > 60 с -> offline; PWA показывает бейдж.
- Проверка минимальной совместимой версии; warning при расхождении.

### 8.5. Безопасность
- Environment token только на target; hub не хранит его в открытом виде.
- Взаимная аутентификация: hub подписывает команды, target проверяет; ответы подписаны/через TLS.
- Ограничение: один environment не может выполнять команды другого; audience-bound токены.
- Отзыв окружения -> все его команды/токены инвалидируются.

## Файлы
- `apps/api/src/remote/environments.ts` + `routes/remote.ts`.
- `packages/secretary-data/src/store.ts` - environments, remote_commands, remote_events.
- `apps/agent/src/runtime/remote/agent-relay.ts` - target-клиент на машине с агентом.
- `apps/secretary/src/app.ts` - экран environments/status.

## Оптимизация
- Long-poll/WS вместо частого опроса; backoff при offline.
- Батчинг событий; хранение только N последних дней.
- Не гонять большие файлы через hub: только ссылки/подписанные URL.

## Тестирование
- Unit: pairing TTL/one-time; подпись команд; audience/scope mismatch -> reject.
- Integration: два локальных environment (fake target) -> команда chat.send доходит, события возвращаются.
- Offline: heartbeat пропал -> status offline; команда не теряется (queued/expire).
- Security: чужой environment/токен не может выполнить команду; revoke работает.
- E2E PWA: добавить окружение по коду, переключиться, увидеть health.

## Критерии приёмки
- Можно связать минимум два окружения без публичного порта target (через relay/polling).
- Команды/события идемпотентны, авторизованы и аудируются.
- PWA показывает статус и переключает target environment.
