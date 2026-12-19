# Redis / S3 на SaaS-этапе (R-44)

**Статус на 2026-12-19:** `BLOCKED` для фактического подключения — в sandbox нет Redis/MinIO/кредов; DECISIONS §7: «Redis только при необходимости для очередей/кэша; S3/MinIO для файлов». Single-node продолжает работать без них.

## Что сделано в коде
- **Rate limit**: `RateLimitStore` интерфейс в `apps/api/src/app/rate-limit.ts` (`get/set/keys/delete/size`) + `MemoryRateLimitStore` по умолчанию и точка инъекции `createRateLimiter({ store })`. Тест `apps/api/src/security-hardening.test.ts` («rate-limit store seam») доказывает, что кастомный store подхватывается без изменения роутов.
- **Очередь/SSE**: in-process pub/sub (`store.onTurnEvent`, R-26) — это же место для Redis pub/sub при мульти-процессе (fallback на адаптивный поллинг БД уже есть: 100/500 мс).
- **Блобы**: файлы (`attachments/`, `voice/`, `exports/`, `reports/`) лежат в `GRISH_AI_HOME` по абсолютному пути (`attachments.path`, `voice_assets.path`) — для S3 потребуется ключ объекта вместо пути (совместимо: `path` остаётся ключом, интерфейс `AttachmentRepository`/`Voice` уже в R-42).

## Что нужно от владельца/инженера
1. Redis 7 на staging: `GRIHA_REDIS_URL=redis://...` → адаптер `RedisRateLimitStore` (INCR/EXPIRE или ZSET по timestamp) и Redis pub/sub для `turn:<id>`/`conv:<id>` (2 процесса API/воркера делят лимиты и push).
2. S3/MinIO: `GRIHA_S3_ENDPOINT`, `GRIHA_S3_BUCKET`, ключи; пресайн-GET для отдачи вложений/голоса, потоковая загрузка; локальный FallbackStore сохраняется по умолчанию.
3. Прогон тестов: 2 процесса делят rate-limit (N запросов суммарно → 429), загрузка/скачивание из MinIO, SSE-событие, отправленное процессом A, получает подписчик процесса B.

## Тесты (когда инфраструктура доступна)
- `docker compose up redis minio` + контрактные тесты на `RateLimitStore` (тот же набор, что для `MemoryRateLimitStore`).
- S3-адаптер: round-trip put/get/delete вложений и голоса, checksum.
- Откат: `GRIHA_REDIS_URL`/`GRIHA_S3_ENDPOINT` пусты → прежнее поведение (память/локальная ФС).
