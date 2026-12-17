# 04. Дизайн-система — shadcn/ui (base-nova · neutral)

Визуальный язык проекта **полностью взят из shadcn/ui**: [ui.shadcn.com](https://ui.shadcn.com/), [docs/theming](https://ui.shadcn.com/docs/theming).

- Стиль: `base-nova`.
- Базовая палитра: `neutral`.
- CSS-переменные: `tailwind.cssVariables: true`.
- Источник значений токенов: официальный раздел **Default Theme CSS** документации shadcn/ui (нейтральная тема).
- Никаких собственных «телеграм-синих» акцентов, градиентов и декоративных теней: только нейтральная монохромная тема shadcn, тонкие границы, компактная типографика и стандартные состояния компонентов.

Telegram Mini App API используется только для платформенного поведения (ready/expand, safe-area, BackButton, haptics, закрытие), а не для перекраски интерфейса: светлая/тёмная тема выбирается по `Telegram.WebApp.colorScheme` и переключает класс `.dark` с токенами shadcn.

## 1. Токены shadcn/ui

### 1.1. `:root` (светлая тема)

```css
:root {
  --radius: 0.625rem;
  --background: oklch(1 0 0);
  --foreground: oklch(0.145 0 0);
  --card: oklch(1 0 0);
  --card-foreground: oklch(0.145 0 0);
  --popover: oklch(1 0 0);
  --popover-foreground: oklch(0.145 0 0);
  --primary: oklch(0.205 0 0);
  --primary-foreground: oklch(0.985 0 0);
  --secondary: oklch(0.97 0 0);
  --secondary-foreground: oklch(0.205 0 0);
  --muted: oklch(0.97 0 0);
  --muted-foreground: oklch(0.556 0 0);
  --accent: oklch(0.97 0 0);
  --accent-foreground: oklch(0.205 0 0);
  --destructive: oklch(0.577 0.245 27.325);
  --border: oklch(0.922 0 0);
  --input: oklch(0.922 0 0);
  --ring: oklch(0.708 0 0);
  --chart-1: oklch(0.646 0.222 41.116);
  --chart-2: oklch(0.6 0.118 184.704);
  --chart-3: oklch(0.398 0.07 227.392);
  --chart-4: oklch(0.828 0.189 84.429);
  --chart-5: oklch(0.769 0.188 70.08);
  --sidebar: oklch(0.985 0 0);
  --sidebar-foreground: oklch(0.145 0 0);
  --sidebar-primary: oklch(0.205 0 0);
  --sidebar-primary-foreground: oklch(0.985 0 0);
  --sidebar-accent: oklch(0.97 0 0);
  --sidebar-accent-foreground: oklch(0.205 0 0);
  --sidebar-border: oklch(0.922 0 0);
  --sidebar-ring: oklch(0.708 0 0);
}
```

### 1.2. `.dark` (тёмная тема)

```css
.dark {
  --background: oklch(0.145 0 0);
  --foreground: oklch(0.985 0 0);
  --card: oklch(0.205 0 0);
  --card-foreground: oklch(0.985 0 0);
  --popover: oklch(0.205 0 0);
  --popover-foreground: oklch(0.985 0 0);
  --primary: oklch(0.922 0 0);
  --primary-foreground: oklch(0.205 0 0);
  --secondary: oklch(0.269 0 0);
  --secondary-foreground: oklch(0.985 0 0);
  --muted: oklch(0.269 0 0);
  --muted-foreground: oklch(0.708 0 0);
  --accent: oklch(0.269 0 0);
  --accent-foreground: oklch(0.985 0 0);
  --destructive: oklch(0.704 0.191 22.216);
  --border: oklch(1 0 0 / 10%);
  --input: oklch(1 0 0 / 15%);
  --ring: oklch(0.556 0 0);
  --chart-1: oklch(0.488 0.243 264.376);
  --chart-2: oklch(0.696 0.17 162.48);
  --chart-3: oklch(0.769 0.188 70.08);
  --chart-4: oklch(0.627 0.265 303.9);
  --chart-5: oklch(0.645 0.246 16.439);
  --sidebar: oklch(0.205 0 0);
  --sidebar-foreground: oklch(0.985 0 0);
  --sidebar-primary: oklch(0.488 0.243 264.376);
  --sidebar-primary-foreground: oklch(0.985 0 0);
  --sidebar-accent: oklch(0.269 0 0);
  --sidebar-accent-foreground: oklch(0.985 0 0);
  --sidebar-border: oklch(1 0 0 / 10%);
  --sidebar-ring: oklch(0.556 0 0);
}
```

### 1.3. Производные токены проекта

Добавлены только для статусов и предупреждений, на базе палитры `chart-*` и `destructive` shadcn:

```css
:root {
  --success: oklch(0.6 0.118 184.704);            /* chart-2 */
  --success-soft: color-mix(in oklab, var(--success) 12%, transparent);
  --warning: oklch(0.646 0.222 41.116);            /* chart-1 */
  --warning-soft: color-mix(in oklab, var(--warning) 10%, transparent);
  --destructive-soft: color-mix(in oklab, var(--destructive) 10%, transparent);
  --owner: var(--success);
}
.dark {
  --success: oklch(0.696 0.17 162.48);
  --warning: oklch(0.769 0.188 70.08);
  --success-soft: color-mix(in oklab, var(--success) 16%, transparent);
  --warning-soft: color-mix(in oklab, var(--warning) 14%, transparent);
  --destructive-soft: color-mix(in oklab, var(--destructive) 16%, transparent);
  --owner: var(--success);
}
```

### 1.4. Радиусы

```css
--radius: 0.625rem;
--radius-sm: calc(var(--radius) * 0.6);   /* 6px */
--radius-md: calc(var(--radius) * 0.8);   /* 8px */
--radius-lg: var(--radius);               /* 10px */
--radius-xl: calc(var(--radius) * 1.4);   /* 14px */
--radius-2xl: calc(var(--radius) * 1.8);  /* 18px */
```

Правила: карточки, диалоги, тосты — `rounded-lg`; кнопки, поля, переключатели — `rounded-md`; чипы/бейджи — `rounded-md`; оболочка Mini App/панель предпросмотра — `rounded-2xl`.

## 2. Типографика

- Шрифт: `Geist`, `Inter`, `ui-sans-serif`, `system-ui`, `-apple-system`, `"Segoe UI"`, sans-serif (без внешней загрузки, системный fallback).
- `text-xs` 12/16; `text-sm` 13–14/20; `text-base` 15–16/24; `text-lg` 17–18/26; `text-2xl` 22–24/30.
- Заголовки карточек: `font-semibold tracking-tight`; подписи секций: `text-xs font-medium text-muted-foreground` (без верхнего регистра, как в shadcn dashboard/settings).
- Основной текст: `text-foreground`; вспомогательный: `text-muted-foreground`.

## 3. Компоненты (маппинг на shadcn/ui)

| Область | shadcn/ui компонент | Применение в Пульте |
|---|---|---|
| Каркас | `Sidebar` (shadcn sidebar block) | Панель навигации в desktop-предпросмотре; на мобильном — нижние табы |
| Карточки | `Card` (`CardHeader`, `CardTitle`, `CardDescription`, `CardContent`, `CardFooter`) | Статус, группы, настройки, симулятор, входящие |
| Действия | `Button` (default / secondary / outline / ghost / destructive, `sm`) | Основное — чёрная/белая primary; отмена — secondary; опасное — destructive |
| Метки | `Badge` (default / secondary / outline / destructive) | Статусы чатов, источник значения, риск |
| Навигация | `Tabs` | Вкладки внутри карточки чата; segmented-переключатели |
| Переключатели | `Switch` | Все булевы настройки, включая глобальные и групповые |
| Выбор | `Select` / `ToggleGroup` / `RadioGroup` | Тон, длина, язык, режим модерации, сценарий |
| Поля | `Input`, `Textarea`, `Label`, `Field` | Поиск, симулятор, лимиты, кастомные правила |
| Оверлеи | `Dialog` / `Sheet` | Подтверждение опасных действий, выбор сценария, детали |
| Уведомления | `Sonner` / `Toast` | «Сохранено» + «Отменить», ошибки |
| Предупреждения | `Alert` | Нехватка прав, режим «только наблюдать», требуется перезапуск |
| Прогресс | `Progress` | Аналитика, лимиты |
| Прочее | `Avatar`, `Separator`, `Skeleton`, `Empty`, `Collapsible`, `Command` (поиск), `Tooltip` | Списки, загрузка, пустые состояния, поиск, подсказки |

### 3.1. Card

```
rounded-lg border bg-card text-card-foreground shadow-xs
```

Внутри: заголовок `font-semibold tracking-tight`, описание `text-sm text-muted-foreground`, контент `text-sm`. В мобильном прототипе `padding: 16px`, между карточками `12px`.

### 3.2. Button

| Вариант | Фон | Текст | Где |
|---|---|---|---|
| default | `--primary` | `--primary-foreground` | «Сохранить», «Применить сценарий», «Подтвердить» |
| secondary | `--secondary` | `--secondary-foreground` | «Отмена», «Настроить группу», «Все →» в блоках |
| outline/ghost | прозрачный/граница | `--foreground` | «Вернуть как у всех», иконки, «Ещё» |
| destructive | `--destructive` | белый | «Выключить модерацию», «Удалить» |
| sm | высота 32px | 12.5px | Внутри карточек и строк |

### 3.3. Switch (SettingRow)

- Размер shadcn: 36×20px, радиус 999px, трек `--input`, активный `--primary`, бегунок 16px `--card` / `--primary-foreground` в активном состоянии.
- Вся строка настройки кликабельна; минимальная область нажатия — 44px по высоте за счёт padding строки.
- Под названием: описание эффекта `text-xs text-muted-foreground`; ниже — бейдж источника (`secondary`/`outline`/`default`) и ссылка «Вернуть как у всех».
- `disabled` — `opacity-50`, причина рядом, без cursor-pointer.

### 3.4. Tabs / Segmented

shadcn Tabs list: `bg-muted p-1 rounded-lg`; активная вкладка `bg-background text-foreground shadow-sm`; неактивная `text-muted-foreground`. Используется и для вкладок чата, и для режимов (видимость, модерация, память, тон).

### 3.5. Dialog

- Оверлей `bg-black/50`; контент `rounded-lg border bg-background p-6 shadow-lg`; ширина до 336px в мобильном; заголовок `text-lg font-semibold`; описание `text-sm text-muted-foreground`.
- В прототипе выбор сценария и подтверждения открываются как shadcn Dialog по центру (не iOS bottom sheet).
- Обязательные действия: primary (или destructive) + secondary «Отмена». Закрытие по фону — только для безопасных диалогов; destructive требует явной кнопки.

### 3.6. Badge

- default: `bg-primary text-primary-foreground` — выбранное переопределение, активный фильтр.
- secondary: `bg-secondary text-secondary-foreground` — источник «из сценария», нейтральные метки.
- outline: `border bg-background` — «по умолчанию», невыбранные чипы.
- destructive: для ошибок/рисков; success/warning — производные от `chart-2`/`chart-1` с прозрачным фоном.

### 3.7. Alert / Notice

- `border rounded-lg p-4` с иконкой/акцентом слева; текст `text-sm`.
- Warning: `border-warning/35 bg-warning/10`; destructive: `border-destructive/35 bg-destructive/10`.
- Используется для «Нужны права администратора», «Требуется перезапуск», «Автоматическая модерация недоступна».

### 3.8. Empty / Skeleton

- Empty: по центру, иконка, заголовок `text-sm font-medium`, описание `text-xs text-muted-foreground`, опциональная кнопка secondary.
- Skeleton: `rounded-md bg-muted animate-pulse`; на экранах списков и карточек.

### 3.9. Toast (Sonner)

- `bg-popover text-popover-foreground border rounded-lg shadow-lg`, внизу над навигацией.
- Текст слева, действие «Отменить» — `text-primary underline underline-offset-4` справа.
- Длительность: 3–4 с без действия, 7 с с действием; ошибка — без автозакрытия (или 6 с).

## 4. Макеты shadcn-блоков

- **Desktop-предпросмотр:** sidebar слева (логотип-квадрат, название, подпись `shadcn/ui · neutral`, группы «Приложение / Разделы / Состояния») + мобильный фрейм 420px по центру.
- **Mobile app shell:** sticky header (Back + заголовок + Badge «Личный режим» + ghost-иконка темы), scrollable content, bottom tabs (5 иконок, активный `text-foreground`, неактивный `text-muted-foreground`).
- **Dashboard-паттерн:** сетка `grid-cols-2 gap-2.5` из stat-карточек (число `text-2xl font-semibold`, подпись `text-xs text-muted-foreground`); «требует внимания» выделяется destructive-бледным фоном.
- **Settings-паттерн:** секции-заголовки `text-xs text-muted-foreground`, карточка с разделителями `border-b`, строки Switch/Select, footer с destructive-действием.
- **Inbox-паттерн:** карточки с верхней строкой Badge + время, заголовок, описание, вложенный блок аргументов на `bg-muted`, ряд кнопок secondary/primary.

## 5. Интеграция с Telegram Mini App

- `Telegram.WebApp.ready()`, `expand()`; `BackButton.show()/hide()` синхронизируется с навигацией Mini App.
- `themeParams` не переопределяют палитру: используется `colorScheme` → класс `.dark` на `body` (shadcn dark tokens). Это сохраняет единый облик shadcn в Telegram.
- `safeAreaInset` / `env(safe-area-inset-bottom)` — нижний отступ для bottom tabs и toast.
- `HapticFeedback.selectionChanged()` — на переключение/выбор; `notificationOccurred("success"|"error")` — на сохранение/ошибку.
- `MainButton` — не используется для каждого переключателя (они сохраняются сразу); возможен только для «Применить сценарий» в модальном сценарии.
- `initData` передаётся на сервер по HTTPS, не логируется и не отображается.

## 6. Доступность

- Контраст текста ≥ 4.5:1; интерактивные элементы ≥ 3:1; состояния дублируются текстом/иконкой, не только цветом.
- Видимый focus-ring: `outline: 2px solid var(--ring); outline-offset: 2px` (как shadcn ring).
- Тач-цели: кнопки ≥ 32px в карточках, но зона строки настройки ≥ 44px; нижние табы ≥ 48px.
- `prefers-reduced-motion` отключает переходы; без автозапуска анимаций.
- Диалоги и тосты имеют `role="dialog"` / `role="status"` и доступные названия.

## 7. Контент-гайд

- Кнопки: глагол + объект («Применить сценарий», «Выключить модерацию», «Вернуть как у всех»).
- Подписи переключателей — в утвердительной форме («Отвечать только по @упоминанию»).
- Бейджи — короткие существительные/прилагательные («Активна», «Архив», «Ваше изменение»).
- Ошибки: что случилось + что сделать, без технических кодов на основных экранах.
- Опасные подтверждения: сначала последствия, затем destructive-кнопка с глаголом.
