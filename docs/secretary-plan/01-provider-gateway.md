# 01. Provider Gateway и BYOK

## 1. Цель
Единый слой доступа к моделям: пользователь подключает своего провайдера/API-ключ, выбирает модели по ролям, а агент и API работают через один интерфейс. Ключи не попадают в браузер и логи.

## 2. Текущее состояние
- `apps/agent/src/runtime/providers/types.ts`: `ProviderAdapter`, `ProviderCapabilities`, `ProviderErrorClass`, `ProviderError`, `shouldFallback`.
- `apps/agent/src/runtime/providers/registry.ts`, `pi-adapter.ts`, `http-adapter.ts`, `harness-adapter.ts`, `quota-store.ts`.
- `apps/agent/src/providers/providers.ts` - заглушки внешних систем (calendar/email и т.д.), не путать с LLM-провайдерами.
- `@griha/config` - `loadConfig()`, `GrishAiConfig` (`provider`, `model`, `models`, `style`, `apiKey`).
- `apps/api` умеет показывать/обновлять `config.json` через `SettingsProvider`, но не имеет provider gateway برای BYOK.

## 3. Технологии и библиотеки
- TypeScript strict; `zod` для схем ProviderConfig/запросов.
- HTTP-клиент: встроенный `fetch`/`undici` (OpenAI-compatible, Anthropic, Gemini, DeepSeek); при необходимости `https-proxy-agent` для SOCKS/HTTP proxy в агентском процессе (уже есть в `apps/agent`).
- Шифрование ключей: `node:crypto` AES-256-GCM; мастер-ключ `GRIHA_MASTER_KEY` (32 bytes base64) или файл `~/.grish-ai/master.key` (0600).
- Стриминг: SSE/ReadableStream; парсеры `data: ...` для OpenAI-compatible.
- Квоты/usage: таблица `provider_usage`/`usage_events`, лимиты в ProviderConfig.

## 4. Целевая структура
```text
packages/providers/
  package.json
  tsconfig.json
  src/
    types.ts          # ProviderAdapter, ModelRole, ChatRequest/Chunk, AudioRequest
    registry.ts       # ProviderRegistry: create adapter by kind, roles, fallback
    crypto.ts         # encryptSecret/decryptSecret (AES-256-GCM)
    model-roles.ts    # выбор модели по роли (fast/main/reasoning/vision/realtime)
    adapters/
      openai-compatible.ts   # OpenAI, DeepSeek, OpenRouter, local vLLM/Ollama
      anthropic.ts
      gemini.ts
      ollama.ts
    usage.ts          # подсчёт токенов/стоимости, лимиты
    errors.ts         # классификация ошибок + retry/fallback policy
    index.ts
packages/providers/src/__tests__/...   # node:test
```

### 4.1. Основные интерфейсы
```ts
export type ModelRole = "fast" | "main" | "reasoning" | "vision" | "realtime";
export type ProviderKind = "openai" | "anthropic" | "gemini" | "deepseek" | "openai_compatible" | "ollama";

export interface ProviderConfig {
  id: string;
  tenantId: string;
  userId: string;
  kind: ProviderKind;
  label?: string;
  baseUrl?: string;
  models: Partial<Record<ModelRole, string>> & { main: string };
  apiKeyEncrypted?: string; // AES-256-GCM base64; не отдаётся наружу
  enabled: boolean;
  limits?: { rpm?: number; dailyTokens?: number; monthlyCostUsd?: number };
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage { role: "system"|"user"|"assistant"|"tool"; content: string; name?: string; }
export interface ChatRequest {
  configId: string;
  role?: ModelRole;
  messages: ChatMessage[];
  tools?: unknown[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  metadata?: { conversationId?: string; turnId?: string; tenantId?: string };
}
export interface ChatChunk {
  type: "text" | "tool_call" | "usage" | "done" | "error";
  text?: string;
  toolCall?: { id: string; name: string; arguments: unknown };
  usage?: { inputTokens?: number; outputTokens?: number };
  error?: { code: string; message: string; retryable: boolean };
}
export interface ProviderAdapter {
  readonly kind: ProviderKind;
  readonly capabilities: { streaming: boolean; tools: boolean; vision: boolean; audioIn?: boolean; audioOut?: boolean };
  chat(req: ChatRequest, apiKey: string): AsyncIterable<ChatChunk>;
  healthCheck(apiKey: string): Promise<{ ok: boolean; message?: string }>;
  transcribe?(audio: Buffer, opts: { mime: string; language?: string }): Promise<{ text: string }>;
  tts?(text: string, opts: { voice?: string; format?: "mp3"|"opus" }): Promise<{ audio: Buffer; mime: string }>;
  realtime?(): Promise<{ url: string; ephemeralToken: string; expiresAt: string }>;
}
```

## 5. BYOK-хранилище и безопасность
### 5.1. Шифрование
```ts
// packages/providers/src/crypto.ts
export function encryptSecret(plain: string, masterKey: Buffer, aad: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", masterKey, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), enc]).toString("base64");
}
export function decryptSecret(token: string, masterKey: Buffer, aad: string): string { /* обратное */ }
```
- `aad = `${tenantId}:${userId}:${configId}`` - ключ нельзя переиспользовать между пользователями.
- `masterKey` не хранится в БД и не возвращается API; при ротации - перешифровка всех записей (скрипт `scripts/reencrypt-provider-keys.ts`).
- В API-ответах `apiKey` отсутствует; отдаётся `hasApiKey: boolean`, `keyHint: "sk-...last4"`.

### 5.2. Управление ключами
- Приоритет: `GRIHA_MASTER_KEY` env → файл `master.key` → (в dev) явная ошибка, не дефолтный ключ.
- Логи/трейсы: фильтр по regex `sk-[A-Za-z0-9_-]+`, `Bearer ...`, `x-api-key`; в `ProviderError` не включать полный ответ провайдера с ключом.
- `ProviderConfigRepo` - только `@griha/secretary-data`; API не пишет ключи в `config.json`.

## 6. Модель ролей и маршрутизация
```ts
// packages/providers/src/model-roles.ts
export function resolveModel(config: ProviderConfig, role: ModelRole, overrides?: Partial<Record<ModelRole,string>>): string {
  const m = overrides?.[role] ?? config.models[role] ?? config.models.main;
  if (!m) throw new ProviderError("model_not_configured", "auth");
  return m;
}
```
- Роли:
  - `fast` - короткий ответ, роутинг, суммаризация (по умолчанию модель flash/haiku/mini);
  - `main` - обычные задачи;
  - `reasoning` - сложные задачи;
  - `vision` - OCR/изображения;
  - `realtime` - голос (если поддерживает провайдер).
- Fallback: `ProviderErrorClass` (`usage_limit`, `transient`, `auth`, `context_overflow`) → политика:
  - `transient`/`usage_limit` → retry с экспоненциальной задержкой (3 попытки), затем альтернативный конфиг пользователя (если включён);
  - `auth` → не ретраить, показать «проверьте ключ»;
  - `context_overflow` → суммаризация/усечение контекста и повтор.
- Ограничить max tokens и timeout на запрос.

## 7. API для PWA/владельца
| Метод | Путь | Назначение |
|---|---|---|
| GET | `/api/app/providers` | список конфигов (без ключей) |
| POST | `/api/app/providers` | создать конфиг: `{kind,label?,baseUrl?,models,apiKey}` |
| PATCH | `/api/app/providers/:id` | изменить label/baseUrl/models/limits; опционально новый apiKey |
| DELETE | `/api/app/providers/:id` | удалить (проверить, что не используется активной сессией) |
| POST | `/api/app/providers/:id/test` | реальный health/test запрос |
| POST | `/api/app/providers/:id/activate` | выбрать основной конфиг/модели по ролям |

Валидация `zod`:
```ts
const ProviderCreate = z.object({
  kind: z.enum(["openai","anthropic","gemini","deepseek","openai_compatible","ollama"]),
  label: z.string().max(80).optional(),
  baseUrl: z.string().url().optional(),
  models: z.record(z.string(), z.string().min(1)).refine(m => Boolean(m.main)),
  apiKey: z.string().min(8).optional(),
});
```
- Для `kind=ollama` ключ не обязателен; для остальных - `apiKey` required (кроме локального `openai_compatible` с явным `allowNoKey` флагом, не включать по умолчанию).

## 8. Интеграция с агентом
- `apps/agent/src/runtime/providers/gateway-bridge.ts`:
  - адаптер `ProviderGatewayAdapter implements ProviderAdapter`;
  - берёт `ProviderConfig` из `secretary-data`, расшифровывает ключ, вызывает `packages/providers`;
  - сохраняет совместимость существующего `ProviderAdapter` (`prompt`, `healthCheck`, `cancel`).
- `ProviderRegistry` сначала ищет BYOK-конфиг пользователя; если нет - legacy `config.json` провайдер (обратная совместимость Telegram-бота).
- В системный промпт агента передаётся только описание роли/модели, не ключи и не baseUrl с кредами.

## 9. Оптимизация
- **Streaming:** не буферизовать весь ответ; отдавать `ChatChunk` в SSE-очередь. Батчить мелкие дельты на клиенте/SSE (40–80 мс).
- **Connection reuse:** HTTP keep-alive (undici Agent) с пулом 5–10 соединений на провайдера; не создавать Agent на запрос.
- **Prompt caching:** сохранять стабильный префикс системного промпта; не вставлять динамические даты/ID в начало.
- **Model routing:** `fast` для простых ответов, `main/reasoning` при сложности/инструментах; таймаут на routing-вызов 2–3 с.
- **Circuit breaker:** после N подряд `transient` - временно переключать конфиг/модель, логировать событие.
- **Кэш healthCheck:** 60 с на конфиг; не проверять ключ на каждом сообщении.

## 10. Тестирование
- Unit: `crypto.test.ts` (roundtrip, разные AAD, tamper); `model-roles.test.ts`; `errors.test.ts` (классификация 429/401/context/tool).
- Integration: фейковый HTTP-сервер (OpenAI-compatible SSE) → `createApp`/BFF; проверка стриминга, таймаута, retry, отсутствия ключа в ответах/логах.
- Security: тест, что `GET /providers` не содержит `apiKey`, что в audit/логах ключ замаскирован, что AAD не позволяет расшифровать чужой ключ.
- E2E (PWA): добавить провайдера, `test` успешно, отправить сообщение, увидеть стрим.
- Load: 50 параллельных чатов с fake provider; измерить p95 первого токена и потребление памяти.

## 11. Критерии приёмки
- [ ] Пользователь может добавить/изменить/удалить провайдера и проверить подключение из PWA.
- [ ] Ключи хранятся только зашифрованными (AES-256-GCM), не возвращаются API и не пишутся в логи.
- [ ] Telegram-бот продолжает работать через legacy config, пока пользователь не активирует BYOK.
- [ ] Стриминг ответа идёт токенами; при `429`/timeout работает retry/fallback по политике.
- [ ] Все сценарии покрыты unit/integration тестами.

## 12. Риски/краевые случаи
- Некоторые OpenAI-compatible провайдеры не поддерживают tools/streaming — capability flags и явная ошибка/деградация.
- `baseUrl` может вести на внутреннюю сеть (SSRF) — валидировать HTTPS, запрещать localhost/private IP в SaaS-режиме (в self-hosted разрешить явным флагом для Ollama).
- Смена `masterKey` без перешифровки ломает ключи — скрипт ротации + бэкап.
- Ошибки провайдера могут содержать prompt/key в теле — не логировать сырое тело.
