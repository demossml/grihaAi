# План внедрения T3-подобного диалогового окна в «Гриша-Секретарь» (PWA)

Рабочий план реализации к [PLAN-T3-MOBILE-COMPOSER.md](./PLAN-T3-MOBILE-COMPOSER.md).
Область: только mobile-web PWA `apps/secretary` (экран чата), без изменения API-контрактов.

## 1. Целевой результат

На телефоне экран чата должен визуально и по поведению повторять thread-экран T3 Code mobile:

- компактный AppBar сверху;
- прокручиваемая лента сообщений/действий агента по центру;
- composer, закреплённый внизу над safe-area/клавиатурой;
- кнопка записи голоса и кнопка отправки/остановки в правой части composer toolbar;
- поле ввода растёт вверх, не ломая ленту;
- стриминг обновляет только текущий ответ, не перерисовывая весь экран;
- на экране чата нет нижней tab-навигации T3-подобного thread.

## 2. Инвентаризация текущего кода

### `apps/secretary/src/app.ts`

Ключевые точки:

- `AppState` (`composerText`, `sending`, `turnId`, `streamingText`, `activity`, `recording`, `messages`, `conversations`, `conversationId`, `screen`).
- `renderShell()` — общий shell для всех экранов: topbar + `.content` + `.bottomnav`.
- `chatHtml()` — сейчас рендерит:
  - `select#conv-select` + `+ Чат`;
  - `#message-list`;
  - `.composer` с `mic`, `textarea#composer-input`, `send-message`/`cancel-turn`.
- `sendMessage()` — POST сообщения, очистка composer, запуск turn.
- `subscribeTurn()` — SSE `message.delta`, `tool.started`, `tool.finished`, `steer.consumed`, `done`; сейчас вызывает полный `render()` на событиях.
- `toggle-voice`, `setComposerText`, обработчики `click`, `input`, `keydown`.
- `render()` — полный re-render `app.innerHTML`, который нельзя вызывать на каждый токен стрима.

### `apps/secretary/src/styles.css`

- `.message-list`, `.msg`, `.msg.user`, `.msg.assistant`, `.msg-meta`, `.composer`, `.voice-btn`, `.conv-select`.
- `.mini-shell`/`.topbar`/`.content`/`.bottomnav`.
- Мобильные media queries `<=420px`, `<=350px`.
- Старый `.composer { position: sticky; bottom: 0 }` надо заменить на `.composer-dock` + `.composer-card`.

### `apps/secretary/public/sw.js`

- Shell cache `griha-secretary-v1`; при релизе поднять версию кэша.

## 3. Финальная DOM-структура

### 3.1 Thread-режим в `renderShell()`

```ts
if (state.screen === "chat") {
  app.innerHTML = `
    <div class="mini-shell thread-mode" id="app-shell">
      ${threadAppBarHtml()}
      <main id="thread-scroll" class="thread-scroll">
        <div id="message-list" class="message-list">${messageTimelineHtml()}</div>
      </main>
      <button class="scroll-bottom-btn" id="scroll-bottom" data-action="scroll-bottom" hidden aria-label="Вниз">↓</button>
      ${threadComposerHtml()}
      <div id="overlay"></div>
    </div>`;
  afterThreadRender();
  renderOverlay();
  return;
}
```

Остальные экраны (`tasks`, `memory`, `providers`, `widgets`, `approvals`, `jobs`, `more`, `settings`) продолжают использовать старый shell с `.bottomnav`.

### 3.2 AppBar

```html
<header class="thread-appbar">
  <button class="icon-btn" data-action="chat-back" aria-label="Назад">←</button>
  <div class="thread-title-wrap">
    <select id="conv-select" class="thread-conv-select" data-change="select-conversation">
      ...
    </select>
    <small class="thread-subtitle">Гриша · DeepSeek</small>
  </div>
  <button class="icon-btn" data-action="new-chat" aria-label="Новый чат">+</button>
  <button class="icon-btn" data-action="toggle-theme" aria-label="Тема">...</button>
</header>
```

`chat-back`: возвращает на `state.chatReturnScreen` (по умолчанию `"more"`), сохраняет состояние composer/диалога.
`new-chat`: сбрасывает `conversationId`, `messages`, `streamingText`, `turnId`, `sending`.

### 3.3 Лента

`messageTimelineHtml()`:

- `state.messages` → user справа (`.msg.user`), assistant слева (`.msg.assistant`);
- streaming bubble `#streaming-bubble` с `#streaming-text` и `#streaming-activity`;
- строки активности: `state.activity` / tool-события (`.thread-activity`);
- approvals (если есть) — компактные карточки в ленте;
- empty state: короткий текст + 2 примера.

### 3.4 Composer

```html
<div class="composer-dock" id="composer-dock">
  <form id="composer-form" class="composer-card">
    <textarea id="composer-input" rows="1" placeholder="Сообщение..." data-input="composer"></textarea>
    ${state.recording ? `<div class="recording-strip"><span class="dot"></span>Запись ${voiceTimerLabel()}…</div>` : ""}
    <div class="composer-toolbar">
      <div class="composer-left">
        <button class="tool-btn" data-action="attach" aria-label="Вложение" disabled>📎</button>
        <span class="composer-model" id="composer-model">Гриша · DeepSeek</span>
      </div>
      <div class="composer-right">
        <button class="record-btn ${state.recording ? "recording" : ""}" data-action="toggle-voice" aria-label="Голосовой ввод">${icon("mic")}</button>
        <button class="send-btn ${state.sending && state.turnId ? "stop" : ""}" id="send-btn" data-action="${state.sending && state.turnId ? "cancel-turn" : "send-message"}" aria-label="${state.sending && state.turnId ? "Остановить" : "Отправить"}" ${composerSendDisabled() ? "disabled" : ""}>${state.sending && state.turnId ? "■" : icon("send")}</button>
      </div>
    </div>
  </form>
</div>
```

Важно: не дублировать send/stop — это одна кнопка, меняющая `data-action` и класс.

## 4. Изменения в `apps/secretary/src/app.ts`

### 4.1 Новые поля `AppState`

```ts
chatReturnScreen: Screen;
chatPinnedToBottom: boolean;
voiceStartedAt: number | null;
voiceTimerLabel: string;
voiceRecognition: unknown | null;
voiceRecorder: MediaRecorder | null;
voiceStream: MediaStream | null;
```

### 4.2 Функции рендера

Добавить:

- `threadAppBarHtml(): string`
- `messageTimelineHtml(): string`
- `threadComposerHtml(): string`
- `afterThreadRender(): void` — фокус/высота textarea, подписка на `#thread-scroll`, восстановление позиции.
- `updateComposerDOM(): void` — точечно меняет `#send-btn` (disabled/action/класс/aria-label), recording strip, высоту textarea.
- `updateStreamingDOM(): void` — точечно меняет `#streaming-text`/`#streaming-activity`, не вызывая `render()`.

`chatHtml()` либо удалить, либо оставить только для старого режима; новый thread-режим использует три функции выше.

### 4.3 `renderShell()`

- для `screen === "chat"` — thread-разметка без `.bottomnav`;
- для `chat` фиксировать `chatReturnScreen` при входе (`nav`/`go` с другого экрана);
- `toggle-theme` из AppBar не должен сбрасывать composer.

### 4.4 Composer-логика

**Auto-grow:**

```ts
function autoGrowComposer(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  const max = 144; // ~6 строк
  const next = Math.min(el.scrollHeight, max);
  el.style.height = `${Math.max(42, next)}px`;
  el.style.overflowY = el.scrollHeight > max ? "auto" : "hidden";
}
```

**Send/Stop:**

- `composerSendDisabled()`: `composerText.trim().length === 0 || state.recording || state.loading`.
- `sendMessage()`:
  - guard `!text || state.sending || state.recording`;
  - сохранить текст в `const pending = text` до запроса;
  - очистить `state.composerText`, `streamingText`, `activity`;
  - `state.sending = true`; `updateComposerDOM()`; `scrollChatToBottom(true)`;
  - при ошибке вернуть `pending` в composer и показать toast;
  - после POST и запуска turn — `focusComposer()`.
- `cancel-turn` остаётся тем же, но теперь это состояние той же кнопки.

**Enter/IME:**

```ts
if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
  event.preventDefault();
  void sendMessage();
}
```

**Клавиатура/visualViewport:**

- в `afterThreadRender()` и на старте:
```ts
const vv = window.visualViewport;
if (vv) {
  const sync = () => document.documentElement.style.setProperty("--app-height", `${vv.height}px`);
  vv.addEventListener("resize", sync);
  vv.addEventListener("scroll", sync);
  sync();
}
```
- `.thread-mode { height: var(--app-height, 100dvh); }`
- при focus на composer — прокрутить `#thread-scroll` вниз.

### 4.5 Скролл ленты

- `isThreadPinnedToBottom()`: `scrollHeight - scrollTop - clientHeight < 48`.
- на `scroll` обновлять флаг и показывать/скрывать `#scroll-bottom`.
- `scrollChatToBottom(smooth = false)` — `scrollTo({ top: scrollHeight, behavior: smooth ? "smooth" : "auto" })`.
- в `subscribeTurn`:
  - `message.delta`: обновить `state.streamingText`, вызвать `updateStreamingDOM()`, если `chatPinnedToBottom` — `scrollChatToBottom(false)`;
  - `tool.started/finished`/`steer.consumed`: обновить `state.activity` и `#streaming-activity`;
  - `done`: `render()` только здесь, затем восстановить scroll-bottom;
  - если пользователь ушёл вверх — не дёргать scroll.

### 4.6 Голос

Состояния `idle → recording → transcribing → idle`:

- `toggle-voice`:
  - idle: если доступен `SpeechRecognition` — старт; иначе MediaRecorder + `getUserMedia({audio:true})`;
  - recording: остановить запись/распознавание; если медиа — загрузить blob в `/api/app/voice/transcribe`;
  - текст вставить в `state.composerText` (добавить пробел), `input.value = ...`, `autoGrowComposer`, фокус;
  - recording UI: таймер через `setInterval(1s)`, красный `.record-btn.recording`, `.recording-strip`;
  - во время записи send disabled; cancel voice не теряет набранный текст.
- `visibilitychange`/уход с экрана — остановить recorder/recognition и очистить таймер.
- ошибки STT/доступа к микрофону — toast, вернуть idle.

### 4.7 Сообщения/лента

- **User:** `align-self:flex-end`, max-width 85%, фон primary.
- **Assistant:** `align-self:stretch`, max-width 100%, без большого bubble-контура; streaming border/caret.
- **Activity/tool:** компактная строка 11-12px с иконкой инструмента; не ломает ширину.
- **Approvals:** карточка с кнопками в ленте.
- **Empty state:** заголовок + 2 chip-примера, по клику вставляют текст в composer.
- **Actions:** `speak` (TTS) и `copy` иконками в meta; без горизонтального переполнения.

## 5. CSS-план (`apps/secretary/src/styles.css`)

Добавить/заменить блок:

```css
.thread-mode {
  height: var(--app-height, 100dvh);
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.thread-appbar {
  flex: 0 0 auto;
  display: grid; grid-template-columns: 40px 1fr 40px 40px;
  align-items: center; gap: 6px;
  padding: calc(8px + env(safe-area-inset-top)) 10px 8px;
  border-bottom: 1px solid var(--border);
  background: var(--background);
}
.thread-scroll {
  flex: 1 1 auto; min-height: 0;
  overflow-y: auto; overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  padding: 10px 12px 16px;
}
.composer-dock {
  flex: 0 0 auto;
  padding: 8px 10px calc(8px + env(safe-area-inset-bottom));
  background: var(--background);
  border-top: 1px solid var(--border);
}
.composer-card {
  border: 1px solid var(--border);
  border-radius: 18px;
  background: var(--card);
  padding: 8px 10px;
  box-shadow: 0 2px 10px rgba(0,0,0,.06);
}
.composer-card textarea {
  width: 100%; min-height: 42px; max-height: 144px;
  border: 0; outline: 0; resize: none; background: transparent;
  padding: 4px 2px; line-height: 1.4; font: inherit;
}
.composer-toolbar { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 2px; }
.composer-right { display: flex; align-items: center; gap: 8px; }
.record-btn, .send-btn {
  width: 40px; height: 40px; min-width: 44px; min-height: 44px;
  border-radius: 50%; display: inline-flex; align-items: center; justify-content: center;
}
.send-btn { background: var(--primary); color: var(--primary-foreground); border: 0; }
.send-btn:disabled { opacity: .4; }
.send-btn.stop { background: var(--destructive); color: #fff; }
.record-btn.recording { background: var(--destructive); color: #fff; animation: pulse 1s infinite; }
.recording-strip { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--destructive); padding: 2px 2px 4px; }
.thread-activity { font-size: 11.5px; color: var(--muted-foreground); margin: 2px 0 8px 4px; }
.scroll-bottom-btn { position: absolute; right: 16px; bottom: calc(92px + env(safe-area-inset-bottom)); z-index: 20; width: 36px; height: 36px; border-radius: 50%; }
```

- Удалить/переопределить старый `.composer { position: sticky ... }`.
- `.msg.assistant { max-width: 100%; border-radius: 14px; }`.
- `.msg.user { max-width: 85%; align-self: flex-end; }`.
- `@media (max-width: 420px)` и `(max-width: 350px)`: компактные отступы, скрыть subtitle модели на 350px, сохранить 44px hit-area.
- `@media (prefers-reduced-motion: reduce)`: отключить pulse.

## 6. Порядок реализации (PR/коммиты)

1. **PR-1: Thread layout skeleton**
   - разметка thread-mode, AppBar, scroll, composer-dock;
   - скрытие `.bottomnav` в чате;
   - CSS safe-area/`100dvh`;
   - проверить остальные вкладки.

2. **PR-2: Composer behavior**
   - auto-grow textarea, disabled send, one-button send/stop;
   - Enter/Shift+Enter/IME;
   - visualViewport/`--app-height`, focus/scroll.
   - тесты и ручной smoke.

3. **PR-3: Streaming & timeline**
   - точечный `updateStreamingDOM`;
   - auto-scroll/pin/scroll-bottom;
   - activity/tool/approval строки, компактный empty state, copy/speak.

4. **PR-4: Voice UX**
   - recording state/timer/stop;
   - Web Speech API + MediaRecorder fallback;
   - вставка текста, disabled send, cleanup.

5. **PR-5: T3 extras (опционально)**
   - attach/context chips;
   - model picker из `/api/app/providers`;
   - queue/steer кнопки;
   - voice message bubble.

## 7. Проверки

Команды:

```bash
npm run typecheck -w @griha/secretary
npm run build -w @griha/secretary
npm test -w @griha/api
```

Headless Chrome (через локальный API с `GRISH_AI_HOME`/mock provider):

- viewport `390×844`, `360×800`, `430×932`, `320×568`;
- `document.scrollingElement.scrollWidth === innerWidth`, shell height = viewport;
- composer-dock видим, прижат к низу, кнопки mic/send справа, hit-area ≥44;
- пустой ввод → `#send-btn.disabled`; ввод текста → active;
- Enter отправляет, Shift+Enter добавляет строку, `isComposing` не отправляет;
- длинный текст → textarea растёт до max 144px, затем внутренний scroll;
- streaming → send превращается в stop, клик отменяет turn;
- voice → recording strip/таймер → текст в composer, ошибка STT → toast и текст сохранён;
- scroll вверх → новые дельты не двигают ленту, появляется `↓`;
- PWA E2E: dev-login → mock provider → чат → stop → задачи/память → возврат из чата.

## 8. Риски и mitigations

| Риск | Mitigation |
|---|---|
| iOS/Telegram WebView неверно отдаёт `visualViewport` | fallback на `100dvh`, тест в реальном Telegram; не полагаться только на `--app-height` |
| Полный `render()` на каждом токене ломает фокус/скролл | только `updateStreamingDOM`, финальный `render()` после `done` |
| Скрытие bottomnav ломает навигацию | Back в AppBar + пункты в «Ещё»; `chatReturnScreen` |
| Долгая запись/уход с экрана оставляет микрофон | cleanup в `visibilitychange`/`beforeunload`/смене экрана |
| SSE reconnect дублирует текст | использовать `seq`/`afterSeq`, заменять bubble по `message.completed` |
| Кнопки меньше 44px на узком экране | min-width/min-height 44px, уменьшать только визуальный размер иконки |

## 9. Критерии готовности

- На телефоне экран чата — полноэкранный thread: AppBar, лента, нижний composer.
- Расположение кнопок совпадает с согласованной схемой: mic слева от send, send/stop справа.
- Composer не перекрывается клавиатурой; safe-area учтён.
- Стриминг не мигает, не теряет фокус и не ломает scroll.
- Все существующие API/PWA тесты зелёные; ручной smoke в Telegram на телефоне пройден.
