/** Q8: экран «Дизайн-система 2027» — галерея компонентов концепта (прототип v9, .board/.bcard). */
import { esc } from "../lib/html.js";

export function designGalleryScreenHtml(): string {
  const buttons = `<button class="btn pri" type="button">Отправить</button><button class="btn ink" type="button">Основное</button><button class="btn sec" type="button">Вторичное</button><button class="btn ghost" type="button">Текстовая</button>`;
  const pills = ["ok", "warn", "err", "acc", "neu"].map((tone) => `<span class="pill ${tone}">${tone}</span>`).join("");
  return `<div class="screen design-screen">
    <div class="board">
      <div class="bcard c8">
        <h4>Кнопки</h4>
        <div class="row">${buttons}</div>
        <h4 style="margin-top:16px">Статусы</h4>
        <div class="row">${pills}</div>
      </div>
      <div class="bcard c4">
        <h4>Поля</h4>
        <label class="field"><span>Обычное поле</span><input type="text" placeholder="Например, «встреча в 15:00»" aria-label="Пример поля" /></label>
        <label class="field" style="margin-top:10px"><span>Поле с ошибкой</span><input type="text" placeholder="Неверный формат" aria-invalid="true" aria-label="Поле с ошибкой" /></label>
      </div>
      <div class="bcard c6">
        <h4>Табы</h4>
        <div class="task-detail-tabs tabs" role="tablist">
          <button type="button" role="tab" class="active" aria-selected="true">Обзор</button>
          <button type="button" role="tab" aria-selected="false">Активность</button>
          <button type="button" role="tab" aria-selected="false">Файлы</button>
        </div>
        <h4 style="margin-top:16px">Карточка</h4>
        <div class="card"><b>Гриша · напоминание</b><small>Сегодня в 15:00 — созвон с командой. Напомню заранее.</small></div>
      </div>
      <div class="bcard c6">
        <h4>Пустое состояние</h4>
        <div class="emptybox"><span class="orb" aria-hidden="true"></span><b>Пока пусто</b><small>Гриша записывает сюда то, что вы попросили запомнить. Попробуйте: «запомни, что я предпочитаю утренние встречи».</small><button class="btn small sec" type="button">Добавить заметку</button></div>
      </div>
      <div class="bcard c4">
        <h4>Скелетон</h4>
        <div class="skeleton sk w60"></div>
        <div class="skeleton sk w40" style="margin-top:8px"></div>
      </div>
      <div class="bcard c4">
        <h4>Тултип</h4>
        <button class="btn small sec" type="button" data-tip="Подсказка как в концепте">Наведи</button>
        <h4 style="margin-top:16px">Диалог подтверждения</h4>
        <div class="card" role="presentation"><b>Подтвердить действие?</b><small>Так выглядит диалог подтверждения.</small><div class="row" style="margin-top:10px"><button class="btn ghost" type="button">Отмена</button><button class="btn pri" type="button">Отправить</button></div></div>
      </div>
      <div class="bcard c4">
        <h4>Таблица</h4>
        <table class="md-table"><thead><tr><th>Колонка</th><th>Значение</th></tr></thead><tbody><tr><td>Пример</td><td>${esc("текст")}</td></tr></tbody></table>
      </div>
    </div>
  </div>`;
}
