# 12. Уведомления: Telegram, Web Push, доставка и приоритеты

## 1. Цель
Доставлять ответы/напоминания/approvals в нужный канал (Telegram, Web Push PWA) надёжно, без дублей и спама, с учётом предпочтений и тихих часов.

## 2. Текущее состояние
- Telegram-бот: `apps/agent/.pi/extensions/telegram-bot/TelegramBotController.ts` + send queue/retry (`sendWithRetry`, `SendQueue`), `file-send-bridge`, `mini-app-bridge`.
- `apps/agent/src/runtime/notifications/policy.ts` — политика (проверить/расширить).
- `apps/agent/src/runtime/proactive/*` — проактивные уведомления.
- Web Push отсутствует.

## 3. Технологии
- Telegram Bot API (существующий sender; токен в config, proxy).
- Web Push: `web-push` (VAPID), service worker `push`/`notificationclick`; подписки в `push_subscriptions`.
- Очередь `notifications` в `secretary.sqlite`; retry/backoff; idempotency.
- Опционально email (v2) — через provider.

## 4. Модель
```ts
export interface PushSubscriptionRecord {
  id: string; tenantId: string; userId: string;
  endpoint: string; p256dh: string; auth: string;
  userAgent?: string; createdAt: string; lastUsedAt?: string;
}
export interface NotificationRecord {
  id: string; tenantId: string; userId: string;
  kind: "reminder" | "approval" | "task" | "digest" | "system" | "chat";
  channels: Array<"telegram" | "webpush">;
  payload: { title: string; body: string; url?: string; tag?: string; data?: Record<string, unknown> };
  status: "pending" | "delivered" | "partial" | "failed" | "cancelled";
  attempts: number; nextAttemptAt?: string; deliveredAt?: string; error?: string;
  idempotencyKey: string;
  createdAt: string;
}
```
- `UNIQUE(tenant_id, idempotency_key)` — защита от дублей (например, `reminderId:nextRunAt`).

## 5. Диспетчер
```text
enqueue(notification)
loop:
  claim pending where nextAttemptAt <= now (lease)
  for channel of channels:
    telegram → bot sender (agent process; через internal queue/notification worker)
    webpush → web-push.sendNotification(subscription, payload)
  mark delivered/partial/failed; attempts++; backoff 10s/1m/5m; max 5
```
- В v1: Telegram-отправку выполняет agent-процесс (у него bot instance), WebPush — API-процесс; оба читают таблицу `notifications` с разными `channel`/lease или один dispatcher в agent, который для webpush дергает API internal endpoint/напрямую web-push с VAPID (web-push можно использовать и в agent, если добавить зависимость; лучше вынести общий `NotificationDispatcher` в `packages/secretary-notifications` или отправлять из API по флагу).
  - Практично: `notifications` создаёт API (для напоминаний/событий) или agent; **Telegram** обрабатывает agent (poll канала `telegram`), **webpush** — API (poll канала `webpush`). Для каждого канала своя таблица-очередь или колонка `channel` + claim по `channel IN (...)`.
- Проверка прав/подписки: пользователь может отключить канал/тип; quiet hours (например, 23:00–08:00) — напоминания переносятся на утро, кроме critical (`approval`, `system`).
- Дедупликация и коллапс: одинаковый `tag` заменяет старое уведомление; батчинг нескольких напоминаний.

## 6. Web Push детали
- VAPID ключи: `GRIHA_VAPID_PUBLIC_KEY`, `GRIHA_VAPID_PRIVATE_KEY`, subject `mailto:...`; генерировать `web-push generate-vapid-keys`; public отдавать `/api/app/push/vapid-public-key`.
- PWA: `registration.pushManager.subscribe({userVisibleOnly:true, applicationServerKey})`; отправить subscription на сервер; при `pushsubscriptionchange` переподписаться.
- Payload ≤ 4 КБ: `{title, body, url, tag, data}`; не включать PII/секреты.
- Service worker `push`: `showNotification(title,{body,icon,data:{url,tag}})`; `notificationclick`: focus/open `/app/...` (по url).
- Ошибки 404/410 (subscription expired) — удалить подписку из БД; 429/5xx — retry.
- iOS: push работает только для PWA, установленного на Home Screen (iOS 16.4+); показывать подсказку.

## 7. Telegram детали
- Личка owner/пользователя: `sendMessage` с HTML/parseMode, inline-кнопки (web_app/url) при необходимости.
- Группы: не спамить; только по настройке/явному согласию; approvals/напоминания в нужный чат.
- Лимиты Telegram: 429 `retry_after`, 403 (бот заблокирован) — пометить ошибку, не ретраить бесконечно; существующий `shouldRetrySend` использовать.
- Сообщения с кнопками: для PWA — URL `https://<host>/app/#/...`, для Mini App — существующий `buildMiniAppButton`.

## 8. API
| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/app/push/vapid-public-key` | публичный ключ |
| POST | `/api/app/push/subscriptions` | `{endpoint,p256dh,auth,userAgent?}` |
| GET | `/api/app/push/subscriptions` | список (маска endpoint) |
| DELETE | `/api/app/push/subscriptions/:id` | удалить |
| GET/PATCH | `/api/app/notification-settings` | каналы/типы/quiet hours |
| GET | `/api/app/notifications?limit=&before=` | история (опционально) |

## 9. Где код
```text
packages/secretary-core/src/notifications.ts
packages/secretary-data/src/repos/notification-repo.ts   # notifications, push_subscriptions, settings
apps/api/src/app/notifications/dispatcher.ts             # webpush + enqueue
apps/api/src/routes/app/push.ts
apps/api/src/routes/app/notifications.ts
apps/agent/src/services/notifications/tg-dispatcher.ts   # Telegram delivery
apps/secretary/src/lib/push.ts
apps/secretary/src/sw.ts                                 # push/notificationclick
```

## 10. Оптимизация
- Не отправлять push, если пользователь активен в PWA и канал `chat` уже открыт (presence-флаг/настройка).
- Батчинг: несколько напоминаний → одно уведомление-список (по возможности).
- Кэш VAPID public key; пул соединений; таймаут 10 с на web-push.
- Метрики: delivery latency, failure rate per channel, retry count, subscription churn.
- Ротация/очистка старых подписок.

## 11. Тестирование
- Unit: idempotency (два enqueue с одним ключом → одно), quiet hours/перенос, cap payload, retry/backoff, удаление 410 подписки.
- Integration: POST subscription → mocked web-push (или локальный mock endpoint) → доставка; Telegram — mock bot API.
- Fault: 429/500/410; падение dispatcher между попытками; рестарт не дублирует delivered.
- E2E PWA: разрешение push, подписка сохраняется, тестовое уведомление приходит (в браузере/через mock SW).
- Security: payload без секретов, чужая подписка не читается/не удаляется, tenant isolation.

## 12. Критерии приёмки
- [ ] Напоминание/approval доставляются в Telegram и/или WebPush без дублей.
- [ ] Подписки PWA сохраняются и чистятся при 404/410; VAPID key корректен.
- [ ] Quiet hours/настройки каналов работают.
- [ ] Ошибки доставки не роняют scheduler и логируются без PII.
- [ ] Тесты/fault-injection зелёные.

## 13. Риски
- Два процесса могут отправлять одно уведомление — lease/claim и idempotency key.
- iOS push ограничения — обязательный fallback Telegram.
- Telegram proxy/VPN нестабилен — ретраи/очередь; не считать недоставку фатальной для turn.
