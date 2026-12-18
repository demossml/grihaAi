# 09. Память и RAG

## 1. Цель
Секретарь помнит пользователя: предпочтения, факты, договорённости, историю задач и контекст диалогов; умеет находить нужное и не тащить весь архив в промпт.

## 2. Текущее состояние и переиспользование
- `apps/agent/src/runtime/memory/`: `store.ts`, `sqlite-store.ts`, `pipeline.ts`, `scan.ts`, `types.ts`, `index.ts`.
- `apps/agent/src/utils/memory/*`, `apps/agent/src/runtime/session/summaries.ts`, `scroll.ts`, `rrf.ts` (гибридный поиск).
- `apps/agent/src/services/memory/GroupMemoryService.ts` + `group-memory.sqlite` + `group-memory` FTS.
- `sqlite-vec` уже в зависимостях agent; `docs/LEARNING.md` — опыт/уроки.

## 3. Модель памяти
```ts
export type MemoryKind = "preference" | "fact" | "decision" | "task_context" | "contact" | "summary" | "lesson";
export interface MemoryItem {
  id: string;
  tenantId: string;
  userId: string;
  kind: MemoryKind;
  text: string;
  status: "active" | "candidate" | "archived" | "superseded";
  source: { channel: Channel; conversationId?: string; messageId?: string };
  confidence: number;          // 0..1
  importance: number;          // 0..1
  createdAt: string;
  updatedAt: string;
  expiresAt?: string;
  embedding?: number[];        // хранится в vector-таблице
}
```
- Разделение: **user memory** (кто пользователь, стиль, контакты, предпочтения), **conversation summary** (краткое содержание длинного диалога), **workspace/chat memory** (существующая групповая память), **lessons** (обучение агента).
- Источник и подтверждение: ручное «запомни» → active; авто-извлечение → candidate/active по confidence-порогу; противоречия → superseded.

## 4. Хранилище
- `secretary.sqlite` таблицы `memory_items`, `memory_fts` (FTS5), `memory_vectors` (sqlite-vec, таблица `vec0` с `item_id`, `embedding`).
- Индексы: `(tenant_id, user_id, status, kind)`, `updated_at DESC`.
- Эмбеддинги: через Provider Gateway (`embeddings`), модель по умолчанию (OpenAI text-embedding / локальная); кэшировать hash(text+model).
- Без эмбеддингов (offline/нет провайдера): FTS+trigram/BM25; гибридный поиск объединяет FTS и вектора через RRF (`runtime/session/rrf.ts`).

## 5. Извлечение и запись
### 5.1. Что записывать
- Явные команды: «запомни, что…», «мой…», «я предпочитаю…» → active.
- Контакты/реквизиты: только явно, с подтверждением для чувствительных.
- Решения/договорённости по задачам — с привязкой к conversation/task.
- Авто-экстракция из диалога: LLM-вызов (fast) после turn (не в горячем пути ответа), результат — candidate; дедуп по нормализованному тексту.

### 5.2. Что не записывать
- Секреты/ключи/пароли, полные номера карт, токены, содержимое чужих чатов.
- Случайные фразы без долговременной ценности; соблюдать retention/удаление.

### 5.3. Retrieval для turn
```text
ContextBuilder.getMemoryContext(userId, query, budgetTokens):
  queryEmbedding = embed(query) (если доступно)
  topK = hybridSearch(FTS(query) + vector(query), k=8, filter={tenant,user,status:'active'})
  rerank by importance/recency/kind
  trim to budgetTokens; format short bullets
```
- Не включать больше 5–8 фактов; при конфликте — более новый/подтверждённый.
- Для голоса/коротких команд — меньше памяти (2–3 факта).

## 6. Саммари истории
- Порог: если сообщений в conversation > N (например, 30) или токенов > M:
  - берём старые сообщения, суммаризируем fast-моделью (структурированно: решения, задачи, предпочтения, открытые вопросы);
  - сохраняем `summary` в conversation (`conversation_summaries` или `messages` role=system? лучше отдельная таблица), удаляем/архивируем старые из активного окна (но храним в БД).
- При сборке контекста: summary + последние 10–20 сообщений. Суммаризация асинхронная, после ответа пользователю (не увеличивает latency текущего turn).

## 7. API
| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/app/memory?query=&kind=&limit=` | поиск/список памяти пользователя |
| POST | `/api/app/memory` | `{text, kind?, importance?}` — явное «запомни» |
| PATCH | `/api/app/memory/:id` | изменить текст/статус/importance |
| DELETE | `/api/app/memory/:id` | удалить (физически/архив) |
| GET | `/api/app/memory/settings` / PATCH | вкл/выкл авто-память, retention |

- Права: только владелец своих данных; owner/admin tenant может управлять политикой.

## 8. Где код
```text
packages/secretary-core/src/memory.ts
packages/secretary-data/src/repos/memory-repo.ts   # items, fts, vectors
apps/agent/src/runtime/memory/secretary-store.ts  # адаптер существующего memory + vector
apps/agent/src/runtime/memory/retrieval.ts        # hybridSearch/rerank
apps/agent/src/runtime/memory/extractor.ts        # авто-извлечение после turn (async job)
apps/agent/src/runtime/session/summaries.ts       # использовать/расширить
apps/api/src/app/memory/service.ts
apps/api/src/routes/app/memory.ts
```

## 9. Оптимизация
- Эмбеддинги считать батчами (async job) и кэшировать; не вызывать embedding на каждый turn, если память маленькая — сначала FTS, затем вектор для расширения.
- Лимит vector-поиска: `topK=8-12`, индекс/размерность минимально достаточная; для SQLite-vec — компактный float32.
- Не пересчитывать summary на каждом сообщении; debounce/порог.
- Хранить только активные записи в памяти retrieval; archived/superseded отфильтровывать индексом.
- Метрики: memory_hits, tokens_memory, extraction_calls/cost.

## 10. Тестирование
- Unit: дедуп/конфликты (superseded), фильтрация status/expires, RRF/ранжирование, форматирование в бюджет.
- Integration: POST memory → GET search; удаление; tenant/user isolation; FTS на русском/английском.
- Retrieval eval: набор запросов + ожидаемые факты (precision@k); регрессия при изменении весов.
- Extractor: из диалога извлекается кандидат, не сохраняется секрет/пароль.
- Load: 10k items, поиск p95 < 50 мс.

## 11. Критерии приёмки
- [ ] Пользователь может явно сохранить/удалить/найти факт в PWA и через чат.
- [ ] Агент использует релевантную память в контексте, не превышая бюджет; факты не из чужих tenant.
- [ ] Длинные диалоги суммаризируются; старые сообщения не теряются.
- [ ] Секреты не попадают в память (тест-фильтр).
- [ ] Есть eval/тесты на качество retrieval.

## 12. Риски
- Ложные авто-воспоминания: оставлять candidate/confidence и давать пользователю просмотр/удаление.
- Приватность: PII в памяти; шифрование БД/полей — по требованиям; retention.
- Стоимость эмбеддингов: батчи/кэш/локальная модель fallback.
- Конфликт памяти Telegram-групп и личной памяти: разные области, явные правила.
