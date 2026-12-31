# Security headers (PWA shell)

Источник: `apps/api/src/routes/app-static.ts` → `CONTENT_SECURITY_POLICY`.

Добавлено (Platform 2027, волна 1):
- `require-trusted-types-for 'script'`
- `trusted-types griha-secretary`

Политика создаётся один раз в `boot()` (`installTrustedTypesPolicy()`), ошибки не роняют приложение.
Вся запись HTML в DOM идёт через `setInnerHtml(el, html)` (`apps/secretary/src/lib/html.ts`) —
9 мест `innerHTML` переведены на него (8 в `app.ts`, 1 в `ui/overlay.ts`).

Проверка: `grep -rn "innerHTML" apps/secretary/src --include=*.ts | grep -v test` → только `lib/html.ts`.

Замечания:
- `style-src 'unsafe-inline'` сохранён (инлайновые style-атрибуты используются широко).
- COOP/COEP в этом этапе не включались (аудио/голос по WebSocket + worklet требуют отдельной проверки).
- Отчёт: `apps/api/src/security-c.test.ts` — проходит с новой CSP.
