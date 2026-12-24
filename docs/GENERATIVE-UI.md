# In-chat generative UI

Виджеты в сообщениях PWA строятся по каталогу **json-render** (`@json-render/core`):
модель вызывает tool `render_ui`, сервер валидирует спеку, сохраняет её в `messages.ui_json`
и PWA рендерит виджет внутри bubble сообщения.

## Доступные компоненты
- `Stack`, `Card`, `Heading`, `Text`, `Callout`
- `MetricGrid` - KPI-карточки
- `DataTable` - сортировка, поиск, пагинация
- `LineChart`, `BarChart`, `PieChart` - ECharts, tooltip/legend/resize

Спека формата json-render: `{root, elements: {id: {type, props, children}}}`.
Никакой произвольный HTML/JS не принимается; unknown components, неверные props,
битые ссылки children и размер >80KB отклоняются.

## Как это работает
1. Пользователь спрашивает результаты/продажи/метрики/сравнение.
2. Модель получает данные через инструменты и вызывает `render_ui`.
3. Сервер валидирует спеку и прикрепляет её к финальному assistant-сообщению.
4. PWA рендерит виджет через `apps/secretary/src/widgets-renderer.ts`
   (`griha-widgets.js`).
5. Событие `message.created` и sync snapshot несут `ui`, поэтому виджет виден
   после перезагрузки и на других клиентах.

## Границы
- Telegram: полноценные интерактивные графики в обычном сообщении недоступны; `render_ui` в Telegram ops extension возвращает краткий текстовый fallback и `webAppUrl` (если задан `GRIHA_APP_BASE_URL`/`GRIHA_PUBLIC_URL`).
- `@griha/widgets` остаётся для Telegram mini-app/сохранённых виджетов.
