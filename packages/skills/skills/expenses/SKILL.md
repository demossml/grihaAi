---
name: expenses
description: >
  Запись расходов (в том числе текстом без чека), учёт чеков и накладных,
  суммы расходов по поставщику.
  По умолчанию — вся история чата. Период только если пользователь явно указал.
  Use when user asks to record expenses, asks about expenses or totals, or
  sends a receipt/invoice to store. Do not treat recording as a report request.
tags: [documents, finance]
---

# Expenses

## Rules
- NEVER invent totals. Always call `expenses_sum` or `expenses_list`.
- DEFAULT scope = full history of the current chat.
- Pass fromDate/toDate/period ONLY when the user explicitly names a period
  (e.g. «за две недели», «за март», «с 1 по 15»).
- Do NOT assume last 14 days or any other default period.
- If tool returns count=0, say records not found.
- If many needsReview, warn that some amounts may need verification.

## Output format (strict)
- The user's explicitly named format is mandatory: Excel/XLSX, CSV, Word/DOCX,
  PowerPoint/PPTX, PDF. Never deliver a different format — never PDF instead of Excel.
- Excel/таблица в Excel → `excel-export` skill (`export_expenses_excel`), не PDF.
- PDF/an attached document only when the user explicitly asks for a PDF, a document
  or a file. A data question («итог», «сколько потратили») is answered in the chat.
- «Ответь в чате», «текстом», «без файла» → answer in chat, attach nothing.
- If a requested format has no tool, say plainly: «Сейчас создам (подключу/скачаю)
  нужный инструмент и сделаю» — then do it. Never silently swap formats or claim
  a file that was not produced.

## Record an expense (including text without a receipt)
- This is a write request, not a question or report request. For «запиши»,
  «добавь», «учти» or «внеси расход/трату» with expense details, call
  `secretary_record_expense` once to save it. This applies when the user gives
  the amount in plain text and has not attached a receipt.
- Do NOT call `generate_report`, `generate_expense_report`, `report_data_expenses`,
  `expenses_sum` or `expenses_list` instead of recording the expense.
- Pass the amount, currency, supplier, and note the user provided. Map the
  purpose to the closest supported `paymentPurpose`; use `other` if it is unclear.
- In a group, use the current session's group. In a private chat, use a known
  configured group `chatId`; if there is no unambiguous group, ask which group
  to use before writing. Do not substitute a report for the write.
- If a receipt/photo is attached, let the existing document-ingestion flow
  process it; do not create a second manual entry for the same receipt.

## Forum topics
- Default: current topic only when the question is asked inside a topic.
- If user says «по всей группе» / «во всех темах» → scope=chat.
- Never invent cross-topic totals without tool scope=chat.

## Expense reports (PDF)
- Only when the user explicitly asks for a PDF expense report (or a document/file),
  call `generate_report(reportType: "expense-report")`. If the user asked for Excel,
  CSV or another format, do NOT call it — the format contract forbids substituting PDF.
  It pulls data from the DB (the same source as `expenses_sum`) — do NOT invent data for it.
- Do NOT also call `generate_report` with empty data.
- Do NOT call `send_file` on the generated PDF path: delivery is automatic
  (session-file), and duplicate sends are suppressed.
- If the tool returns EMPTY/NO_DATA («Нет данных для PDF-отчёта»): tell the user
  briefly — do NOT invent tables or numbers.

## Report data (обязательно)
- Вопросы о суммах и составе расходов по группе (не просьбы записать расход):
  вызови `report_data_expenses` с `chatId` группы и `format=compact`
  (или `expanded`, если просят позиции чеков).
- Не вызывай `group_history` / `group_recent` для суммирования чеков —
  для сумм и итогов только `report_data_expenses`.
- «Проблемные чеки» (нет суммы / needs_review / пустой OCR) → `report_data_problems`.
- `chatId` бери из `/groups` или из явного id пользователя; не подставляй id лички.
- Scope: в группе — только текущая группа; в личке — `chatId` или `groupQuery`
  (название группы из setup; несколько совпадений → уточни у пользователя).

## Дозаполнение чеков (document_fill)
- Пользователь дал сумму/поставщика по проблемному чеку →
  `document_fill` с `expenseId` (id брать из `report_data_problems`, не выдумывать).
- `expenseId` — только из problems или явного id пользователя.
- После fill можно снова вызвать `report_data_expenses` для актуального итога.

## Group data and reports
- For "what happened in group X" / reports / counts use tools:
  `group_report`, `group_history`, `group_recent`, `groups_compare`, `expenses_*`.
- Never invent archive contents or totals without tool output.
- Always keep sourceChatId provenance when comparing groups.
- Preset «Ассистент (@)» ≠ scenario «Тихий секретарь».
