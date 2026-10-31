---
name: financial-report
description: Generate weekly/monthly financial reports with deterministic totals by category and vendor. Use only for requests to analyze or report on financial activity, not to record an expense.
tags: [finance, documents]
---

# Financial Report

Build financial reports from deterministic aggregation.

## Workflow
1. Call `finance_summary` (from/to period) — it computes totals, by-category,
   by-vendor and the comparison with the previous period.
2. For a fixed-format document, call `generate_report(reportType: "expense-report")`
   with the aggregated data (layout is fixed by the template).

## Rules
- Output format is mandatory: Excel/XLSX, CSV, Word/DOCX, PPTX, PDF. Never
  substitute PDF when another format (or a chat answer) was requested.
- A financial report document (PDF) is produced only when the user explicitly
  asks for a PDF/document/file. Otherwise answer in the chat.
- If the requested format has no tool, say «Сейчас создам (подключу/скачаю)
  нужный инструмент и сделаю» and then do it — never fake or swap the format.
- This skill is for questions or explicit requests for financial analysis/reports.
  Requests to «запиши», «добавь» or «учти» an expense are write requests: use
  `secretary_record_expense` from the expenses skill instead. Do not generate a
  report or PDF in response to a request to record an expense.
- Never compute totals by hand when the aggregation service can do it
  deterministically.
- Include anomalies and outstanding invoices when relevant.
- For a fixed-format PDF document, call `generate_report(reportType: "expense-report")`
  with the aggregated data. If your data is empty the tool fills it from the DB
  or returns «Нет данных для PDF-отчёта» — do NOT invent tables.
- Do NOT call `send_file` after the PDF tool: delivery is automatic and
  duplicate sends are suppressed.
