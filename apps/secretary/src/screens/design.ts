/** Q8: экран «Дизайн-система 2027» — галерея компонентов концепта. */
import { esc } from "../lib/html.js";

export function designGalleryScreenHtml(): string {
  const buttons = `<button class="btn pri" type="button">Отправить</button><button class="btn ink" type="button">Основное</button><button class="btn sec" type="button">Вторичное</button><button class="btn ghost" type="button">Текстовая</button>`;
  const pills = ["ok", "warn", "err", "acc", "neu"].map((tone) => `<span class="pill ${tone}">${tone}</span>`).join("");
  return `<div class="screen design-screen">
    <header class="screen-head"><h1>Дизайн-система 2027<small>Компоненты концепта · обе темы</small></h1></header>
    <div class="design-section"><div class="section-title">Кнопки</div><div class="btn-row">${buttons}</div></div>
    <div class="design-section"><div class="section-title">Бейджи</div><div class="btn-row">${pills}</div></div>
    <div class="design-section"><div class="section-title">Поля</div><div class="row"><label class="field"><span>Обычное поле</span><input type="text" placeholder="Например, «встреча в 15:00»" aria-label="Пример поля"></label><label class="field"><span>Поле с ошибкой</span><input type="text" placeholder="Неверный формат" aria-invalid="true" aria-label="Поле с ошибкой"></label></div></div>
    <div class="design-section"><div class="section-title">Табы</div><div class="task-detail-tabs tabs" role="tablist"><button type="button" role="tab" class="active" aria-selected="true">Обзор</button><button type="button" role="tab" aria-selected="false">Активность</button><button type="button" role="tab" aria-selected="false">Файлы</button></div></div>
    <div class="design-section"><div class="section-title">Карточка</div><div class="card"><b>Гриша · напоминание</b><small>Сегодня в 15:00 — созвон с командой. Напомню заранее.</small></div></div>
    <div class="design-section"><div class="section-title">Пустое состояние</div><div class="emptybox"><b>Пока пусто</b><small>Гриша записывает сюда то, что вы попросили запомнить. Попробуйте: «запомни, что я предпочитаю утренние встречи».</small><button class="btn small sec" type="button">Добавить заметку</button></div></div>
    <div class="design-section"><div class="section-title">Скелетон</div><div class="skeleton sk w60"></div><div class="skeleton sk w40"></div></div>
    <div class="design-section"><div class="section-title">Тултип</div><button class="btn small sec" type="button" data-tip="Подсказка как в концепте">Наведи</button></div>
    <div class="design-section"><div class="section-title">Диалог подтверждения</div><div class="confirm-dialog" role="presentation"><h2>Подтвердить действие?</h2><p class="tiny">Так выглядит диалог подтверждения.</p></div></div>
    <div class="design-section"><div class="section-title">Таблица</div><table class="md-table"><thead><tr><th>Колонка</th><th>Значение</th></tr></thead><tbody><tr><td>Пример</td><td>${esc("текст")}</td></tr></tbody></table></div>
  </div>`;
}
