# Token efficiency: prompt cache, compact context and routing

Цель — снизить оплачиваемые (некешированные) токены без потери качества.
Сырой контекст может быть большим, если он стабильно попадает в prompt cache.

## Этапы

1. **Метрики и флаги (stage 0).**
   - `provider_usage` хранит `input_tokens`, `cache_hit_tokens`, `cache_miss_tokens`,
     `system_hash`, `tools_hash`, `history_hash`, `volatile_hash`, `tool_calls`,
     `tool_result_bytes`, `retry_count`.
   - Отчёт: `SecretaryStore.getTokenEfficiencyReport()` и `GET /api/app/usage/efficiency`.
   - Флаги отката: `GRIHA_PROMPT_CACHE_LAYOUT`, `GRIHA_STABLE_TOOL_PACKS`,
     `GRIHA_CONTEXT_COMPACTION_V2`, `GRIHA_AUX_MODEL_ROUTING` (по умолчанию включены; `0` отключает).

2. **Cache-friendly prompt layout (stage 1).**
   - Стабильный system (режим, правила комнаты) и стабильные tools — в начале.
   - История — append-only; волатильный контекст (память, skills, summary, секреты, справки)
     добавляется в хвост каждому turn и сохраняется в `turn_prompt_contexts`, чтобы на следующем
     запросе воспроизвести тот же префикс байт-в-байт.
   - Изменение памяти/summary не переписывает уже отправленный префикс; при удалении памяти/секрета или смене политики skills сохранённые `turn_prompt_contexts` пользователя инвалидируются, чтобы старые данные не переигрывались моделью.

3. **Stable tool packs (stage 2).**
   - `context-builder` выбирает стабильный набор tools для беседы (`resolveStableToolPack`):
     `core`, `web`, `coffee`, `tgcli`, `knowledge`, `finance`, `cron` + domain tools.
   - Пакеты монотонно расширяются и сохраняются в `conversation_tool_packs`; `toolsHash`
     не меняется от волатильного контекста.
   - `decisionPlan.allowedTools` остаётся per-turn execution gate; `selectedToolNames` не
     расширяется (security allowlist/skill allowlist сохраняются).
   - Лимит: `GRIHA_STABLE_TOOL_PACK_MAX` (по умолчанию 24).

4. **Compaction and tool-output pruning (stage 3).**
   - Общая политика в `@griha/secretary-core/context-policy`:
     `capToolResultContent`, `pruneToolMessages`, `shouldCompactContext` (те же пороги 50%/85%,
     cooldown и minTurns использует и Telegram runtime).
   - Каждый tool-результат ограничен `GRIHA_TOOL_RESULT_MAX_BYTES` (24 000) и
     `GRIHA_TOOL_RESULT_MAX_LINES` (200).
   - Перед вызовом модели остаются полными последние `GRIHA_TOOL_RESULTS_KEEP_RECENT` (2)
     tool-результата, старые заменяются компактным preview с сохранением `tool_call_id`.
   - История начинается после `lastSummarizedMessageId` (граница компакции): окно не
     сдвигается каждый turn, инвалидация кэша происходит только на границе суммаризации.
     Токенный лимит истории в v2 — `GRIHA_CONTEXT_HISTORY_MAX_TOKENS` (12 000), порог
     суммаризации — `GRIHA_CONTEXT_COMPACT_AFTER_MESSAGES` (12).

5. **Model routing (stage 4).**
   - Chat и вспомогательные вызовы идут через `fast` (deepseek-flash); agent — через `main`
     (deepseek-v4-pro); изображения — через `vision`/flash.
   - Ретраи ограничены: по умолчанию 2, `GRIHA_PROVIDER_RETRIES=0..2`; повторы только до
     первого токена.

6. **Наблюдаемость и rollout (stage 5).**
   - `GET /api/app/usage/efficiency` и `getObservabilitySummary().usage` возвращают
     `cacheHitTokens`, `uncachedInputTokens`, `cacheHitRate`.
   - Canary: включить флаги на owner tenant → сравнить report/evals → 20% → 100%.
   - Quality gates: golden evals, tool success rate, жалобы, средняя длина ответа,
     TTFT/латентность; откат флагом без изменения кода.

## Метрики и ориентиры

```
cacheHitRate = cacheHitTokens / inputTokens
uncachedInputTokens = cacheMissTokens (или input - cacheHit)
effectiveInputCost ≈ uncached * missPrice + cacheHit * hitPrice
```

При hit/miss = $0.02/$0.99 (v4-pro) и 80% cache hit стоимость входа падает ~на 78%;
цель: cache hit 75–85%, общая стоимость −40–60% без ухудшения eval-качества.

## Env

```
GRIHA_PROMPT_CACHE_LAYOUT=1
GRIHA_STABLE_TOOL_PACKS=1
GRIHA_CONTEXT_COMPACTION_V2=1
GRIHA_AUX_MODEL_ROUTING=1
GRIHA_STABLE_TOOL_PACK_MAX=24
GRIHA_CONTEXT_MAX_HISTORY_MESSAGES=120
GRIHA_CONTEXT_HISTORY_MAX_TOKENS=12000
GRIHA_CONTEXT_COMPACT_AFTER_MESSAGES=12
GRIHA_TOOL_RESULT_MAX_BYTES=24000
GRIHA_TOOL_RESULT_MAX_LINES=200
GRIHA_TOOL_RESULTS_KEEP_RECENT=2
GRIHA_TOOL_RESULT_OLD_PREVIEW_CHARS=360
```
