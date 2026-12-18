# 05. Provider gateway, capability matrix и каталог моделей

## Цель
Сделать провайдерский слой как в T3 Code: пользователь выбирает провайдера/модель/роль, видит возможности модели, ключи хранятся безопасно, есть fallback и лимиты. DeepSeek остаётся провайдером по умолчанию.

## Текущее состояние
- `packages/providers`: `OpenAICompatibleAdapter`, `MockProviderAdapter`, `resolveModel`, AES-256-GCM, `ProviderService` в `apps/api/src/app/providers/service.ts`.
- PWA экран «Провайдеры»: kind, baseUrl, model roles, apiKey, test/activate/delete.
- В `apps/agent/src/runtime/providers` уже есть свой registry/мосты; нужно свести к общему контракту.

## Подпункты и решения

### 5.1. Provider registry
- Провайдер описывается `ProviderDescriptor`:
```ts
interface ProviderDescriptor {
  id: "deepseek" | "openai" | "openai_compatible" | "anthropic" | "gemini" | "ollama" | "mock";
  title: string;
  defaultBaseUrl?: string;
  requiresApiKey: boolean;
  capabilities: {
    streaming: boolean; tools: boolean; vision: boolean;
    jsonMode: boolean; reasoning: boolean; embeddings: boolean;
    audioIn: boolean; audioOut: boolean; realtime: boolean;
  };
  models: Array<{ id: string; role: ModelRole; contextWindow?: number; toolCalling?: boolean }>;
}
```
- Каталог моделей: статический JSON + обновление из `/models` (если провайдер поддерживает).
- DeepSeek: base `https://api.deepseek.com`, модели `deepseek-chat`, `deepseek-reasoner` (роль fast/main/reasoning); Mock: без сети.
- Для anthropic/gemini/realtime - `capabilities` показывают, что не поддержано адаптером (не выдавать ошибку при выборе, а явно отключать).

### 5.2. Единый adapter contract
- `chat()`: streaming, tool calls, usage, AbortSignal, timeout, retry.
- `embeddings()`: интерфейс; для DeepSeek/локального - отдельная реализация или `not_supported`; память работает через FTS fallback.
- `transcribe()/tts()`: отдельные адаптеры (STT/TTS), не смешивать с chat.
- `realtime.session()`: интерфейс-заглушка для этапа realtime.
- Ошибки: `auth`, `usage_limit`, `context_overflow`, `transient`, `unknown`; `ProviderError.retryable`.

### 5.3. Роли моделей и политики
- `fast` - короткие ответы/классификация; `main` - диалог; `reasoning` - сложные задачи; `vision` - изображения; `realtime` - голос.
- `role -> model` mapping в `ProviderConfig.models`; fallback: role -> main -> error.
- Настройка в PWA: выбор роли, модель, лимиты, «использовать для чата/задач/голоса».
- Настройки по умолчанию для DeepSeek; пользователь может переопределить.

### 5.4. BYOK и секреты
- Ключ шифруется (`encryptSecret`, AAD tenant/user/provider) и хранится только в БД; API возвращает `keyHint`/`hasApiKey`, не ключ.
- `test connection`: вызов `/models` или minimal chat; результат ok/error без утечки ключа.
- Мастер-ключ: env `GRIHA_MASTER_KEY` или файл `master.key` 0600 на persistent volume; ротация - отдельный скрипт.
- `ProviderService.getRuntime(user)`:
  1. активный конфиг пользователя;
  2. env fallback `DEEPSEEK_API_KEY`;
  3. mock только в devMode.

### 5.5. Лимиты и стоимость
- Лимиты: `rpm`, `dailyTokens`, `monthlyCost`; usage пишется в `usage`/audit.
- Проверка перед запросом; при превышении - 429/`usage_limit`, без ретраев.
- Метрики: tokens in/out, duration, provider/model, errors.
- `ProviderConfig.enabled` + `activate` (один активный, остальные disabled).

### 5.6. Синхронизация с агентом
- `apps/agent/src/runtime/providers` адаптировать: либо импортировать `@griha/providers`, либо тонкий bridge; избегать двух реестров.
- Роутинг `fast/main/reasoning` в worker PWA и Telegram-агенте одинаковый.

## Файлы
- `packages/providers/src/descriptors.ts` (каталог).
- `packages/providers/src/types.ts` (capabilities/adapter).
- `packages/providers/src/openai-compatible.ts` (уже есть; добавить usage/ошибки/timeout).
- `apps/api/src/app/providers/service.ts` + `routes.ts`.
- `apps/secretary/src/app.ts` - provider picker/capabilities.
- `apps/agent/src/runtime/providers/*` - bridge.

## Оптимизация
- Кэшировать `ProviderConfig` и модели на время turn; не расшифровывать ключ на каждый чанк.
- HTTP keep-alive / один fetch на стрим; AbortController на cancel.
- Не ретраить non-retryable (401/400/429) автоматически; transient - с backoff и уважением `retry-after`.
- Prompt cache: не менять стабильный префикс system prompt без необходимости.

## Тестирование
- Unit: descriptor lookup; role fallback; capabilities matrix; encrypt/decrypt AAD; key not leaked.
- Integration (fake fetch/локальный HTTP): DeepSeek streaming/tool-calls/usage; 401→auth, 429→usage_limit, 500→transient.
- API: create/test/activate/delete provider; ключ не возвращается; mock работает без ключа.
- Rate/quota: превышение лимита не вызывает провайдера.
- PWA E2E: добавить DeepSeek/mock, выбрать модель, проверить соединение.

## Критерии приёмки
- Один контракт провайдера для PWA/Telegram/worker.
- DeepSeek работает end-to-end, Mock - для dev/tests.
- Ключи не попадают в логи/ответы/браузер; capability matrix отображается в UI.
