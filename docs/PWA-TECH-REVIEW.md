# PWA-технологии Гриши: обзор и приоритеты (2026-12-30)

Документ фиксирует, что уже внедрено в `apps/secretary`, что обязательно/рекомендуется
добавить, а что сознательно не нужно. Связанные файлы: `apps/secretary/index.html`,
`public/manifest.webmanifest`, `public/sw.js`, `src/pwa/*`, `scripts/icon-version.mjs`.

## 1. Внедрено

| Технология | Где / как | Статус |
|---|---|---|
| Web App Manifest | `public/manifest.webmanifest`: `id`, `display: standalone`, `display_override`, `launch_handler: focus-existing`, `shortcuts` (6), `share_target`, maskable icons, тема/цвета | ✅ |
| Service Worker | `public/sw.js`: precache shell, cache-first/network-first гибрид, offline fallback для навигации, очистка старых кэшей, `SKIP_WAITING` по кнопке обновления | ✅ |
| Установка (A2HS) | `beforeinstallprompt` / `appinstalled`, `createInstallPromptController`, подсказки для iOS/Android, `display-mode: standalone` | ✅ |
| Обновление SW | `setupServiceWorkerUpdates`: `updatefound`, toast «Доступна новая версия», `controllerchange` → reload | ✅ |
| Offline UX | черновики (`pwa/drafts.ts`), очередь отправки (`pwa/outbox.ts`), Background Sync (`pwa/sync.ts` + `sync` в SW), offline-баннер, кэш снимков `client-runtime` | ✅ |
| Web Push + VAPID | `PushManager`, VAPID-ключи на сервере, подписки, dispatcher, повтор важных, actions approve/reject с подписанным токеном | ✅ |
| Push deep links | `?space=&room=&message=&thread=&tab=` + новый `?conversation=` для личных чатов, `launchQueue` для файлов, shortcut-параметры | ✅ |
| Badging API | `setAppBadge`/`clearAppBadge` в странице и SW; синхронизация с каноническим `badgeCount` из `/push/summary`, SSE `/push/events`, `BroadcastChannel` между вкладками | ✅ (исправлено 2026-12-30) |
| Прочитанные сообщения → badge | `POST /rooms/:id/read` (комнаты), новый `POST /chat/:id/read` (личные чаты: помечает `kind=chat` уведомления прочитанными), deep-link из push-клика | ✅ (исправлено 2026-12-30) |
| PWA-иконки и кэш | build-time контент-версионирование имён (`icon-192.v<hash>.png`, `apple-touch-icon.v<hash>.png`), версия в manifest/index.html/sw.js/cache-name | ✅ (исправлено 2026-12-30) |
| No-zoom / fit screen | `viewport` с `maximum-scale=1, user-scalable=no`, `touch-action: manipulation`, JS-блокировка `gesturestart/change/end`, pinch (`touchmove` ≥2 пальца), `dblclick`, Ctrl+wheel; standalone/coarse-pointer CSS на весь экран | ✅ (исправлено 2026-12-30) |
| Safe area / viewport | `viewport-fit=cover`, `env(safe-area-inset-*)`, `visualViewport` → `--app-height`, `--keyboard-inset`, `100dvh` | ✅ |
| Wake Lock / Media Session | экран не гаснет в «Живом диалоге», метаданные и обработчики pause/stop в Media Session | ✅ |
| Read-state / наблюдаемость | IntersectionObserver для видимых сообщений, VisualViewport, Web Vitals, BroadcastChannel, SSE | ✅ |
| `pushsubscriptionchange` | SW переподписывается с VAPID-ключом, сохраняет новую подписку и шлёт telemetry `subscription_change` | ✅ (добавлено 2026-12-30) |
| Maskable-иконки | отдельные `maskable-192.png`/`maskable-512.png` со safe zone 80% (`scripts/generate-maskable.mjs`) | ✅ (добавлено 2026-12-30) |
| Manifest screenshots | реальные скриншоты `public/screenshots/{chat,rooms,settings}.png` (780×1688, `form_factor: narrow`), версионируются сборкой | ✅ (добавлено 2026-12-30) |
| Исходящий Web Share API | `pwa/share.ts` + кнопка «Поделиться» на сообщениях и артефактах, fallback на clipboard | ✅ (добавлено 2026-12-30) |
| File/Protocol Handlers | manifest `file_handlers` (txt/md/csv/json/pdf/images) + `protocol_handlers` (`web+griha:`), `launch.ts`/`?protocol=` в boot | ✅ (добавлено 2026-12-30) |
| Автопроверка обновлений SW | `registration.update()` на `visibilitychange`/`online` с cooldown 60с, плюс ручная кнопка ⟳ | ✅ (добавлено 2026-12-30) |
| Push-телеметрия | SW/страница шлют `notification_click`/`badge_error`/`subscription_change` в `POST /push/events`, сервер пишет audit `push.client.*` | ✅ (добавлено 2026-12-30) |
| Window Controls Overlay | CSS учитывает `env(titlebar-area-height/x)` в `display-mode: window-controls-overlay` | ✅ (добавлено 2026-12-30) |

## 2. Обязательно внедрить (must-have)

На 2026-12-30 обязательные пункты закрыты. Поддерживать при изменениях:

1. **Контент-версионирование иконок и cache-busting** — `npm run build -w @griha/secretary` автоматически считает хэш `public/icons/*.png`, копирует версионированные файлы, переписывает `dist/manifest.webmanifest`, `dist/index.html`, `dist/sw.js` и cache-name. При замене иконок клиент получает новые URL. На iOS уже добавленная на «Домой» иконка может обновиться только после переустановки/пересоздания ярлыка — это ограничение iOS, не приложения.
2. **Единый источник badge-числа** — серверный `getNotificationSummary().badgeCount`; страница/SW всегда применяют его (а не локально вычитают), push-клик берёт `summary.badgeCount` из ответа `POST /push/notifications/:id/read`, комнаты/личные чаты отмечают прочитанное на сервере.
3. **Запрет page zoom** — meta viewport + JS-жесты + `touch-action: manipulation`; при этом pinch в lightbox/картинках сознательно отключён (можно вернуть точечным `data-allow-pinch`, если понадобится).
4. **Обновление Service Worker** — новый `sw.js` должен менять байты (cache-name включает icon-hash), установка не делает `skipWaiting()` автоматически; пользователь подтверждает обновление.
5. **Safe-area / standalone** — приложение занимает весь экран в `standalone`/`window-controls-overlay`/`minimal-ui` и на touch-устройствах с шириной ≥700px.

## 3. Рекомендуется внедрить (next)

Все рекомендации из обзора от 2026-12-30 внедрены (см. раздел 1): `pushsubscriptionchange`,
отдельные maskable-иконки, manifest `screenshots`, исходящий Web Share, `file_handlers`/
`protocol_handlers`, автопроверка обновлений SW, push-телеметрия и CSS для
`window-controls-overlay`.

Дальнейшие опциональные улучшения (не обязательны):
- широкая (`form_factor: wide`) версия скриншотов для десктопного install-preview;
- расширенная воронка установки/обновлений в телеметрии (сейчас audit покрывает push-клики и ошибки badge);
- периодическая авто-проверка SW в фоне (сейчас проверка на visibilitychange/online + ручная ⟳).

## 4. Не нужно внедрять (для этого продукта)

- **Periodic Background Sync / Background Fetch** — избыточно: push + SSE + outbox закрывают сценарии, на iOS не поддерживается.
- **Payment Request API, WebAuthn/passkeys, WebUSB/Web Bluetooth/NFC** — вне продукта (оплата отложена, вход через Telegram/инвайты, железо не нужно).
- **File System Access API / произвольная запись файлов** — только через серверные host/attachments с approvals.
- **Trusted Types / полный CSP-рефакторинг ради рейтинга** — CSP уже строгий (`script-src 'self'`), защита shell не требует срочных изменений.
- **Собственный нативный WebView/React Native** — client-runtime и PWA уже покрывают задачу; нативный клиент отдельным решением.
- **Сервис-воркер-офлайн для API-мутаций** — мутации идут через outbox/идемпотентность; кэшировать POST-ответы опасно.

## 5. Как менять иконки

1. Положить новые PNG в `apps/secretary/public/icons/` (имена `icon-192.png`, `icon-512.png`, `apple-touch-icon.png`; при добавлении новых — сослаться в manifest).
2. `npm run build -w @griha/secretary` (или общий `npm run build`) — версия и cache-name обновятся автоматически, в консоли будет `PWA icon version: <hash>`.
3. Задеплоить `apps/secretary/dist`. Приложение при обновлении получит новый `sw.js`, `manifest.webmanifest?v=<hash>` и версионированные иконки.
4. На iOS, если ярлык уже был добавлен на «Домой» и иконка не обновилась, удалить и добавить PWA заново (ограничение iOS).
