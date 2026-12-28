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
   - **System head замораживается на conversation**: `conversation_prompt_states` хранит исходный
     `system_head`, последние закоммиченные секции (`core`/`room`/`plan`/`profile`) и
     `compaction_anchor`. Первый turn фиксирует head; если позже меняются plan-mode, правила
     комнаты, профиль или core-инструкции, head **не переписывается** — изменения
     дописываются отдельным `system`-сообщением в хвост turn-а (`turn_system_deltas`) и
     переигрываются на следующих turn-ах как часть префикса (аналог in-history system updates
     у DeepSeek Harness).
   - При смене границы compaction (`lastSummarizedMessageId`) head один раз пересобирается из
     текущих инструкций, а старые system-дельты очищаются — это единственная осознанная точка
     сброса префикса.
   - История — append-only; волатильный контекст (память, skills, summary, секреты, справки)
     добавляется в хвост каждому turn и сохраняется в `turn_prompt_contexts`, чтобы на следующем
     запросе воспроизвести тот же префикс байт-в-байт.
   - System-дельты хранятся отдельно от волатильного контекста (`turn_system_deltas`), поэтому
     инвалидация `turn_prompt_contexts` при изменении памяти/секретов не теряет изменения
     инструкций.
   - Изменение памяти/summary не переписывает уже отправленный префикс; при удалении памяти/секрета или смене политики skills сохранённые `turn_prompt_contexts` пользователя инвалидируются, чтобы старые данные не переигрывались моделью.

3. **Stable tool packs (stage 2).**
   - `context-builder` выбирает стабильный набор tools для беседы (`resolveStableToolPack`):
     `core`, `web`, `coffee`, `tgcli`, `knowledge`, `finance`, `cron` + domain tools.
   - Пакеты монотонно расширяются и сохраняются в `conversation_tool_packs`; `toolsHash`
     не меняется от волатильного контекста.
   - Порядок уже отправленных tools сохраняется первым (`previousTools` → новые пакеты → новые
     selected): добавление более раннего пакета дописывает схемы в конец и не сдвигает
     tool-префикс; при лимите `GRIHA_STABLE_TOOL_PACK_MAX` вытесняются последние не-selected
     tools.
   - `decisionPlan.allowedTools` остаётся per-turn execution gate; `selectedToolNames` не
     расширяется (security allowlist/skill allowlist сохраняются).
   - Лимит: `GRIHA_STABLE_TOOL_PACK_MAX` (по умолчанию 24).

4. **Compaction and tool-output pruning (stage 3).**
   - Общая политика в `@griha/secretary-core/context-policy`:
     `capToolResultContent`, `pruneToolMessages`, `shouldCompactContext` (те же пороги 50%/85%,
     cooldown и minTurns использует и Telegram runtime).
   - Каждый tool-результат ограничен `GRIHA_TOOL_RESULT_MAX_BYTES` (24 000) и
     `GRIHA_TOOL_RESULT_MAX_LINES` (200).
   - В cache-friendly режиме (по умолчанию) активный turn не переписывает старые tool-результаты:
     `prepareToolMessagesForCall(..., { cacheFriendly: true })` оставляет сообщения
     байт-в-байт (иначе терялся бы префикс внутри длинного agent-turn). Ограничение размера
     делается один раз при создании результата через `capToolResultContent`. Legacy-режим
     (`GRIHA_PROMPT_CACHE_LAYOUT=0`) сохраняет старое поведение `pruneToolMessages` (последние
     `GRIHA_TOOL_RESULTS_KEEP_RECENT` полные, старые — preview).
   - История начинается после `lastSummarizedMessageId` (граница компакции): окно не
     сдвигается каждый turn, инвалидация кэша происходит только на границе суммаризации.
     В cache-friendly режиме после границы история строго append-only: `GRIHA_CONTEXT_HISTORY_MAX_TOKENS`
     и `GRIHA_CONTEXT_MAX_HISTORY_MESSAGES` не подрезают её (подрезка только до первой
     границы compaction); порог суммаризации — `GRIHA_CONTEXT_COMPACT_AFTER_MESSAGES` (12).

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
