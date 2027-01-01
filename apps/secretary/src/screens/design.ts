/** Q8: экран «Дизайн-система 2027» — точная галерея компонентов v9 (.board > 4 × .bcard.c6). */
import { esc } from "../lib/html.js";

export function designGalleryScreenHtml(): string {
  return `<div class="screen design-screen">
    <h1 class="design-title">Дизайн-система 2027<small>Витрина компонентов: кнопки, поля, табы, состояния</small></h1>
    <div class="board">
    <div class="bcard c6">
      <h4>Кнопки</h4>
      <div class="row">
        <button class="btn pri" type="button" disabled tabindex="-1" data-demo="1">Отправить</button>
        <button class="btn ink" type="button" disabled tabindex="-1" data-demo="1">Основное</button>
        <button class="btn sec" type="button" disabled tabindex="-1" data-demo="1">Вторичное</button>
        <button class="btn ghost" type="button" disabled tabindex="-1" data-demo="1">Текстовая</button>
      </div>
      <h4 style="margin-top:18px">Бейджи и статусы</h4>
      <div class="row">
        <span class="pill ok">готово</span><span class="pill warn">ждёт вас</span><span class="pill err">ошибка</span><span class="pill acc">Гриша</span><span class="pill neu">в работе</span>
      </div>
    </div>
    <div class="bcard c6">
      <h4>Поля и табы</h4>
      <div class="row" style="gap:12px">
        <label class="field">Задача<input type="text" placeholder="Название задачи" /></label>
        <label class="field">Срок<input type="text" placeholder="31 дек, 18:00" /></label>
      </div>
      <div class="tabs" style="margin-top:16px">
        <a class="on" href="#" aria-hidden="true" tabindex="-1">Обзор</a><a href="#" aria-hidden="true" tabindex="-1">Активность</a><a href="#" aria-hidden="true" tabindex="-1">Файлы</a><a href="#" aria-hidden="true" tabindex="-1">Настройки</a>
      </div>
    </div>
    <div class="bcard c6">
      <h4>Пустое состояние и загрузка</h4>
      <div class="emptybox">
        <div class="orb"></div>
        <b>Пока пусто</b>
        <small>Гриша записывает сюда то, что вы попросили запомнить. Попробуйте: «запомни, что я предпочитаю утренние встречи».</small>
        <button class="btn sec" type="button" disabled tabindex="-1" data-demo="1">Добавить заметку</button>
      </div>
      <div style="display:flex; flex-direction:column; gap:8px; margin-top:14px">
        <div class="sk w60"></div><div class="sk w80"></div><div class="sk w40"></div>
      </div>
    </div>
    <div class="bcard c6">
      <h4>Карточка и диалог</h4>
      <div class="card" style="margin-bottom:12px">
        <b>Бюджет на Q1</b>
        <small>Черновик на согласовании · 2 480 000 ₽</small>
        <div class="row" style="margin-top:10px"><span class="pill warn">ждёт вас</span><span class="pill neu">сегодня</span></div>
      </div>
      <div class="card" style="box-shadow:var(--shadow-lg)">
        <b>Подтвердить действие?</b>
        <small>${esc("Гриша отправит письмо 4 получателям. Это нельзя отменить.")}</small>
        <div class="row" style="margin-top:12px; justify-content:flex-end"><button class="btn ghost" type="button" disabled tabindex="-1" data-demo="1">Отмена</button><button class="btn pri" type="button" disabled tabindex="-1" data-demo="1">Отправить</button></div>
      </div>
    </div>
  </div></div>`;
}
