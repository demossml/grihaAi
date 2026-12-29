# Observability

## Storage
`~/.grish-ai/obs/events-YYYY-MM-DD.jsonl`
Disable: `GRIHA_OBS=0`

JSONL-файлы `events-YYYY-MM-DD.jsonl` хранятся `GRIHA_OBS_RETENTION_DAYS` дней (default 14) и удаляются при
первом старте sink (или вызовом `pruneObsFiles`); запросы не читают файлы старше окна `sinceMinutes`.

## Retention / rotation / env
| Переменная | Значение | Приоритет |
|---|---|---|
| `GRIHA_OBS_DIR` | каталог obs-логов | 1 |
| `GRISH_AI_HOME` | база инсталляции → `<home>/.grish-ai/obs` | 2 |
| `GRIHA_HOME` | **deprecated** алиас → `<GRIHA_HOME>/obs` | 3 |
| `GRIHA_OBS=0` | полностью выключает запись событий | — |
| `GRIHA_OBS_RETENTION_DAYS` | срок хранения JSONL-файлов, дней (default 14) | — |
- Приоритет `GRISH_AI_HOME` над deprecated `GRIHA_HOME` (V4-25): если заданы обе переменные с разными значениями, используется `GRISH_AI_HOME` (`<home>/.grish-ai/obs`), а в лог пишется предупреждение `[observability] both GRISH_AI_HOME and GRIHA_HOME are set...`. Для старых установок с `GRIHA_HOME` оставьте только её или перенесите obs-файлы.
- Формат: один файл на день (`events-YYYY-MM-DD.jsonl`), дозапись, без сжатия.
- Автоматическая ретенция: файлы старше `GRIHA_OBS_RETENTION_DAYS` удаляются при первом write sink (`pruneObsFiles`); при необходимости старые файлы можно удалить вручную (`find <dir> -name 'events-*.jsonl' -mtime +N -delete`).
- Трассы (`traces.sqlite`) ретенцией obs-логов не управляются (см. ниже).

## Turn chain

```
turn.start → gate.allow|block → routing.decision → generation.budget → [tool.*] → generation.finish → turn.end → telegram.send.*
```

Same `correlationId` on one user turn.

## Event catalog (core)

| event | meaning |
|-------|---------|
| turn.start / turn.end | agent turn boundaries |
| gate.allow / gate.block | prefilter |
| routing.decision | role, kind, complexity, source, flashCalled |
| generation.budget | initial/soft/hard, budgetApplied |
| generation.finish | ok; usage often unavailable |
| reminder.create/fire/skip/expired | secretary reminders |
| secretary.expense.write | explicit expense |
| report.render.* | PDF render |
| telegram.send.document/message | outbound |
| telegram.send.reply | итог отправки ответа в чат: `ok:false` при провале текста/документа (в `data`: `textOk`, `docOk`, `hadFile`); `ok:true` при успехе |

## Privacy
Never log raw message text, OCR body, bot tokens, api keys.

## Query
Tool `obs_query` (operators); CLI if present.

## Working-chat traces (PWA + Telegram)
- `~/.grish-ai/traces.sqlite` (or `GRIHA_TRACE_DB`) stores `agent_traces` rows from both surfaces; `/api/app/observability/traces`, `/traces/:id` and `/chats` read them with tenant/user scoping.
- PWA turns are written by the API worker as `pwa:<turnId>` with `chatId = conversationId`; `sessionId = pwa:<conversationId>`, optional `threadId = turn.threadRootId`.
- Steps map turn events (`turn.started`, `tool.finished`, `message.completed`, `turn.failed`, `done`) to redacted metadata: provider/model/mode/selectedTools/contextTokens, tool names + ok/duration, response length, safe error codes. Raw user/assistant text is never stored.
- Approval resume adds a `context` step with `resumed: true`; the trace is updated in place when the turn finishes.
- A trace-write failure is logged and never fails the turn.

## P0 Full trace

### Correlation timeline
```
turn.start → gate.* → routing.decision → generation.budget
  → spans: agent.prompt / tool.start|end / report.build_data|render_pdf
  → telegram.send.*
  → turn.end (pathTaken, hadReply, hadFile, code)
```

- `pathTaken` (turn.end data): `fast_report_pdf` | `full_agent` | `gate_only` | `unknown`.
- `withSpan`/`span.start`/`span.end` (`packages/observability/src/helpers.ts`) — timeline хода.
- `turn.start` data: `textHash` (sha256 slice 12) — отпечаток текста, не сам текст.
- `tool.start`/`tool.end` — `toolName`, `argsKeys` (только имена ключей), `durationMs`, `ok`,
  `argsHash`, `resultSummary` (безопасная сводка, без содержимого результата).

### Privacy
No raw message/OCR. Tokens usage only if provider returns (иначе `usageAvailable:false`).

### Report diagnostics
`report.build_data` / `report.render_pdf` (фазы `start`/`end`) — коды:
`OK` | `EMPTY` | `BUILD_FAILED` | `RENDER_FAILED` | `WRITE_FAILED` | `TIMEOUT_PDF` | `PATH_NOT_FOUND`;
`data`: `docCount`, `needsReviewCount`, `totalAmount`, `pdfBytes`, `pdfPathExists`, `pdfBasename`.
