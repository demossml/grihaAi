# 07. Remote/control plane: сессии, токены, RPC

## Цель
Как в T3 Code: внешний клиент (PWA/desktop/другой сервер) может безопасно управлять Гришей на удалённой машине (Mac mini/VPS): читать состояние, отправлять сообщения, подтверждать approvals, получать события.

## Текущее состояние
- `apps/api/src/routes/peers.ts`, `apps/api/src/peer-links.ts`, `apps/api/src/routes/auth.ts`, `apps/api/src/routes/control.ts`, `apps/api/src/remote.test.ts`, `peers.test.ts`.
- Есть OAuth metadata / PKCE exchange, scoped tokens, peer links/relay (частично из Griha 3.0).
- `/api/app/*` пока в основном single-owner PWA с cookie.

## Подпункты и решения

### 7.1. Модель окружения
- `environment`: id, name, baseUrl, publicKey, mode (`local|remote`), status (`online/offline`), lastSeenAt.
- Один локальный environment создаётся автоматически; удалённые добавляются pairing-кодом.

### 7.2. Pairing и OAuth
- Pairing: локальный владелец генерирует код (короткий, TTL, одноразовый); удалённый клиент обменивает на pairing token; хранить hash.
- OAuth/PKCE для `/api/remote/oauth/authorize` + `/token`: scopes, code_verifier, короткий access token, refresh.
- `modeLimit` (readonly/approve/control) — нельзя расширить при refresh, только сузить.
- Все токены: `scopes`, `environmentId`, `expiresAt`, `revokedAt`; проверка на каждом запросе, аудит.

### 7.3. Транспорт RPC/событий
- HTTP JSON команды + SSE для событий (как `/api/app/chat`), при необходимости WebSocket для интерактивных сессий.
- Команды: `chat.send`, `turn.cancel`, `approval.decide`, `environment.status`, `conversation.list`, `conversation.messages`.
- Поток событий: те же `TurnEvent` + `environment.heartbeat`; reconnect по `Last-Event-ID`.
- Idempotency-Key на все мутации; rate limit per token/environment.

### 7.4. Безопасность
- Не публиковать управляющий порт без TLS; только через Caddy/обратный прокси.
- Токены в `Authorization: Bearer`, не в query (кроме одноразового pairing); аудит без секретов.
- Ограничение частоты, лимит тела, CORS только для разрешённых origin.
- Remote enforcement: capability проверяется и на target-машине, и на issuer.

### 7.5. Client UI
- PWA: экран «Окружения» - список, статус, добавить по pairing-коду, отозвать.
- Переключатель target environment в чате; pending approvals показываются со всех окружений.

## Файлы
- `apps/api/src/routes/remote.ts` (новый) или расширение `peers.ts`.
- `apps/api/src/remote-auth.ts` (pairing/PKCE/токены).
- `apps/api/src/routes/auth.ts` (OAuth metadata).
- `packages/secretary-data/src/store.ts` - environments/tokens/pair codes.
- `apps/secretary/src/app.ts` - экран environments.

## Оптимизация
- Короткий TTL access token + refresh; не делать тяжёлый DB lookup на каждый SSE-чанк.
- Heartbeat/keepalive для определения offline; кэш статусов с TTL.
- Не дублировать потоки событий: один SSE на environment/клиент, мультиплексирование по turnId.

## Тестирование
- Unit: PKCE mismatch/replay, expired/revoked token, scope narrowing.
- Integration: pairing → authorize → chat.send → SSE events → approval.decide.
- Security: один tenant не может управлять другим; readonly не может send/approve; токен не расширяет scope.
- Reconnect: обрыв SSE -> события догоняются.
- E2E PWA: два окружения, переключение, статус offline.

## Критерии приёмки
- Удалённый клиент управляет Гришей только в рамках выданных scopes.
- Pairing/OAuth одноразовые/отзываемые; все действия в аудите.
- SSE/RPC работает через TLS и переподключается без потерь.
