# E2E (Playwright) — как запускать на этом хосте

## Обязательно: NO_PROXY

В окружении хоста заданы `HTTP_PROXY`/`HTTPS_PROXY=http://127.0.0.1:8089`. Playwright проверяет доступность webServer-URL через этот прокси, тот отвечает `400` (в диапазоне `[200,404)`, который Playwright считает «уже доступен»), поэтому запуск без NO_PROXY падает с:

```
Error: http://127.0.0.1:8795/api/app/meta is already used, make sure that nothing is running on the port/url or set reuseExistingServer:true
```

Запуск:

```
NO_PROXY=127.0.0.1,localhost,::1 npx playwright test
NO_PROXY=127.0.0.1,localhost,::1 npx playwright test e2e/a11y.spec.ts
```

## Браузеры

`@playwright/test` 1.66.1; chromium уже установлен в `~/.cache/ms-playwright/chromium-1260`. `npx playwright install` не нужен (если кэш снесён — `npx playwright install chromium`).

## Fixture-server

`playwright.config.ts` поднимает `e2e/fixture-server.mjs` автоматически (webServer) на `127.0.0.1:8795`. Тот: temp `GRISH_AI_HOME`, `devMode`, mock STT/TTS, `GRIHA_SECRETARY_REALTIME=1`, `GRIHA_VIDEO_NOTES=1`; импортирует `apps/api/dist/index.js` → сначала `npm run build`.

## Visual-сетка

`VISUAL=1 npm run test:e2e -- visual` (эталоны 360/768/1280 × light/dark) — см. `e2e/visual/screens.spec.ts`.

## Известные затыки

- `e2e/a11y.spec.ts` (rooms) падает: `chat-back` ведёт на «Ещё», а не на rooms; прямой `nav→rooms` блокируется (TrustedScriptURL + 401). Дефект описан в `docs/ROLLOUT-REPORT.md` §3.
