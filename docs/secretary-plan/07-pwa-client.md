# 07. PWA «Гриша-Секретарь» (React + Vite)

## 1. Цель
Устанавливаемое на телефон/десктоп веб-приложение: чат с агентом, голосовой ввод (push-to-talk), задачи/напоминания, память, настройки провайдера (BYOK), approvals, push-уведомления. Установка на Home Screen, offline-оболочка, быстрый старт.

## 2. Текущее состояние и переиспользование
- `apps/mini-app` — существующий vanilla TS SPA в стиле shadcn/ui (base-nova neutral), без React и без manifest/SW; используется как Пульт и виджет-рендерер.
- Полезно переиспользовать: CSS-токены shadcn, компоненты карточек/кнопок/диалогов/тостов, API-клиентские паттерны, widget-рендерер (как отдельный модуль/iframe/маршрут).
- `apps/api` отдаёт статику `/mini`, `/pwa`; Caddy может раздавать `/app/` из `apps/secretary/dist`.

## 3. Технологии и библиотеки
- **React 19** (уже в зависимостях agent, но для нового app явно в `apps/secretary/package.json`), **Vite 7**, TypeScript strict.
- **React Router 7** (hash или history; для Telegram WebView/подпути — `basename` из env).
- **Tailwind CSS v4 + shadcn/ui** (radix-ui компоненты, `class-variance-authority`, `clsx`, `tailwind-merge`, `lucide-react`) — чтобы получить shadcn-облик из коробки; стили можно взять из mini-app токенов.
- **TanStack Query** — серверное состояние/кэш/retry; **Zustand** — локальный UI-стейт (только небольшой).
- **SSE**: `EventSource` (cookie) или `fetch` + `ReadableStream` для POST/headers; парсер событий.
- **PWA**: `vite-plugin-pwa` + Workbox (precache shell, runtime cache для статики; не кэшировать API-ответы с PII).
- **Голос**: `MediaRecorder` (audio/webm;codecs=opus), Web Audio API; запись по push-to-talk; отображение waveform опционально.
- **Push**: Service Worker `push` + `notificationclick`; `web-push` на сервере; VAPID public key в `/api/app/push/vapid-public-key`.
- **IndexedDB** (`idb`) — черновики/кэш последних сообщений/настройки UI (не секреты); **localStorage** только тема/язык.
- **Тесты**: Vitest + React Testing Library + MSW (mock API); Playwright/Chrome CDP для E2E (наличие Chrome на CI).

## 4. Структура `apps/secretary`
```text
apps/secretary/
  package.json
  vite.config.ts
  tsconfig.json
  index.html
  public/
    manifest.webmanifest
    icons/icon-192.png, icon-512.png, maskable-512.png
    offline.html
  src/
    main.tsx
    app.tsx                 # Router + providers + auth guard
    routes/
      chat.tsx
      voice.tsx             # или голос встроен в чат
      tasks.tsx
      memory.tsx
      providers.tsx
      approvals.tsx
      settings.tsx
      pair.tsx              # ввод pairing-кода
      login.tsx
    components/
      chat/MessageList.tsx, Composer.tsx, TurnStatus.tsx, ToolCallCard.tsx, ApprovalCard.tsx
      voice/PushToTalkButton.tsx, VoicePlayer.tsx
      layout/AppShell.tsx, BottomNav.tsx, TopBar.tsx
      ui/*                  # shadcn components
    lib/
      api.ts                # fetch wrapper (cookie, JSON, error)
      sse.ts                # turn stream, reconnect afterSeq
      voice.ts              # recorder, upload, playback
      auth.ts               # session store / me / logout
      push.ts               # subscribe/unsubscribe
      query.ts              # TanStack Query client
    stores/ui.ts
    styles.css
    sw.ts                   # custom service worker (vite-plugin-pwa injectManifest)
  scripts/copy-assets? (не нужен, Vite собирает)
```

## 5. Экраны и UX

### 5.1. Pairing / Login
- Первый запуск: экран «Войти через Telegram» с кодом; пользователь шлёт `/app` боту, вводит код; `POST /api/app/auth/pair/claim`; после успеха — чат.
- Если уже есть cookie-сессия: `GET /api/app/me` → чат.
- Ошибки: код истёк/неверный/нет доступа — понятный текст, повтор.

### 5.2. Чат
- Лента сообщений (user/assistant), Markdown-рендер через безопасный `react-markdown` (без raw HTML) или собственный; подсветка кода опционально.
- Composer: textarea autosize, кнопка Send, кнопка микрофона (push-to-talk), вложения (файлы/фото).
- Стриминг: при отправке оптимистично добавляем user-message; создаём turn; подписываемся на SSE; рендерим дельты в текущее assistant-сообщение; показываем статусы tool/approval.
- Кнопка Stop → cancel turn.
- История: список conversations (sidebar/меню), новый чат, переименование/удаление (soft-delete позже).
- Ошибки сети: «Повторить» (новый turn с тем же текстом), offline-баннер.

### 5.3. Голос
- Push-to-talk: удерживание/тап (mobile: tap start / tap stop; desktop: hold Space? или кнопка).
- Индикация записи (таймер, уровень), отмена, отправка.
- После загрузки: показываем текст распознавания (можно отредактировать), затем запускаем turn; ответ можно озвучить (кнопка speaker) через TTS.
- Fallback: если MediaRecorder недоступен — скрыть кнопку/показать ошибку.
- Не запрашивать микрофон без действия пользователя; явное разрешение.

### 5.4. Задачи/напоминания
- Список задач (open/done), due date, channel, создать/закрыть.
- Напоминания: список, ближайшие, snooze/delete.
- Создание через чат («напомни...») и вручную.

### 5.5. Память
- Просмотр фактов/предпочтений, поиск, удалить/отключить; пометка источника (из какого чата).
- Уважать приватность: показывать только свои данные.

### 5.6. Провайдеры (BYOK)
- Список конфигов, добавить/изменить/удалить, `Test connection`, выбор моделей по ролям (`fast/main/reasoning/vision`), переключатель active.
- Форма: provider kind, baseUrl (для openai_compatible/ollama), model IDs, apiKey (password, после сохранения показывается «сохранён ••••last4»).
- Никаких ключей в localStorage/URL.

### 5.7. Approvals и уведомления
- Входящие approvals с описанием действия/аргументов, Approve/Deny; после решения — SSE/обновление.
- Настройки push: включить/выключить по типам (ответы, напоминания, approvals), quiet hours.

### 5.8. Настройки
- Профиль (имя), тема (light/dark/system), язык, часовой пояс, голос TTS, управление сессиями/выход.

## 6. PWA и service worker
- `manifest.webmanifest`: name, short_name «Гриша», display `standalone`, theme/background, icons 192/512/maskable, start_url `/app/`, scope `/app/`.
- Service worker (injectManifest):
  - precache app shell (JS/CSS/HTML/icons/offline.html);
  - navigation fallback на `/app/index.html` (offline.html при отсутствии сети);
  - не кэшировать `/api/*` с приватными данными (только network-only; опционально stale-while-revalidate для `/api/app/meta`);
  - `push` event: показать notification (title/body/url/tag), `notificationclick` → открыть/фокус на `/app/...`;
  - `pushsubscriptionchange` → переподписаться и отправить на сервер.
- Установка: `beforeinstallprompt` (Android/desktop), инструкция для iOS (Safari → «На экран Домой»).
- Обновления: `skipWaiting` + `clientsClaim` с аккуратным уведомлением «Доступно обновление» (не терять введённый текст).

## 7. Auth и безопасность на клиенте
- Cookie HttpOnly: JS не имеет доступа к токену; `credentials: "include"` в fetch.
- После 401 — редирект на pairing/login; не зацикливать.
- CSRF: сервер проверяет Origin; клиент не хранит CSRF-секрет (если понадобится — double-submit).
- XSS: не использовать `dangerouslySetInnerHTML` для ответов модели; markdown рендерить безопасно; ссылки `target=_blank rel=noopener`.
- CSP в Caddy/HTML: `default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self';` (учесть inline стили Vite/Tailwind - лучше nonce/hash или отключить inline).
- Никаких провайдерских ключей в клиентском state/логах; телеметрия без PII.

## 8. Оптимизация
- Code splitting по маршрутам (lazy), tree-shaking; бюджет начального JS < 250 КБ gzip.
- Кэш TanStack Query: `staleTime` для meta/tasks, инвалидация после mutations; не держать вечные подписки.
- SSE: один EventSource на активный turn; закрывать при unmount/новом turn; reconnect с `afterSeq` и backoff (1s,2s,4s...).
- Дельты: батчить рендер (requestAnimationFrame/16–50 мс), не перерисовывать список сообщений.
- Виртуализация длинной истории (react-window/virtuoso) при >100 сообщений.
- Аудио: запись в Opus (малый размер), останавливать MediaStream tracks после отправки; освобождать URL.createObjectURL.
- Service worker: не precache тяжёлых ассетов; иконки оптимизировать; HTTP cache immutable для hashed assets.
- Push: не отправлять дубли; tag/коллапс для напоминаний.

## 9. Тестирование
- Unit (Vitest + RTL): pairing form, composer, SSE reducer (deltas/reconnect/cancel), voice recorder state machine (mock MediaRecorder), provider form (apiKey never in state/log), push permission.
- MSW: mock `/api/app/*`; тесты чата (optimistic + stream), ошибок, 401.
- E2E (Playwright или Chrome CDP): pairing → чат → ответ (stub SSE) → голос (fake recorder) → tasks → provider add/test; viewport 390×844 без горизонтального скролла; installability (manifest/SW).
- Accessibility: клавиатура, aria-labels, контраст, focus trap в диалогах.
- Performance: Lighthouse PWA/Performance базовый прогон; размер бандла.

## 10. Критерии приёмки
- [ ] PWA устанавливается (manifest+SW), открывается offline-оболочка, есть push.
- [ ] Вход по pairing-коду, чат со стримингом, cancellable, история.
- [ ] Push-to-talk записывает/отправляет/воспроизводит ответ; есть fallback.
- [ ] BYOK-форма не хранит/не логирует API-ключи; test connection работает.
- [ ] Мобильная вёрстка 360–430px без горизонтального скролла.
- [ ] E2E и unit-тесты зелёные; существующий Пульт/mini-app не затронут.

## 11. Риски/краевые случаи
- iOS PWA: Web Push только после установки на Home Screen; MediaRecorder/кодек может отличаться — fallback.
- Telegram WebView: если PWA открывается внутри, cookie/SW могут вести себя иначе — документировать «открыть в браузере/установить».
- Долгие стримы: reconnect/буферизация; не терять текст при обрыве.
- Разные base path (`/app/` vs root): использовать `import.meta.env.BASE_URL` и `<base>`/Router basename.
