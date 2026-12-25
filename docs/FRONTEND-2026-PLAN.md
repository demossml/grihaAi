# План внедрения современного UI/PWA-стека Гриши (2026)

Документ — исполняемый план для `apps/secretary`. Цель не «внедрить все тренды», а дать Грише ощутимый прирост в скорости, мобильном UX, надёжности PWA и работе с агентом, не ломая существующую архитектуру и API.

## 1. Границы и принципы

### 1.1. Что делаем
- Переводим стилизацию на **Tailwind CSS v4** как основной слой для новых и изменяемых экранов; legacy CSS мигрируем постепенно, без big-bang переписывания.
- Делаем mobile/PWA-shell удобным: safe-area, один компактный toolbar, bottom sheets, 44–48px touch targets, стабильная высота `svh/dvh`, корректное поведение при открытой клавиатуре.
- Внедряем нативные платформенные паттерны: `<dialog>`, Popover API, anchor positioning, `@starting-style`, View Transitions, scroll-state queries, `content-visibility`, `field-sizing`, `text-wrap`, `color-scheme`/`contrast-color`.
- Доводим PWA до уровня установленного приложения: manifest, install/update UX, shortcuts, share target, file/protocol handlers, offline shell, background sync, push actions, badging, Wake Lock/Media Session.
- Усиливаем agentic UX только там, где есть реальные backend-возможности: hybrid `⌘K`, контекстные чипы, live plan/log, citations, scoped approvals, checkpoints/diff review, artifact pane, agent inbox, memory manager, voice UI.
- Улучшаем производительность по INP/LCP/CLS: меньше полного `innerHTML`, батчинг streaming-обновлений, `content-visibility`, workers для тяжёлых вычислений.

### 1.2. Чего не делаем
- Не переезжаем на React/Vue/Svelte. Архитектура остаётся vanilla TypeScript + renderer-функции + event delegation.
- Не делаем тотальный glassmorphism/neomорфизм/3D ради декора. Допустимы только выборочные слои и глубина, где они помогают иерархии.
- Не тащим HTML-in-Canvas, WebGPU, WebTransport, `text-fit`, `border-shape`, `corner-shape`, `overscrollcontainer` в основной UI. Это экспериментальные/Chromium-only вещи, которые не решают задачи Гриши.
- Не внедряем WebMCP в базовый релиз. Это opt-in фаза после стабилизации permissions/approvals.
- Не переносим основную AI-логику в браузер. Built-in AI — только локальное ускорение/приватность с fallback на сервер.
- Не добавляем тяжёлые библиотеки для классов/даты/иконок, если хватает 20 строк helper-кода.
- Не используем экспериментальные фичи без `@supports`/feature detection; core UI должен работать в Safari/Firefox.

### 1.3. Критерии выбора фич
Фича попадает в план, только если выполняется минимум одно:
1. Ускоряет основной сценарий: открыть чат → спросить → одобрить действие → получить результат.
2. Уменьшает количество ошибок/потерь состояния на мобильном (клавиатура, fixed bars, модалки, offline).
3. Делает PWA ближе к установленному приложению (install, share, shortcuts, push, background).
4. Даёт реальную пользу для агентных сценариев (прозрачность, approvals, citations, checkpoints, inbox).
5. Снижает INP/размер/количество перерисовок.

---

## 2. Текущее состояние (baseline)

- PWA код: `apps/secretary/index.html`, `src/app.ts`, `src/screens/*.ts`, `src/events/*.ts`, `src/state.ts`, `src/types.ts`, `src/voice/*`, `src/widgets-renderer.ts`.
- PWA-файлы: `public/manifest.webmanifest`, `public/sw.js`, `public/live-pcm-worklet.js`.
- Стили: `src/styles.css` (829 строк, shadcn-токены, OKLCH, dark `body.dark`).
- Сборка: `tsc` + `tailwindcss` CLI + `scripts/copy-assets.mjs` + `scripts/build-runtime.mjs` (esbuild).
- Tailwind v4.3.5 уже подключён в рабочем дереве: `@tailwindcss/cli`, `build:css`, `@theme inline`-маппинг токенов, `@source`, pilot-миграция `screens/more.ts`. Эти изменения ещё не закоммичены.
- Существующие backend-контуры: `/api/app/sync`, `/approvals`, `/jobs`, `/progress`, `/memory`, `/plans`, `/push`, `/voice-live`, `/widgets`, `/automations`, `/goals`, `/kanban`, `/watch`, `/qa`, `/channels`, `/acp`.
- Известные проблемы текущего фронта, которые план обязан закрыть:
  - `openScreen()` вызывает `render()` до и после асинхронной загрузки — пользовательский ввод/фокус может теряться.
  - `render()` заменяет `innerHTML` целиком — дорого для streaming-чата и плохо для View Transitions.
  - Модалки (`rooms.ts`, `thread.ts`) — самодельные `div.modal-backdrop` без нативного focus trap/ESC/light dismiss.
  - `sw.js` делает `skipWaiting()` сразу при install; нет управляемого update UX.
  - `manifest.webmanifest` минимальный: нет `id`, `display_override`, `shortcuts`, `screenshots`, maskable icons, share/file/protocol handlers.
  - `styles.css` — монолит без слоёв; новые Tailwind utilities сосуществуют с unlayered legacy CSS.
  - Mobile shell не покрывает все safe-area/visualViewport/клавиатурные кейсы.

---

## 3. Архитектура и соглашения

### 3.1. Структура файлов

```text
apps/secretary/
  index.html
  public/
    manifest.webmanifest
    sw.js
    icons/
    screenshots/
  scripts/
    copy-assets.mjs
    build-runtime.mjs
  src/
    styles.css                 # Tailwind entry + imports
    styles/
      tokens.css               # :root/body.dark токены
      base.css                 # reset/base element styles
      components.css           # @layer components primitives
      legacy.css               # текущие 829 строк, мигрируются экран за экраном
    ui/
      classes.ts               # cn(), варианты классов
      overlay.ts               # dialog/sheet/popover controller + focus return
      view-transition.ts       # withViewTransition()
      command-palette.ts       # реестр команд и hybrid-поиск
      motion.ts                # токены длительностей/пружин
      theme.ts                 # color-scheme/system theme sync
      a11y.ts                  # focus trap helpers/live region
      formatters.ts            # безопасные display helpers
    pwa/
      lifecycle.ts             # существующий SW registration — расширить
      install.ts               # beforeinstallprompt/appinstalled/display-mode
      update.ts                # SW update available/readiness/skipWaiting
      share-target.ts          # разбор share-target URL/launch params
      launch.ts                # launchQueue: files/protocol/shortcut params
      push.ts                  # permission, subscription, notification click
      sync.ts                  # background sync/outbox coordination
      badges.ts                # Badging API wrapper
    screens/                   # существующие renderer-функции
    events/                    # существующие action handlers
    state.ts
    types.ts
    app.ts
```

### 3.2. Tailwind-соглашения

- **Только семантические классы**: `bg-background`, `text-foreground`, `bg-card`, `text-card-foreground`, `border-border`, `bg-muted`, `text-muted-foreground`, `ring-ring`, `bg-destructive`, `text-success`, `text-warning`.
- Запрещены raw hex/rgb в TS-шаблонах и новых CSS-компонентах.
- Динамические значения — только через CSS custom properties: `style="--progress:${value}%"`, не через конкатенацию Tailwind-классов.
- `cn()` в `src/ui/classes.ts`:

```ts
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}
```

- Компонентные классы через `@layer components` только для:
  - `ui-btn` (primary/secondary/ghost/danger, sizes sm/md/icon),
  - `ui-card`,
  - `ui-field`,
  - `ui-badge`,
  - `ui-sheet`,
  - `ui-toolbar`.
- Старые `.btn`, `.card`, `.chip` живут до миграции соответствующего экрана; новые экраны используют Tailwind/`ui-*` и не добавляют новых legacy-классов.
- Все вставляемые данные по-прежнему проходят через `esc()`; Tailwind не отменяет XSS-дисциплину.
- `dark:` использовать только для исключений; основной цвет берётся из семантических токенов, которые уже переключаются через `body.dark`.

### 3.3. CSS-слои

`src/styles.css` — единственная точка входа Tailwind CLI:

```css
@import "tailwindcss/theme.css" layer(theme);
@import "tailwindcss/utilities.css" layer(utilities);
@import "./styles/tokens.css";
@import "./styles/base.css";
@import "./styles/legacy.css";
@import "./styles/components.css";

@source "./**/*.ts";
@source "../index.html";

@theme inline { /* маппинг --color-* на существующие OKLCH-токены */ }
@custom-variant dark (&:where(.dark, .dark *));
```

Правило: `@theme inline` остаётся в `styles.css` (Tailwind требует видеть его в entry); остальные файлы подключаются import-ами до/после согласно CSS import order (все `@import` — в начале файла). Если CLI ругается на порядок, токены/legacy кладём в отдельные файлы и подключаем их через `@import` сразу после Tailwind imports, а `@theme` держим после imports.

### 3.4. UI state и контракты

Новые типы в `src/types.ts`:

```ts
export interface UiOverlayState {
  kind: "dialog" | "sheet" | "popover";
  id: string;
  returnFocusId?: string;
}

export interface InstallState {
  available: boolean;
  installed: boolean;
  canPrompt: boolean;
  deferredPrompt?: BeforeInstallPromptEventLike;
}

export interface UpdateState {
  available: boolean;
  worker?: ServiceWorkerRegistration;
}

export interface CommandItem {
  id: string;
  group: "navigate" | "action" | "recent" | "ai";
  label: string;
  hint?: string;
  keywords?: string[];
  capability?: string;
  run: () => void | Promise<void>;
}

export interface VoiceUiState {
  active: boolean;
  status: LiveVoiceStatus;
  partial: string;
  level: number;
  durationMs: number;
  interruptAvailable: boolean;
}
```

`src/ui/overlay.ts`:

```ts
export interface OverlayOptions {
  id: string;
  kind?: "dialog" | "sheet";
  title: string;
  content: string;
  className?: string;
  onClose?: () => void;
}
export function openOverlay(options: OverlayOptions): HTMLDialogElement;
export function closeOverlay(id: string): void;
export function closeTopOverlay(): void;
```

DOM-контракт: `<dialog class="ui-sheet" data-ui-overlay="room-create" closedby="any">`; fallback без `showModal` — `open` attribute + ручной backdrop. Возврат фокуса на элемент с `data-overlay-trigger` или сохранённый `document.activeElement`.

### 3.5. Backend-контракты, которые нужно добавить (без скрытых заглушек)

| Область | Что добавить | Где |
|---|---|---|
| Approval scopes | `scope: "once" \| "conversation" \| "automation"`, `scopeId?`, таблица `approval_grants`, проверка grant в worker перед `createApproval` | `packages/secretary-data/src/store.ts`, `apps/api/src/routes/app/approvals.ts`, `apps/api/src/app/turns/worker.ts` |
| Push actions | payload `actions: [{action,title,url}]`, `approvalId?`, `conversationId?`; клиентский SW обрабатывает `notificationclick` | `apps/api/src/routes/app/push.ts`, `public/sw.js` |
| Passkeys (Phase 3, optional) | `webauthn_credentials` таблица, WebAuthn options/verify endpoints, Immediate UI login | `apps/api/src/routes/app/auth.ts`, `packages/secretary-core`, новые deps `@simplewebauthn/server` + `@simplewebauthn/browser` |
| Share/File/Protocol | backend не нужен для GET share target; файлы загружать через существующий attachment upload endpoint | `apps/api/src/routes/app/attachments.ts` (проверить точное имя), `src/pwa/share-target.ts` |
| WebMCP (Phase 4) | клиентский adapter + consent/allowlist; backend не обязателен, действия идут через существующие API | `src/ui/webmcp.ts` |

---

## 4. Work Packages (WP)

### WP0 — Foundation: зафиксировать Tailwind-базу и UI-примитивы

**Результат:** Tailwind-сборка воспроизводима; legacy CSS не конфликтует; есть базовые примитивы и тестовый контур.

**Задачи:**
1. Проверить/закоммитить текущий Tailwind-пилот (`package.json`, `copy-assets.mjs`, `styles.css`, `more.ts`, lockfile) отдельным коммитом после `npm run build -w @griha/secretary`, `typecheck`, `lint`, `test`, e2e `control center`.
2. Разнести `styles.css`: `styles/tokens.css`, `styles/base.css`, `styles/legacy.css`, `styles/components.css`; entry оставить `src/styles.css`.
3. Добавить `src/ui/classes.ts`, `src/ui/overlay.ts` (первичная версия), `src/ui/a11y.ts`.
4. Добавить `@layer components` для `ui-btn`, `ui-card`, `ui-field`, `ui-badge`, `ui-sheet`, `ui-toolbar`.
5. Добавить smoke-тест на сборку CSS: в `dist/styles.css` присутствуют `.bg-card`, `.ui-btn`, `.ui-sheet`, и нет Tailwind preflight, ломающего текущие `body`/`button` стили.
6. Обновить `apps/secretary/scripts/copy-assets.mjs`: не копировать `src/styles.css`; CSS генерируется только CLI.
7. Зафиксировать правило: новые/изменённые экраны используют Tailwind; legacy-классы только в рамках миграции.

**Файлы:** `apps/secretary/package.json`, `scripts/copy-assets.mjs`, `src/styles.css`, `src/styles/*`, `src/ui/classes.ts`, `src/ui/a11y.ts`, `src/screens/more.ts`.
**Тесты:** build + grep CSS; `npm test -w @griha/secretary`; e2e `control center`.
**DoD:** старый UI визуально не изменился; новые примитивы доступны в TS; сборка CSS < 200ms; нет дублирования токенов.

### WP1 — Mobile/PWA shell

**Результат:** на телефоне 360×800/390×844 экран не «плывёт»: один toolbar, pinned bottom nav, safe-area, composer не перекрывается keyboard, 44px targets.

**Задачи:**
1. Аудит текущего shell в `app.ts`: `screenHtml`, `threadTimelineScreenHtml`, `.mini-shell`, `.bottomnav`, `renderThread`.
2. Ввести mobile-структуру:
   - `min-height: 100svh` для scrollable shell;
   - `height: 100dvh` для bottom sheets;
   - `env(safe-area-inset-top/bottom)` на toolbar/bottomnav/composer;
   - `overscroll-behavior: contain` для sheet/chat scroll;
   - **не** держать fixed bars внутри `transform/filter/backdrop-filter/contain` предков.
3. Сделать один compact top toolbar 48–56px; вторичные фильтры/настройки — в sheet; bottom nav оставить 3–5 пунктов (`chat`, `rooms`, `tasks`, `more` + текущий контекст) с `aria-current="page"`.
4. Touch targets: минимум 44×44 CSS px (лучше 48), gap ≥8px; `min-h-11` для мобильных кнопок; не уменьшать icon-only кнопки без accessible name.
5. `visualViewport` listener для composer: при открытии keyboard пересчитывать `--keyboard-inset` и не допускать наложения.
6. `data-action` handlers не ломать: все существующие e2e-селекторы `[data-action]` сохранить.

**Файлы:** `src/app.ts`, `src/styles/base.css`, `src/styles/legacy.css`, `src/screens/thread.ts`, `src/screens/more.ts`, `src/ui/a11y.ts`.
**Тесты:** новые e2e на 360×800 и 390×844: нет horizontal overflow; bottom nav видим; composer видим; hit areas >=44; safe-area симуляция 47/34 px; существующие e2e зелёные.
**DoD:** Lighthouse mobile без layout shift; `100vh` не используется для shell; fixed bars не ломаются при scroll/keyboard.

### WP2 — Overlays: native dialog, popover, anchor positioning

**Результат:** модалки/шиты/меню/тултипы нативные, с focus trap, ESC, light dismiss и возвратом фокуса.

**Задачи:**
1. Перевести `screens/rooms.ts` (`modal-backdrop`, `modal-card`) и `screens/thread.ts` (`room-agent` modal) на `openOverlay()`.
2. Для меню/тултипов использовать `popover="auto"`/`popover="hint"` + CSS anchor positioning (`anchor-name`, `position-anchor`, `position-area`), с fallback на absolute JS, если нет `@supports (anchor-name: --x)`.
3. Стили `dialog`: `closedby="any"`, `@starting-style`, `transition-behavior: allow-discrete`, `linear()`; `::backdrop` с blur только если `prefers-reduced-transparency: no-preference`.
4. Focus management: initial focus на первый input/primary button; `inert` для background; ESC/backdrop close; возврат фокуса на trigger; `aria-labelledby`.
5. Заменить кастомные backdrop-клики; не дублировать listeners при повторном render.
6. Image/PDF lightbox (`app.ts:2795+`) перевести на `<dialog>` или оставить как full-screen dialog с нативным closedby.

**Файлы:** `src/ui/overlay.ts`, `src/styles/components.css`, `src/screens/rooms.ts`, `src/screens/thread.ts`, `src/app.ts`, `src/events/rooms.ts`, `src/events/admin.ts`.
**Тесты:** unit renderer assertions обновить с `data-backdrop` на `data-ui-overlay` (сохранить старые data-action); e2e: открыть/закрыть комнату, ESC, click outside, focus return; Playwright `page.keyboard.press('Escape')`.
**DoD:** нет `role="dialog"` на div без нативного dialog (кроме fallback); фокус не уходит в фон; no double-open.

### WP3 — Motion и View Transitions

**Результат:** переходы между экранами/чатами/карточками выглядят как приложение, при этом нет полного сброса DOM и фокуса.

**Задачи:**
1. Исправить `openScreen()`:
   - один финальный `render()` после `loadCurrent()` (или `render()` + skeleton, затем patch, но не два полных re-render);
   - сохранить `composer`/scroll/focus через `element` или state;
   - `loadCurrent` в `Promise` с timeout-предсказуемым состоянием.
2. `src/ui/view-transition.ts`:
```ts
export async function withViewTransition(update: () => void | Promise<void>, scope?: Element): Promise<void> {
  const doc = document as Document & { startViewTransition?: (cb: () => void | Promise<void>) => { finished: Promise<void> } };
  const target = scope as Element & { startViewTransition?: (cb: () => void | Promise<void>) => { finished: Promise<void> } };
  const start = target?.startViewTransition?.bind(target) ?? doc.startViewTransition?.bind(doc);
  if (!start || matchMedia("(prefers-reduced-motion: reduce)").matches) { await update(); return; }
  await start(update).finished;
}
```
3. Назначать `view-transition-name` для persistent shell (sidebar/header/composer), списка чатов и активной карточки; не назначать на десятки сообщений одновременно (риск конфликта имён) — только на выделенные `data-vt-id`.
4. Переходы: `openScreen`, открытие чата, смена room/thread, открытие widget/artifact, переключение theme.
5. Элемент-scoped transitions для `chat list item → chat header`, `widget card → widget detail` (`element.startViewTransition` если есть; иначе document-level).
6. `linear()` токены: `--ease-spring: linear(...)`, `--ease-out-soft`; длительности 120/180/240ms; всё под `prefers-reduced-motion`.
7. Scroll: `content-visibility: auto` + `contain-intrinsic-size` для длинных списков; `scroll-state(scrolled: bottom)` для hide/show composer shadow/header; `scroll-target-group` для настроек/control center tabs; `scrollIntoView({container:"nearest"})` для якорей.
8. `moveBefore()` для переноса voice-orb/composer между панелями без потери состояния, если поддержан.

**Файлы:** `src/app.ts`, `src/screens/thread.ts`, `src/screens/rooms.ts`, `src/screens/control.ts`, `src/screens/widgets`, `src/ui/view-transition.ts`, `src/styles/components.css`, `src/styles/legacy.css`.
**Тесты:** e2e: переход chat→rooms→chat сохраняет draft; view transition не вызывает duplicate screen; reduced-motion test; scroll to bottom; no console errors; INP smoke.
**DoD:** нет двойного render; фокус/ввод не теряется; анимация не блокирует взаимодействие; fallback работает без `startViewTransition`.

### WP4 — Theme, typography, form controls (Tailwind + modern CSS)

**Результат:** системные предпочтения и типографика работают без ручных фиксов.

**Задачи:**
1. `color-scheme: light dark` + синхронизация `body.dark` с `prefers-color-scheme` (если пользователь не выбрал вручную); `src/ui/theme.ts`.
2. `contrast-color()` fallback: для primary/destructive badges использовать `color: contrast-color(var(--primary))` где поддержано, иначе текущие токены.
3. `text-wrap: balance` для заголовков, `text-wrap: pretty` для сообщений; `text-box-trim` для компактных заголовков/чипов; `<meta name="text-scale" value="scale">` в `index.html` после проверки на iOS/Chrome.
4. `field-sizing: content` для `textarea#composer-input` и inline-полей; JS fallback autoGrowComposer сохранить.
5. `scrollbar-gutter: stable` на root/desktop; scrollbar-aware `100vw` не использовать вручную.
6. `prefers-reduced-transparency`, `prefers-contrast`, `prefers-reduced-motion` — utility/override-классы.
7. Перевести новые экраны (`control.ts`, `more.ts`) на `ui-*`/Tailwind, legacy CSS оставить нетронутым до отдельных задач.

**Файлы:** `index.html`, `src/ui/theme.ts`, `src/styles/tokens.css`, `src/styles/components.css`, `src/app.ts`, `src/screens/control.ts`, `src/screens/thread.ts`.
**Тесты:** visual/e2e: dark/light system override; composer auto-grow; no overflow with text-scale; contrast check; Playwright emulate `colorScheme`.
**DoD:** theme не мигает при загрузке; все интерактивные элементы читаемы в light/dark; reduced-motion отключает transitions.

### WP5 — PWA manifest, install/update, shortcuts, share/file/protocol handlers

**Результат:** PWA устанавливается как приложение, обновляется управляемо, принимает share links/файлы и открывает нужный экран.

**Задачи:**
1. `public/manifest.webmanifest`:
```json
{
  "id": "./?app=griha",
  "name": "Гриша-Секретарь",
  "short_name": "Гриша",
  "start_url": "./",
  "scope": "./",
  "display": "standalone",
  "display_override": ["window-controls-overlay", "standalone", "minimal-ui"],
  "launch_handler": { "client_mode": "focus-existing" },
  "shortcuts": [
    { "name": "Новый чат", "url": "./?shortcut=chat", "icons": [{ "src": "icons/icon-192.png", "sizes": "192x192" }] },
    { "name": "Живой голос", "url": "./?shortcut=voice" },
    { "name": "Задачи", "url": "./?shortcut=tasks" },
    { "name": "Подтверждения", "url": "./?shortcut=approvals" }
  ],
  "share_target": {
    "action": "./?share=1",
    "method": "GET",
    "params": { "title": "title", "text": "text", "url": "url" }
  },
  "icons": [
    { "src": "icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any maskable" },
    { "src": "icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any maskable" }
  ],
  "screenshots": [
    { "src": "screenshots/pwa-narrow.png", "sizes": "1080x1920", "type": "image/png", "form_factor": "narrow" },
    { "src": "screenshots/pwa-wide.png", "sizes": "1920x1080", "type": "image/png", "form_factor": "wide" }
  ],
  "categories": ["productivity", "assistant"]
}
```
2. `src/pwa/install.ts`: `beforeinstallprompt` → state + кнопка Install в More/Settings; `appinstalled`; `display-mode: standalone` detection; в iOS показать инструкцию «Поделиться → На экран Домой».
3. `src/pwa/update.ts`: SW update flow — `waiting` worker, toast «Доступна новая версия» с кнопкой «Обновить», отправка `SKIP_WAITING`, `controllerchange` → reload; **не** вызывать `skipWaiting` безусловно в install.
4. `src/pwa/share-target.ts`: разбор `title/text/url`; положить в черновик нового чата или открыть поиск/заметку; не отправлять автоматически без подтверждения.
5. `src/pwa/launch.ts`: `window.launchQueue?.setConsumer` для `files` (если добавим `file_handlers`) и shortcut params; при `?shortcut=voice` открыть голос, `?shortcut=approvals` — approvals.
6. `public/sw.js`: версия кэша (bump после сборки), precache Tailwind CSS и новые модули; Navigation Preload; static routing API где поддерживается; **не** кэшировать `/api/`; offline fallback только для shell.
7. `file_handlers`/`protocol_handlers` — только после проверки поддержки; добавлять с `launchQueue` fallback и без auto-execute.

**Файлы:** `public/manifest.webmanifest`, `public/sw.js`, `src/pwa/install.ts`, `src/pwa/update.ts`, `src/pwa/share-target.ts`, `src/pwa/launch.ts`, `src/app.ts`, `src/events/admin.ts`, `src/screens/more.ts`, `src/screens/settings.ts`, `public/screenshots/*`.
**Тесты:** manifest JSON schema test; e2e install prompt mocked (Chromium); SW update flow; share URL params; shortcut launch; offline shell; cache cleanup; `page.goto("/?shortcut=tasks")`.
**DoD:** Chrome installability, no stale SW loop; offline shell; share target не теряет данные; пользователь видит update prompt.

### WP6 — Chat/agent UX: hybrid palette, composer, streaming

**Результат:** чат ощущается как рабочее место с агентом, а не как форма.

**Задачи:**
1. **Hybrid `⌘K` palette** (`src/ui/command-palette.ts`):
   - единый registry команд: navigate/action/recent/AI;
   - `Ctrl/Cmd+K` открывает popover/dialog;
   - режимы `navigate` и `ask` (если запрос не команда — отправить в новый/текущий чат);
   - поиск по текущим `data-action`/screens, recent chats, tasks/memory;
   - accessible combobox/listbox, keyboard ↑↓/Enter/Esc; recent commands в localStorage.
2. **Composer** (`src/screens/thread.ts`, `src/events/input.ts`, `src/app.ts`):
   - context chips: активный чат, память, вложение; `@`-mentions (минимально: чат/заметка/файл);
   - `+` tools/connectors menu (popover), mode chips `Chat/Agent/Plan` (переиспользовать `dialogueMode`), model picker/effort/cost meter (из существующих provider/usage settings);
   - prompt starters в пустом чате и follow-up chips после ответа;
   - steer/queue toggle, stop/interrupt во время streaming;
   - `field-sizing: content` + autoGrow fallback; paste/drag-drop файлов; voice-кнопка.
3. **Streaming renderer**:
   - не делать `innerHTML` всего чата на каждый `message.delta`; обновлять только текущее assistant-сообщение (`patchAssistantMessage`), батчить раз в animation frame/50–100ms;
   - incremental markdown/safe text; не парсить опасный HTML; code blocks/links/esc.
   - collapsible action log/tool calls (из `turn.events`/traces): строки «Прочитал 7 файлов», «Запустил tool»; expandable detail.
   - live plan checklist для Plan/Act и goals (существующие `/plans`, `/goals`).
   - citations/chips: память/URL/файл → side panel; при отсутствии Custom Highlights — `<mark>`.
4. **Message actions**: copy, share (Web Share/Clipboard), retry/regenerate (existing send/turn API), branch from message (создать новый conversation с контекстом — если API поддерживает; иначе скрыть и не показывать fake).
5. **View transitions** для перехода message → fullscreen/artifact; scroll-to-bottom кнопка + `scroll-state`.

**Файлы:** `src/ui/command-palette.ts`, `src/screens/thread.ts`, `src/screens/search.ts`, `src/events/input.ts`, `src/events/admin.ts`, `src/events/workspace.ts`, `src/app.ts`, `src/state.ts`, `src/types.ts`, `src/styles/components.css`.
**Тесты:** unit renderer для composer/chips/actions; e2e: ⌘K navigate/ask, composer attach, streaming no full re-render (проверить input focus/draft), follow-ups, stop, message actions; existing thread tests.
**DoD:** пользователь может выполнить основной сценарий без мыши; streaming не теряет ввод; нет XSS; mobile composer не перекрыт.

### WP7 — Approvals, artifacts, checkpoints, agent inbox

**Результат:** действия агента прозрачны и управляемы; можно одобрить один раз / на чат, посмотреть diff, откатить, вернуться к фоновой задаче.

**Backend (сначала):**
- `app_approvals`: scope (`once|conversation|automation`), `scope_id`, `approval_grants` table; `createApproval`/`decideApproval`/worker grant check; миграция `migration.ui_approval_scopes_v1`; audit.
- `/api/app/jobs` и `/api/app/sync/runs`: проверить поля для inbox (status, title, progress, conversationId); при необходимости additive поля.
- `/api/app/approvals/:id` response: toolName/risk/argsRedacted/actionHash/expiresAt + scope; не раскрывать секреты.

**Frontend:**
1. Approval card: risk badge, tool/action summary, redacted args, guardian reason, buttons `Одобрить`, `Отклонить`, `Разрешить в этом чате`, `Разрешить для автоматизации` (только если backend вернул scope); expiry countdown.
2. Diff review: `keep/undo/apply` per hunk для файловых изменений (использовать checkpoint/diff API; если diff не приходит — не показывать fake).
3. Checkpoints timeline: список checkpoint'ов, diff, restore (reuse `/workspaces/:id/checkpoints`); show safety checkpoint.
4. Action receipts: после tool action показывать краткий receipt (что изменено, где, можно ли откатить) — из `tool.finished`/audit.
5. Artifact pane: widgets/plans/checkpoints/code artifacts with versions; `Share`/`Export`; convert existing widgets detail in `screens/providers.ts`/`screens/thread.ts` to reusable `src/ui/artifacts.ts`.
6. Agent inbox: `/jobs` + active background runs in `screens/ops.ts`/new `screens/inbox.ts`; tabs `Needs input / Working / Completed`; click → conversation/approval; push notification options.
7. Live plan checklist: plan steps + statuses from `/plans`; reuse `Plan`/`Goal` cards in `control.ts`.

**Файлы:** backend store/routes/worker; `src/screens/ops.ts`, `src/screens/control.ts`, `src/screens/thread.ts`, `src/ui/overlay.ts`, `src/types.ts`, `src/state.ts`, `screens/traces.ts` (diff/checkpoint UI).
**Тесты:** backend tests for scope/grant/approve transitions; e2e: approve once/chat, expired approval, diff keep/undo, checkpoint restore, inbox tabs, no fake controls.
**DoD:** approval scope реально меняет поведение; после approve turn resumes; никакие секреты не попадают в DOM/уведомления.

### WP8 — Memory & voice UX

**Результат:** память управляема и объяснима; живой голос выглядит и ощущается как современный assistant.

**Memory:**
1. `screens/memory.ts`: provenance (source conversation/message/url/date), kind chips, confidence/importance, edit/delete, «Почему это здесь?», search; `MemoryItem` расширить в `types.ts` только реальными полями API.
2. Citations: Custom Highlights API (`CSS.highlights`) для подсветки цитат/совпадений, fallback `<mark>`; не менять DOM без необходимости.
3. Empty state и suggested memory actions.

**Voice:**
1. Fullscreen/sheet voice mode: orb/level visualizer на canvas/WebAudio (RMS из существующего worklet), live transcript, state (`connecting/listening/thinking/speaking/reconnecting/error`), большая Stop/Interrupt кнопка, duplex toggle.
2. `Wake Lock` на время live voice; `Media Session` metadata/actions для TTS (play/pause/stop); `document.visibilitychange` cleanup.
3. `visualViewport`/safe-area для mobile; `prefers-reduced-motion` — статичный индикатор.
4. Использовать существующий `LiveVoiceSession`/WebRTC DataChannel/WS; не менять протокол без необходимости.

**Файлы:** `src/screens/memory.ts`, `src/screens/thread.ts`, `src/app.ts`, `src/voice/*`, `src/types.ts`, `src/styles/components.css`, `public/live-pcm-worklet.js` (если нужна метрика уровня).
**Тесты:** unit memory rendering; e2e voice mock: open orb, transcript, interrupt, Wake Lock stub, Media Session stub; memory edit/delete; citations highlight.
**DoD:** memory explainable and editable; voice UI has clear state/interrupt; no audio leaks; reduced-motion fallback.

### WP9 — Background/PWA engagement + passkeys (Phase 3)

**Результат:** приложение возвращает пользователя к важным событиям; вход/подтверждение безопаснее.

**Задачи:**
1. **Push**: permission flow только по явному действию; localStorage/регистрация; `push_subscriptions` endpoint; SW `push`/`notificationclick`; actions для approval; tag/dedupe; deep-link URL.
2. **Badging**: `navigator.setAppBadge`/`clearAppBadge` для unread approvals/messages; очистка при открытии.
3. **Background Sync/Periodic Sync**: outbox flush, digest/reminders update; feature-detect, no infinite retry; cooldown; respect `GRIHA_PWA_PERIODIC_SYNC=0` если нужен kill switch.
4. **Passkeys/WebAuthn (optional but plan-ready)**: backend `@simplewebauthn/server` register/login/step-up; client `@simplewebauthn/browser`; Immediate UI mode; fallback на pairing/session; never store private keys.
5. **Share/Clipboard/File System**: Web Share out, ClipboardItem rich copy, File System Access export/import (desktop), Voice/Screen Wake Lock already in WP8.

**Файлы:** `src/pwa/push.ts`, `src/pwa/sync.ts`, `src/pwa/badges.ts`, `src/pwa/lifecycle.ts`, `public/sw.js`, API `routes/app/push.ts`, `routes/app/auth.ts`, `packages/secretary-data/src/store.ts`.
**Тесты:** push permission mocked; SW notificationclick; badge; offline outbox sync; passkey happy/error path; no secrets in push payload.
**DoD:** notifications работают only after opt-in; badge clears; sync retries safe.

### WP10 — Performance/quality budgets

**Результат:** UI быстрый на мобильных, а не только «красивый».

**Задачи:**
1. Замерить baseline: INP/LCP/CLS на chat, rooms, tasks, control center, voice (Chrome mobile emulation 4x CPU, Slow 4G).
2. Уменьшить DOM churn: incremental chat renderer, batching, `requestAnimationFrame`, `content-visibility`, `contain`, worker для тяжёлого markdown/diff/толстых списков (если нужно).
3. Asset budgets: CSS < 100KB gzip? JS main bundle контролировать; никаких новых runtime deps без обоснования; SVG icons inline, no icon font.
4. `fetchpriority="high"` для LCP (chat shell), `preload` critical CSS/JS, defer некритичных модулей; Speculation Rules только для статических landing/login (не для API).
5. Web Vitals reporter (PerformanceObserver) в dev/telemetry: INP, LCP, CLS; не отправлять персональные данные; aggregate only.
6. Navigation API/Soft Navigations — использовать, только если поддержано и не ломает fallback.

**Файлы:** `src/app.ts`, `src/screens/thread.ts`, `src/styles/*`, `public/sw.js`, `src/pwa/perf.ts`, `e2e/perf.spec.ts`.
**Тесты:** Lighthouse/Playwright Web Vitals; no main-thread long task >200ms in core flow; CSS/JS size budget; no console errors.
**DoD:** INP p75 < 200ms в воспроизводимом сценарии; CLS < 0.1; LCP < 2.5s (mobile lab); budget не хуже baseline.

### WP11 — AI/experimental (Phase 4, opt-in)

**Результат:** полезные AI-ускорения без зависимости от Chrome-only APIs.

**Задачи:**
1. Built-in AI feature detection: `'Summarizer' in self`, `'Translator' in self`, `'LanguageDetector' in self`, Prompt API if available. Использовать:
   - summary длинного чата/документа локально;
   - translate сообщения/вложения;
   - language detection для авто-перевода;
   - draft/rewrite quick replies (только с согласием; не отправлять автоматически).
2. Fallback: если API нет/нет модели — кнопки скрыты или серверный путь, никогда не ломать чат.
3. WebMCP (Phase 4, только после approval scopes): зарегистрировать ограниченные tools (`search_chat`, `create_task`, `draft_message`) с consent/allowlist и показом каждого вызова; не давать write-инструменты по умолчанию.
4. Не внедрять HTML-in-Canvas/WebGPU/WebTransport в основной UX; оставить как отдельные experiments за feature flag.

**Файлы:** `src/ui/builtin-ai.ts`, `src/ui/webmcp.ts`, `src/types.ts`, `src/screens/settings.ts`, `src/screens/thread.ts`.
**Тесты:** mock feature detection, fallback, no network leaks; manual Chrome/Edge/Safari check.
**DoD:** core functionality never depends on built-in AI; user controls consent; data не уходит третьим лицам без явного действия.

---

## 5. Организация выполнения

### 5.1. Роли и зоны ответственности
- **Product owner (ты):** утверждаешь визуальное направление, приоритеты и accept/rollback решения.
- **Integration owner (я/агент):** единственный, кто меняет общие файлы `app.ts`, `state.ts`, `types.ts`, `styles.css`, `public/sw.js`, `manifest.webmanifest`, `package.json`; ревьюит изменения перед коммитом.
- **Module owner:** каждый WP ведёт отдельный набор экранов/модулей; не редактирует общие файлы без integration owner.
- **Reviewer/QA:** проверяет a11y, мобильные viewport, fallback, e2e и размеры.

### 5.2. Ветки и коммиты
- Один WP = одна ветка/один логический коммит: `feat/ui-2026-wp0-foundation`, `feat/ui-2026-wp1-shell` и т.д.
- Не смешивать несколько WP в одном коммите; рефакторинг legacy CSS — отдельными коммитами.
- Перед коммитом: `npm run build -w @griha/secretary`, `npm run typecheck -w @griha/secretary`, `npm test -w @griha/secretary`, `npm run lint`; для затрагивающих API — `npm test -w @griha/api`.
- Сообщение коммита: `feat(ui): ...` / `fix(ui): ...`, в теле — какой WP и какие acceptance пройдены.

### 5.3. Зависимости и порядок
```text
WP0 Foundation
 ├─ WP1 Mobile shell
 ├─ WP2 Overlays
 ├─ WP3 Motion/View Transitions
 └─ WP4 Theme/Typography
       ├─ WP5 PWA install/share/update
       ├─ WP6 Chat/agent UX
       └─ WP7 Approvals/artifacts/inbox
             ├─ WP8 Memory/Voice
             ├─ WP9 Background/Push/Passkeys
             └─ WP10 Performance
                   └─ WP11 Built-in AI/WebMCP opt-in
```
WP10 можно начинать параллельно после WP3/WP6, но финальные бюджеты — после WP8/WP9.

### 5.4. Волны релиза
- **Wave 1 (сначала):** WP0 → WP1 → WP2 → WP3 → WP4. Даёт немедленный UX-скачок без backend-изменений.
- **Wave 2:** WP5 → WP6 → WP7 → WP10 (базовые метрики). Даёт установимое PWA и полноценный agent UX.
- **Wave 3:** WP8 → WP9 → WP10 (доводка), затем WP11 только по отдельному решению.
- После каждой волны: production build, e2e, Lighthouse, ручной pass на 360/390/1280.

### 5.5. Definition of Done (для каждого WP)
- Все пользовательские сценарии WP работают на desktop и mobile 360×800/390×844.
- Нет горизонтального overflow, нет перекрытия fixed bars, composer доступен при открытой клавиатуре.
- Keyboard-only сценарий проходит; focus return; ESC/light dismiss; aria-labels/roles проверены.
- `prefers-reduced-motion`, `prefers-reduced-transparency`, dark/light проверены.
- Feature detection/fallback для всех новых browser APIs.
- Unit-тесты renderer-логики + e2e happy/edge; существующие 19 PWA tests и API tests зелёные.
- Бандл/CSS не превышает бюджет; нет новых утечек/ошибок в консоли.
- Обновлена документация (`README`/`docs`), если меняется пользовательский сценарий.

---

## 6. Тестирование и приёмка

### 6.1. Обязательные команды
```bash
npm run build -w @griha/secretary
npm run typecheck -w @griha/secretary
npm test -w @griha/secretary
npm run lint
npx playwright test e2e/secretary.spec.ts
# при изменениях backend:
npm test -w @griha/api
npm run typecheck
```

### 6.2. Новые e2e-сценарии
- `e2e/pwa-ui.spec.ts`: install/update prompt, offline shell, share target URL, shortcut URL.
- `e2e/pwa-mobile.spec.ts`: 360×800 и 390×844, safe-area simulation, keyboard/visualViewport, bottom sheet, touch targets.
- `e2e/chat-agent.spec.ts`: ⌘K, context chips, streaming focus/draft preservation, stop/steer, citations/follow-ups.
- `e2e/approvals-artifacts.spec.ts`: approve once/chat, checkpoint restore, diff keep/undo, inbox.
- `e2e/voice-memory.spec.ts`: voice orb/transcript/interrupt, Wake Lock/Media Session stubs, memory edit/delete.
- `e2e/a11y.spec.ts`: keyboard traversal, focus trap/return, labels, contrast.

### 6.3. Метрики приёмки
- PWA installable (Chrome/Android), manifest valid, SW update controlled.
- Mobile lab: LCP < 2.5s, CLS < 0.1, INP p75 < 200ms на chat/control center.
- No horizontal overflow at 360×800/390×844; primary hit target ≥44×44 CSS px.
- Lighthouse Accessibility ≥ 95 (или ручной WCAG 2.2 AA чек при отсутствии CI).
- Full `@griha/secretary` tests + API tests + lint + doc-check зелёные.
- Offline: shell открывается, outbox сохраняется и синхронизируется после reconnect.

---

## 7. Риски и rollback

| Риск | Митигация |
|---|---|
| Tailwind utilities конфликтуют с legacy CSS | CSS layers + постепенная миграция; не удалять legacy до замены; visual e2e |
| View Transitions ломают фокус/скролл | `withViewTransition` + fallback; сохранять состояние composer/scroll; e2e |
| `body.dark` + Tailwind `dark:` конфликт | один semantic token слой + `@custom-variant dark`; проверить system/user theme |
| SW обновление оставит старый cached JS | controlled update + bump cache; e2e offline/update; rollback через удаление cache |
| Мобильные fixed bars ломаются из-за transform | fixed bars монтировать у body; не использовать transform на ancestors; mobile e2e |
| Backend approval scope меняет права | additive migration; feature flag `GRIHA_APPROVAL_SCOPES=1` на rollout; default `once`; тесты на deny/expired |
| Browser-only API ломает Safari/Firefox | feature detection + `@supports`, Baseline target; fallback на legacy |
| Пользовательские данные в push/уведомлениях | только минимальные title/body/id; никаких секретов и полного prompt |
| «Фичи ради фичи» раздувают UI | каждая WP должна закрывать сценарий из §1.3; фичи без backend/пользы не попадают в релиз |

Rollback:
- Каждая волна — отдельный релиз; при проблеме откат на previous commit через существующий deploy-процесс (не в этом плане).
- Backend migrations additive; approval scope включается флагом; SW cache версионируется; Tailwind changes не ломают старую разметку, пока legacy CSS на месте.
- Новые UI-модули можно отключать через feature detection/локальный флаг, не удаляя данные.

---

## 8. Что сознательно откладываем
- Полный редизайн всех 829 строк legacy CSS в Tailwind за один проход — только по экранам в рамках WP.
- Полноценный native/ Capacitor/WebRTC Opus media-track — отдельный трек, не UI-план.
- HTML-in-Canvas / WebGPU / WebTransport / two-phase transitions / `text-fit` / `border-shape` / `shape()` / `overscrollcontainer` — experiments, не MVP.
- WebMCP в основном UI — после approval scopes и consent UI.
- Built-in AI как основной provider — только локальный помощник с fallback.
- Background Fetch больших файлов — если появится реальный сценарий.

---

## 9. Чек-лист старта
- [ ] Закоммитить текущий Tailwind-пилот (WP0) и проверить текущие тесты.
- [ ] Разнести CSS на слои и зафиксировать UI primitives.
- [ ] WP1 mobile shell + WP2 overlays.
- [ ] WP3 View Transitions (сначала `openScreen`/chat, потом cards).
- [ ] WP4 theme/typography/field-sizing.
- [ ] WP5 manifest/install/update/SW.
- [ ] WP6 hybrid ⌘K/composer/streaming.
- [ ] WP7 approvals scopes/diff/checkpoints/inbox (backend + frontend).
- [ ] WP8 memory/voice UI.
- [ ] WP9 push/passkeys/background.
- [ ] WP10 performance budgets.
- [ ] WP11 built-in AI/WebMCP только по отдельному решению.
- [ ] Финальный e2e/a11y/Lighthouse и обновление README/docs.

**Итог:** план даёт понятную последовательность без расползания: сначала Tailwind-фундамент и мобильный shell, затем нативные overlays/transitions/темы, затем PWA-интеграция и agent UX, затем фоновые функции и производительность. Каждый этап можно independently принять, откатить и проверить.
