# F-06. Нет rate limiting на auth/chat/voice/SSE

**Severity:** Medium  
**Статус:** open  
**Компоненты:** `apps/api/src/app/index.ts`, `apps/api/src/app/auth/routes.ts`, `apps/api/src/routes/app/chat.ts`, `apps/api/src/routes/app/voice.ts`, `apps/api/src/routes/app/widgets.ts`, Caddy.

## 1. Проблема
В приложении нет ограничений частоты:
- `/api/app/auth/pair/claim`, `/auth/pair/request`, `/auth/dev-login` - можно перебирать/спамить;
- `/api/app/chat/:id/messages` - неограниченная отправка turn/steering;
- `/api/app/voice/transcribe` - загрузка до 25 МБ на запрос без квоты;
- `/api/app/chat/turns/:id/stream` - неограниченное число долгоживущих SSE-соединений;
- `/api/widgets/auth` / `/api/widgets/:id` - публичные запросы с подписью initData;
- `/api/mini/*` - owner-only, но тоже без лимита.

Последствия: brute-force/DoS, забивание диска voice-файлами, чрезмерное число запросов к DeepSeek (стоимость), исчерпание SQLite/CPU/соединений.

## 2. Причина
Нет middleware/хранилища счетчиков; Hono routes обрабатывают каждый запрос без проверки частоты; Caddy rate limit не настроен в репозитории.

## 3. План исправления

### Шаг 1. Общий limiter
Добавить в API простой in-memory/SQLite лимитер (без Redis на старте):
- ключ: `routeBucket + ip/ userId/sessionId/tenantId`;
- алгоритм: sliding window / token bucket; in-memory Map с TTL, для multi-instance - SQLite `rate_limits` или Redis.
- Ответ: `429 {ok:false,error:"rate_limited",retryAfter}` + `Retry-After` заголовок; audit не нужен для каждого 429 (иначе лог-шторм), только метрика.

Конфиг (env с дефолтами):
```text
AUTH_PAIR_CLAIM: 10 / 5 min per IP
AUTH_DEV: 20 / 5 min per IP
CHAT_MESSAGES: 30 / min per user
CHAT_STEER: 20 / min per user
VOICE_UPLOAD: 10 / 10 min per user + 200 MB / day
SSE_CONNECTIONS: 5 одновременных на user
WIDGETS_AUTH: 60 / min per IP
MINI_API: 120 / min per owner
```
Не блокировать health/ready.

### Шаг 2. Где применять
- `routes/app/auth/routes.ts`: claim/request/dev-login/claims.
- `routes/app/chat.ts`: POST messages/steer; SSE start (счётчик активных, decrement в `cancel`/finally).
- `routes/app/voice.ts`: transcribe/tts; проверять размер до буферизации (Content-Length/stream limit).
- `routes/widgets.ts`: `/auth`, `/:id`, actions; по IP/userId.
- `routes/mini.ts` (owner): chat settings/updates - лимит на запись; чтение мягче.
- `apps/api/src/app/index.ts`: подключить middleware глобально с skip health/ready/meta.

### Шаг 3. Защита от обхода IP
- За Caddy: использовать trusted proxy (Caddy) и `X-Forwarded-For` только от доверенного прокси; настроить `trustedProxies`/`real_ip`.
- Лимит по нескольким ключам: IP + user + tenant (не только IP).
- Для auth по IP + fingerprint (не только session).

### Шаг 4. Квоты на дорогие операции
- `voice`: дневная квота байт/файлов; удалять временные/просроченные файлы.
- DeepSeek: `ProviderService` лимиты `rpm/dailyTokens/monthlyCostUsd` уже есть в схеме, но не проверяются перед `adapter.chat`; реализовать проверку/учёт `usage` (см. F-05).
- `subagent`: лимит активных jobs (F-05).

### Шаг 5. Caddy/инфраструктура (дополнительно)
- На уровне Caddy: `rate_limit` для `/api/app/auth/*`, лимит body size (`request_body max_size 26MB`) для voice, таймауты SSE.
- Не дублировать только Caddy-лимиты: приложение должно быть защищено и напрямую.

## 4. Тестирование
- Unit limiter: N запросов проходят, N+1 -> 429; окно сбрасывается; разные ключи независимы; TTL очистка.
- Integration:
  - 11-й `pair/claim` за 5 мин -> 429 + Retry-After;
  - 31-е сообщение в минуту -> 429; после окна снова 202;
  - 6-й SSE одновременно -> 429; закрытие потока освобождает слот;
  - voice > дневной квоты -> 429/413;
  - health/ready не ограничиваются.
- Нагрузочный smoke: 50 параллельных запросов -> нет 5xx, есть 429 при превышении.
- Проверка, что лимитер не растёт бесконечно (TTL/cleanup).

## 5. Усовершенствование
- Метрики: `rate_limited_total{route}`, active SSE, daily voice bytes; алерты.
- Redis-бэкенд для multi-instance; распределённый token bucket.
- Threat protection: CAPTCHA/пауза после серии неверных pairing (только после N попыток).
- WAF/Caddy на edge + приложение как второй слой.

## 6. Критерии приёмки
- [ ] Auth/chat/voice/SSE/widgets имеют лимиты и возвращают 429 с Retry-After.
- [ ] Есть дневная квота voice и лимит активных SSE.
- [ ] Есть тесты на границы/окно/независимость ключей.
- [ ] Health/ready и обычный smoke не затронуты.
