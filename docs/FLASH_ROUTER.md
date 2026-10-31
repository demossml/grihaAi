# Flash Router — principles and behavior

## 1. What it is

The **Model Router** chooses:
- `role`: `flash` | `main` | `vision`
- `complexity`: `trivial` | `simple` | `medium` | `complex`
- `kind`: `chat_reply` | `report_dispatch` | `analysis` | `vision_ocr` | …

It does **not** compute expenses, does **not** assign ACL, does **not** set maxTokens by itself (Generation Policy does, using `complexity`/`kind`).

## 2. Pipeline

```
RoutingContext userText (≤1500 chars) hasImage, hasVoice, hostHint, chatType
  │
  ▼
tryRuleRoute()  ← pure TS, no LLM
  │
  ├─ confidence ≥ 0.8 → Decision (source=rule, flashCalled=false)
  ▼
if GRIHA_FLASH_ROUTER && apiKey
  ▼
callFlash(deepseek-v4-flash)  ← JSON only, max_tokens≈256
  │
  ├─ parse OK → Decision (source=flash_llm)
  └─ fail → fallbackRoute (source=fallback)
  │
  ▼
resolveGenerationBudget(complexity, kind)  if GRIHA_GENERATION_POLICY
  │
  ▼
applyRouteGuidance  if kind=report_dispatch
  │
  ▼
session.prompt (generation model — see Generation Policy / pool)
```

## 3. Why rules first

Calling Flash on every message wastes money. Obvious cases (photo, «отчёт/закупки», «почему», short «ок») are handled by keywords/length/image flags.

## 4. Rule table (must match `rule-route.ts`)

| Condition | role | kind | complexity | reason |
|-----------|------|------|------------|--------|
| hasImage / ocr hint | vision | vision_ocr | simple | has_image |
| keywords анализ/почему/сравни | main | analysis | complex | analysis_keywords |
| explicit non-PDF format (excel/csv/word/pptx) or «ответь в чате» | main | tool_orchestration | medium | explicit_non_pdf_format / chat_only_request |
| keywords report/expense/закупк/итог/сумм | flash | report_dispatch | trivial/simple | report_keywords |
| text length ≤ 40 | flash | chat_reply | trivial | short_text |
| else | null → Flash or fallback | | | |

**Order matters:** analysis keywords are checked before report keywords so «Почему выросли расходы?» → analysis, not report_dispatch. The output-format guard is checked before report keywords so «сделай таблицу расходов в Excel» never becomes report_dispatch/PDF.

## 4.1 Output-format contract (hard)

Формат, названный пользователем, обязателен: Excel/XLSX, CSV, Word/DOCX,
PowerPoint/PPTX, PDF. PDF-путь (`report_dispatch` → fast_report_pdf) разрешён
только если:

- пользователь явно просит PDF, либо
- просит документ/файл/отчёт без указания другого формата.

Запрещено при любом явном не-PDF формате и при «ответь в чате / текстом / без файла».
Дополнительно `generate_report`, `generate_presentation` и `send_file` проверяют
per-session контракт (`src/utils/telegram/output-format.ts`) и отказывают при
подмене формата. Если инструмента для запрошенного формата нет, агент обязан
сказать «Сейчас создам (подключу/скачаю) нужный инструмент и сделаю» и не
подменять формат.

## 5. Flash LLM contract

System: return **only JSON** keys role, complexity, kind, confidence, reason.
Never invent chat ids or access rights. Never invent money amounts.
User payload: short fields only — **no full chat history**.

## 6. report_dispatch

Means: host/agent should use **DB tools**, not invent tables.
Pool injects:

`[ROUTE] report_dispatch: ... use expense/report tools... do not invent totals...`

## 7. Flags

| Env | Default | Meaning |
|-----|---------|---------|
| GRIHA_FLASH_ROUTER | OFF | enable routeMessage Flash branch |
| GRIHA_GENERATION_POLICY | OFF | apply token budget after decision |

## 8. Observability

Event `routing.decision` with role, complexity, kind, confidence, source, flashCalled.
При сбое Flash дополнительно: `flashErrorCode` + `flashErrorMessage` (без секретов).

## 9. flash_error diagnostics + cheap fallback

Когда `callFlash` бросает, ошибка классифицируется (не только голый `flash_error`):

| flashErrorCode | Причина |
|----------------|---------|
| `timeout` | AbortError (Flash-вызов не уложился) |
| `http_401` | HTTP 401 |
| `http_4xx` | прочий 4xx (429 и т.п.) |
| `http_5xx` | 5xx |
| `parse` | невалидный JSON ответа |
| `empty` | пустой контент |
| `network` | сеть (fetch failed / ECONN / …) |
| `no_api_key` | нет api key |
| `unknown` | прочее |

`flashErrorMessage` обрезается до 200 символов, без apiKey/token.

**Cheap fallback** (не раздуваем короткий «ок/привет» до main/medium):
- короткий текст (≤80 chars, без image/voice) → `role=main, complexity=trivial, kind=chat_reply, confidence=0.3`.
- длиннее → `complexity=simple` (не `medium`).
- image/voice → vision (как раньше).

`rule-route` (report_dispatch/analysis/vision, confidence ≥ 0.8) по-прежнему
возвращается раньше Flash — дешёвый fallback срабатывает только когда Flash
должен был классифицировать сам.
