# 02. Домен, доступ и базовая безопасность

Источник: [Общий план](../GRIHA-EVOLUTION-CONTOUR-PLAN-2026-12-22.md), разделы 2, 10.

## 1. Цель

Дать владельцу и агенту прямой доступ к Evolution по обычному домену с HTTPS и Bearer-токеном, без Tailscale, при этом:

- не открывать сервис всему интернету без аутентификации;
- не хранить токены в исходниках и логах;
- разделить права Core (запись событий) и агента (чтение + запуск расследований);
- защитить SQL-доступ и данные от случайного изменения.

## 2. Схема доступа

```text
Интернет/агент
   │ HTTPS
   ▼
reverse proxy (nginx/Caddy) на сервере
   │ /evolution/ → http://127.0.0.1:4100/
   ▼
griha-evolution.service (только loopback)
```

- DNS и домен уже настроены; используется существующий домен.
- Сервис **не** слушает `0.0.0.0` и не открывает порт 4100 наружу.
- Reverse proxy терминирует TLS.
- `EVOLUTION_AGENT_TOKEN` передаётся в `Authorization: Bearer ...`.
- Core обращается к Evolution локально по `http://127.0.0.1:4100` с `EVOLUTION_INGEST_TOKEN` (отдельный токен).

## 3. Reverse proxy

### 3.1 Маршруты

```text
/evolution/api/v1/  → 127.0.0.1:4100/api/v1/
/evolution/health   → 127.0.0.1:4100/health
```

### 3.2 Требования к прокси

- TLS обязателен;
- тело запроса ограничить, например `client_max_body_size 5m`;
- таймауты: connect 5s, read 130s (для запуска расследования), но API не должен держать долгие запросы;
- никакого кэширования ответов API;
- не логировать `Authorization` и тела запросов в access-log;
- закрыть прямой доступ к `127.0.0.1:4100` с внешних интерфейсов;
- опционально разрешить только IP владельца/офиса, если требуется дополнительный слой.

Пример nginx (идея, не финальный конфиг):

```nginx
location /evolution/ {
    proxy_pass http://127.0.0.1:4100/;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto https;
    proxy_read_timeout 130s;
    client_max_body_size 5m;
}
```

## 4. Токены

### 4.1 Два токена

- `EVOLUTION_AGENT_TOKEN` — агент/владелец:
  - `status:read`
  - `logs:read`
  - `errors:read`
  - `tasks:read`
  - `capabilities:read`
  - `metrics:read`
  - `reports:read`
  - `investigations:read`
  - `investigations:write`
  - `logs:sql` (read-only)

- `EVOLUTION_INGEST_TOKEN` — Core:
  - только `events:write` (`POST /api/v1/events`).

### 4.2 Хранение

- Сервер: `~/.config/griha-evolution/evolution.env` с правами `600` или systemd `EnvironmentFile`.
- Локальный агент: переменная окружения/secret manager, не в файлах репозитория.
- Код читает только `process.env.*`.
- В git не коммитить `.env`, токены, примеры с реальными значениями.

### 4.3 Ротация

- Токены можно ротировать без изменения схемы БД.
- При ротации обновить env на сервере и у агента, перезапустить `griha-evolution.service`.
- Старый токен считается недействительным сразу после перезапуска.
- В `audit_log` писать только `token_id`/scope, не значение токена.

### 4.4 Проверка

- сравнение токена `timingSafeEqual`;
- не возвращать `401` с подробностями о причине;
- отсутствие токена/неверный токен → `401`;
- недостаточный scope → `403`.

## 5. Матрица доступа

| Endpoint | Agent token | Ingest token |
|---|---:|---:|
| `GET /health` | да | да |
| `GET /api/v1/status` | да | нет |
| `POST /api/v1/events` | нет | да |
| `GET /api/v1/logs` | да | нет |
| `POST /api/v1/logs/query` | да | нет |
| `POST /api/v1/logs/sql` | да, read-only | нет |
| `GET /api/v1/errors` | да | нет |
| `POST /api/v1/investigations` | да | нет |
| `GET /api/v1/investigations/:id` | да | нет |
| `GET /api/v1/reports/:id` | да | нет |

Любой другой метод/путь → `404` или `405`.

## 6. Ограничения частоты и запросов

- `POST /events`: batch до 100 событий, rate limit по ingest-токену.
- `POST /investigations`: не более 1 активного на владельца/чат, cooldown на уровне триггера.
- `POST /logs/query`: limit ≤ 500 строк, timeout 5s.
- `POST /logs/sql`: только `SELECT`/`WITH`, limit ≤ 500, timeout 5s.
- Крупные ответы — только cursor-пагинацией; не отдавать всю БД одним запросом.

## 7. Безопасность SQL

`POST /api/v1/logs/sql` и внутренний `LogQueryService`:

- отдельное read-only подключение к `evolution.db`;
- `PRAGMA query_only = ON`;
- проверка SQL на запрещённые конструкции:
  - только `SELECT`/`WITH` в начале;
  - запрет `INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, `CREATE`, `PRAGMA`, `ATTACH`, `DETACH`, `VACUUM`, `REPLACE`, `TRUNCATE`;
- allowlist таблиц/вью;
- ограничение строк и времени;
- запрет возвращать скрытые системные таблицы;
- результат — JSON, без сырого stack trace.

## 8. Аудит

Все действия агента и администратора писать в `audit_log`:

```text
timestamp
actor: agent | core | owner
action: logs.query | logs.sql | investigation.start | investigation.cancel | report.read
endpoint
request_id
result: ok | error
error_code
metadata (без секретов)
```

Обязательно фиксировать запуск расследования и SQL-запрос.

## 9. Секреты и персональные данные

- `SecretFilter` на входе событий: API-ключи, токены, Bearer, `sk-`, `ghp_`, пароли, private key;
- ключи с именами `token`, `secret`, `password`, `api_key`, `authorization` заменяются на `<REDACTED>`;
- в логи не писать `Authorization` и тела запросов с секретами;
- пользовательские IDs по возможности хранить как псевдоним/хеш, если не нужен открытый ID;
- полные тексты сообщений — только в `log_messages` и `payload_json` с учётом 5-ГБ лимита.

## 10. Защита worker-процесса

- worker запускается от того же непривилегированного пользователя;
- не имеет доступа к env Core и БД Core;
- ограничен по памяти/CPU и времени;
- сетевой доступ — только к LLM-провайдеру;
- после завершения процесса временные файлы удаляются.

## 11. Порядок реализации

1. Зафиксировать env-переменные и имена токенов.
2. Добавить `auth.ts` и middleware проверки scope.
3. Настроить reverse proxy `/evolution/` на существующем домене.
4. Сделать `GET /health` без авторизации и `GET /api/v1/status` с токеном.
5. Добавить rate limit, audit и запрет логирования Authorization.
6. Добавить read-only SQL guard.
7. Проверить сценарии: без токена, с ingest-токеном на admin endpoint, с agent-токеном, с истёкшим/неверным токеном.

## 12. Критерии готовности

- `https://<домен>/evolution/health` отвечает `200` без токена.
- `https://<домен>/evolution/api/v1/status` без токена → `401`.
- С agent-токеном статус, логи, ошибки, отчёты доступны.
- С ingest-токеном `POST /events` работает, а `/status` и `/investigations` → `403`.
- `POST /logs/sql` с `DELETE`/`PRAGMA`/`ATTACH` отклоняется.
- В логах и access-log нет значений токенов.
- Каждый вызов API и запуск расследования есть в `audit_log`.
- Прямой доступ к порту 4100 снаружи невозможен.
