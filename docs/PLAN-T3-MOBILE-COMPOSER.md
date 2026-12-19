# План: T3-подобное диалоговое окно в мобильной PWA «Гриша-Секретарь»

Цель: сделать экран чата в `apps/secretary` по компоновке и поведению как thread-экран T3 Code mobile: компактный AppBar, прокручиваемая лента сообщений/действий агента, нижний composer с полем ввода, кнопкой записи голоса и кнопкой отправки/остановки, с корректной работой клавиатуры и safe-area на телефоне.

## 1. Референс T3 mobile

Из T3 Code mobile берём не код, а компоновку и поведение слоёв:

```text
┌─────────────────────────────────────────┐
│ ←  Чат · Гриша                    ⋯     │  AppBar: 52-56px, компактный
├─────────────────────────────────────────┤
│                                         │
│   Лента сообщений (scroll)              │  flex: 1; скроллится только она
│                                         │
│   [assistant message / streaming]       │  ответ агента — полноширинный блок
│   [tool.started / tool.finished]        │  строки активности
│   [approval card]                       │
│   [user message]                        │  сообщение пользователя — справа
│                                         │
│                         [scroll ↓]      │  кнопка вниз, если ушли вверх
├─────────────────────────────────────────┤
│ ┌─────────────────────────────────────┐ │
│ │ Сообщение...                        │ │  textarea 1-6 строк, авто-рост
│ │ [чипы контекста/вложения]           │ │  опциональная строка
│ │ [📎] [Гриша · DeepSeek]  [🎤] [➤] │ │  toolbar composer
│ └─────────────────────────────────────┘ │  composer-card, safe-area снизу
└─────────────────────────────────────────┘
```

Ключевые отличия от текущего экрана:
- composer — **отдельный нижний dock**, а не элемент внутри прокручиваемого `content`;
- кнопки **записи (mic)** и **отправки (send/stop)** — в правой части toolbar composer, всегда на одном месте;
- поле ввода растёт вверх, лента сообщений не прыгает;
- на экране thread нижняя tab-навигация не занимает место под composer (T3 mobile thread — отдельный полноэкранный route с Back в AppBar); навигация в другие разделы — через Back/меню;
- во время ответа send превращается в **Stop**, во время записи mic показывает recording-состояние;
- учитываются `env(safe-area-inset-bottom)`, `visualViewport`, IME и `100dvh`.

## 2. Текущее состояние

Сейчас в `apps/secretary/src/app.ts`:
- `chatHtml()` содержит select диалога, `#message-list` и `.composer`;
- `.composer` — `position: sticky; bottom: 0` внутри `.content`, в одном ряду `mic`, `textarea`, `send/stop`;
- нижняя навигация `.bottomnav` остаётся под контентом;
- голос: `toggle-voice` вставляет текст в composer; TTS — кнопка `speak` у сообщения;
- сообщения: `.msg.user` справа, `.msg.assistant` слева, `streamingText`/`activity` уже поддержаны;
- нет: авто-роста textarea, composer toolbar, safe-area dock, скрытия nav в thread, scroll-to-bottom, нормального recording-состояния, disabled send, обработки IME/visualViewport.

Файлы:
- `apps/secretary/src/app.ts` — разметка, состояние, обработчики;
- `apps/secretary/src/styles.css` — текущие `.composer`, `.message-list`, `.msg*`, `.bottomnav`;
- `apps/secretary/index.html` — viewport (уже есть `viewport-fit=cover`);
- `apps/secretary/public/sw.js` — shell cache (обновить версию кэша при релизе).

## 3. Целевая DOM-структура

Разделить `chatHtml()` на три части:

```html
<div class="thread-shell">
  <header class="thread-appbar">...</header>
  <main id="thread-scroll" class="thread-scroll">
    <div id="message-list" class="message-list">...</div>
  </main>
  <div id="composer-dock" class="composer-dock">
    <form id="composer-form" class="composer-card">
      <textarea id="composer-input" ...></textarea>
      <div class="composer-toolbar">
        <div class="composer-left">
          <button data-action="attach" ...>📎</button>
          <span class="composer-model">Гриша · DeepSeek</span>
        </div>
        <div class="composer-right">
          <button class="record-btn" data-action="toggle-voice" ...>🎤</button>
          <button class="send-btn" data-action="send-message|stop-turn" ...>➤ / ■</button>
        </div>
      </div>
    </form>
  </div>
</div>
```

Правила:
- `thread-shell`: `display:flex; flex-direction:column; height:100dvh; min-height:0`;
- `.thread-scroll`: `flex:1; overflow-y:auto; overscroll-behavior:contain; min-height:0`;
- `.composer-dock`: `flex:none; padding:8px 12px calc(8px + env(safe-area-inset-bottom))`;
- `.composer-card`: карточка с радиусом 14-18px, border/тень как у shadcn, внутри textarea + toolbar;
- `.bottomnav` скрывается в thread-экране (`state.screen === "chat"`); в остальных экранах остаётся;
- в AppBar чата: Back (в список/главную), title выбранного чата, `+` новый чат, меню провайдера/настроек (иконка `⋯`).

## 4. Поведение composer

### 4.1 Поле ввода
- auto-grow: `height = min(scrollHeight, 6 строк)`; сброс при отправке;
- `Enter` — отправить на desktop; `Shift+Enter` — перенос; на мобильном send только кнопкой (или настройка);
- проверять `event.isComposing` для IME;
- placeholder «Сообщение…»;
- при пустом/пробельном тексте send disabled (неактивная кнопка);
- после отправки фокус остаётся в поле, caret в конце.

### 4.2 Кнопка отправки / остановки
- справа, круглая/скруглённая 36-40px, touch-target минимум 44px по высоте;
- idle: иконка стрелки; disabled при пустом вводе или offline;
- `sending && turnId`: та же позиция, иконка **Stop** (квадрат), краснее/акцентнее; клик вызывает `cancel-turn`;
- нельзя показывать одновременно «Стоп» и вторую кнопку send; это одна кнопка с двумя состояниями.

### 4.3 Кнопка записи голоса
- слева от send в правой группе toolbar; круглая, 36-40px;
- idle: иконка микрофона;
- recording: красная пульсация + таймер `0:03`, иконка стоп/волна; кнопка отправки на время записи disabled;
- tap-to-record / tap-to-stop (push-to-talk — опционально позже);
- результат Web Speech API / `POST /voice/transcribe` вставляется в composer (не отправляется автоматически, чтобы можно было проверить текст);
- при ошибке STT — toast и возврат в idle, без потери набранного текста.

### 4.4 Клавиатура и viewport
- `100dvh` вместо `100vh`;
- слушать `window.visualViewport` (resize/scroll): при открытой клавиатуре dock остаётся над ней; не прокручивать весь shell;
- при фокусе в textarea — прокрутить ленту вниз;
- safe-area: `padding-bottom: calc(8px + env(safe-area-inset-bottom))`.

### 4.5 Скролл ленты
- автоскролл вниз при новых сообщениях/делтах, только если пользователь не ушёл вверх;
- если пользователь вверху — показать кнопку `↓` (scroll-to-bottom), не дёргать ленту;
- после отправки — принудительный автоскролл;
- `overscroll-behavior: contain`, `-webkit-overflow-scrolling: touch`.

## 5. Лента сообщений/агента (T3-подобная)

- **User:** bubble справа, max-width 85%, primary-фон; время/статус мелко.
- **Assistant:** полноширинный/почти полноширинный блок слева, без «пузыря» на всю высоту; streaming текст + курсор; `activity` строка («Инструмент: …», «Готово: …»), tool/approval карточки.
- **System/Error:** компактный callout по центру/слева.
- **Approvals:** карточка с действием и кнопками «Разрешить / Отклонить» прямо в ленте (если approval относится к turn).
- **Действия у сообщения:** Copy, Speak (TTS), Retry (для ошибки) — иконками, не текстом, чтобы не ломать мобильную сетку.
- **Empty state:** короткая подсказка и 2-3 примера-чипа («Напомни…», «Сделай табель…»), без большого заглушечного блока.
- **Streaming:** не перерисовывать всю страницу на каждый чанк; обновлять только bubble (`#streaming-text`) и activity, иначе на телефоне будут скачки и потеря фокуса.

## 6. CSS-архитектура

Добавить в `apps/secretary/src/styles.css` отдельный блок `.thread-*` и `.composer-*`:
- убрать/переопределить старый `.composer` sticky-стиль;
- `.thread-shell` на всю высоту `mini-shell` без `content`-padding;
- `.thread-scroll` с внутренним padding `8px 12px 16px`;
- `.composer-dock` с фоном `var(--background)` и верхней границей;
- `.composer-card` с `border`, `box-shadow`, `border-radius`;
- `.composer-toolbar` — flex, `justify-content: space-between`;
- `.composer-right` — flex gap 8, выравнивание по центру;
- `.send-btn`, `.record-btn` — 40px, `border-radius: 50%`, `aria-label`, `active/hover/disabled`;
- `.record-btn.recording` — красный фон/пульс;
- `.send-btn.stop` — destructive-акцент;
- `.msg.assistant` — max-width 100%, border-bottom-left-radius 14px;
- `.msg.user` — справа, max-width 85%;
- `.thread-tool-row` — компактная строка активности;
- `.scroll-bottom-btn` — плавающая кнопка над composer;
- breakpoints `<=420px` и `<=350px`: кнопки 44px, меньшие отступы, скрытие второстепенных подписей модели.

## 7. Изменения в `app.ts`

1. В `AppState` добавить:
   - `chatScrollPinnedToBottom: boolean`;
   - `voiceRecordingStartedAt?: number`;
   - `voiceTimer?: string`;
   - `modelLabel?: string` (из активного провайдера/настройки).
2. Вынести из `chatHtml()`:
   - `threadAppbarHtml()`;
   - `messageTimelineHtml()`;
   - `composerHtml()`.
3. В `renderShell()` для `screen === "chat"` рендерить `thread-shell`, скрывать `.bottomnav`; для остальных экранов оставить прежний layout.
4. Обработчики:
   - `send-message` / `stop-turn` — одна кнопка по `state.sending && state.turnId`;
   - `toggle-voice` — recording UI, таймер, вставка текста, очистка таймера;
   - `composer-input` — авто-рост, обновление disabled send; не вызывать полный `render()` на каждый ввод;
   - `thread-scroll` — отслеживание «внизу/не внизу», плавающая кнопка `scroll-bottom`;
   - `scroll-bottom` — плавный скролл вниз;
   - `speak` — TTS без изменения layout;
   - `attach` — заглушка/скрыта до отдельного этапа загрузок.
5. Streaming: обновлять DOM точечно (`#streaming-text`, `#streaming-activity`, `#message-list` append) вместо полного `render()`; финальный `render()` — только после `done`.
6. `sendMessage`: после отправки очищать composer, ставить `sending`, фокусировать input, скроллить вниз; при ошибке возвращать текст в composer.
7. AppBar Back: из чата ведёт на список/предыдущий экран; `+` — новый чат; `⋯` — меню (Провайдеры/Настройки/История).

## 8. Этапы внедрения

### Этап 1. Каркас thread-экрана
- `thread-shell`, `thread-appbar`, `thread-scroll`, `composer-dock`;
- скрыть bottomnav в чате;
- safe-area и `100dvh`;
- регрессия остальных экранов.

### Этап 2. Composer как в T3
- textarea auto-grow, send/stop одной кнопкой, disabled;
- mic слева от send, recording state/таймер;
- IME/Enter/Shift+Enter, visualViewport;
- touch-target 44px, accessibility labels.

### Этап 3. Лента сообщений
- user bubble/assistant block, activity/tool/approval строки;
- точечный streaming без полного render;
- auto-scroll + scroll-to-bottom;
- copy/speak/retry иконками;
- empty state с примерами.

### Этап 4. Дополнительно (T3 parity)
- чипы контекста/вложений (файл, фото) — после появления upload API;
- model/context picker в composer toolbar (из `/api/app/providers`);
- очередь/steer UI (кнопка «в очередь»/«перебить»);
- голосовое сообщение как отдельный bubble с waveform (если понадобится).

## 9. Тестирование

**Unit/статически:**
- `npm run typecheck -w @griha/secretary`;
- `npm run build -w @griha/secretary`;
- проверка, что `chatHtml` не использует старый sticky `.composer`.

**Headless Chrome (390×844, 360×800, 430×932):**
- composer dock прижат к низу, не уезжает за экран, `scrollWidth === innerWidth`;
- кнопки mic/send находятся в правой части toolbar, имеют hit-area ≥44px;
- пустой ввод → send disabled; ввод текста → active; Enter отправляет, Shift+Enter — нет;
- long message: textarea растёт до 6 строк, затем внутренний скролл, лента не дёргается;
- streaming: send превращается в stop, stop отменяет turn; после done снова send;
- voice: нажатие mic → recording UI/таймер → повторное нажатие → текст в composer; ошибка STT → toast, текст не потерян;
- scroll: при ручном скролле вверх новые чанки не тащат вниз, появляется кнопка ↓; клик возвращает вниз;
- открытие/закрытие клавиатуры (эмуляция visualViewport) — composer остаётся видимым;
- approvals/tool activity не ломают ширину; XSS-экранирование сохранено.

**Регрессия:**
- существующие API-тесты чата/voice/approvals;
- PWA E2E: dev-login → mock provider → чат → stop → задачи/память;
- остальные вкладки (Задачи/Память/Провайдеры/Виджеты/Фоновые задачи/Настройки) не изменились.

## 10. Критерии приёмки

- На телефоне экран чата выглядит как thread-экран T3: AppBar сверху, лента по центру, composer снизу.
- Нет горизонтального скролла и обрезания элементов на 320-430px.
- Кнопка записи и кнопка отправки всегда в предсказуемых местах; во время ответа send = Stop.
- Поле ввода авто-растёт, не перекрывается клавиатурой и safe-area.
- Во время стриминга UI не мигает и не теряет фокус.
- Все существующие тесты и PWA E2E зелёные.
