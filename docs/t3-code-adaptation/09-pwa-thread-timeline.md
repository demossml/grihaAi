# 09. PWA: thread timeline и UX событий агента

## Цель
Сделать чат PWA похожим на T3 Code по прозрачности работы агента: видно этапы хода, вызовы инструментов, подтверждения, очередь, ошибки; стрим устойчив к переподключениям. Не копировать coding-UI, адаптировать под секретаря.

## Текущее состояние
- `apps/secretary/src/app.ts`: чат, `EventSource`, пузыри сообщений, composer, voice, простой список сообщений; стили `apps/secretary/src/styles.css`.
- События уже приходят (`message.delta`, `done`), но UI не показывает tool-шаги/очередь/approvals.

## Подпункты и решения

### 9.1. Модель экрана
- `ThreadScreen`: header (название, провайдер/модель, статус), timeline, composer, очередь, approvals-панель.
- Timeline собирается reducer-ом из snapshot (`messages` + activeTurn) и `TurnEvent[]`.
- Разделение блоков: user message, assistant message (streaming), activity block (thinking/tools), approval card, error card.

### 9.2. Reducer событий
- `apps/secretary/src/lib/turn-events.ts`:
```ts
type TimelineItem =
  | { kind: "message"; id: string; role: "user"|"assistant"; text: string; streaming?: boolean; createdAt: string }
  | { kind: "tool"; id: string; name: string; status: "running"|"done"|"failed"; summary?: string }
  | { kind: "approval"; id: string; status: string; title: string }
  | { kind: "activity"; id: string; text: string }
  | { kind: "error"; id: string; message: string };
function applyTurnEvent(state: TimelineState, event: TurnEvent): TimelineState
```
- Игнорировать события с `seq <= lastSeq`; обновлять по `id`.
- `message.delta` дописывает текст в активный assistant item; `tool.started/finished` создают/обновляют tool item.

### 9.3. Визуал (shadcn-style)
- Tool card: иконка, имя инструмента, короткий summary, статус (spinner/галочка/ошибка), раскрываемые детали (без секретов).
- Activity: «Думает…», «Ищет в памяти…», «Создаёт задачу…» (без chain-of-thought).
- Approval card: risk badge, кнопки.
- Очередь: список ожидающих сообщений над composer с кнопками «Отменить/Перебить».
- Streaming: курсор/пульсация, автоскролл только если пользователь внизу.

### 9.4. Reconnect и offline
- `ThreadStreamClient`: EventSource/ fetch-stream с `afterSeq`; переподключение с backoff 1s/2s/5s; при `visibilitychange`/online - reconnect.
- При 401 - экран логина; при 403 - сообщение о доступе.
- Snapshot при открытии/возврате; не терять черновик composer.
- Service worker не кэширует `/api/app/*`; только shell.

### 9.5. Производительность и доступность
- Батчить DOM-обновления (requestAnimationFrame/50ms), не перерисовывать весь список на каждый токен; обновлять конкретный узел.
- Виртуализация при > 100 сообщений (или пагинация по 50).
- ARIA: `role="log"`, `aria-live="polite"`, focus management после send; кнопки с aria-label.
- Мобильная вёрстка: safe-area, sticky composer, горизонтальный скролл для таблиц/tool-деталей.

### 9.6. Voice/файлы в timeline
- Голосовое сообщение показывать как аудио-карточку с транскриптом; кнопка «озвучить».
- Файлы/виджеты - карточки-ссылки (открыть `/app/...` или Mini App).

## Файлы
- `apps/secretary/src/lib/turn-events.ts` + `src/lib/api.ts` (вынести fetch/SSE).
- `apps/secretary/src/app.ts` - рендер ThreadScreen; `styles.css`.
- API: `GET /api/app/chat/conversations/:id` snapshot (см. 01).

## Оптимизация
- Не хранить всю историю в DOM: пагинация/виртуализация.
- Один SSE на открытый turn + snapshot для истории.
- CSS transform/opacity для анимаций; избегать layout thrash.

## Тестирование
- Unit (node:test или browser harness): reducer на последовательности событий, дубликаты seq, reconnect.
- E2E Chrome/CDP: mock-провайдер со стримом и tool-событиями; проверить отображение activity/tool, auto-scroll, cancel, reconnect (обрыв SSE эмуляцией).
- Mobile viewport 390×844: нет горизонтального скролла, composer доступен.
- a11y smoke: tab-порядок, aria labels.

## Критерии приёмки
- Пользователь видит этапы работы агента, а не только финальный текст.
- Обрыв сети/переоткрытие не теряет и не дублирует сообщения.
- UI читабелен на телефоне; черновик и очередь не теряются.
