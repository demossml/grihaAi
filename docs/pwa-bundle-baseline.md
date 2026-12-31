# PWA bundle baseline (gzip, 2026-12-31)

Снято после сборки `npm run build -w @griha/secretary` (SW cache `v38`).

| Файл | gzip | Бюджет (`scripts/size-budget.mjs`) |
|---|---|---|
| `dist/app.js` | 54.3 KB | 70 KB |
| `dist/griha-runtime.js` | 3.9 KB | 8 KB |
| `dist/styles.css` | 23.4 KB | 35 KB |

Проверка: `npm run size:pwa` (из корня, после сборки).
Рост за волны 0–2 — не более +25 КБ суммарно по основному бандлу.
