import { test } from "node:test";
import assert from "node:assert/strict";
import { t, setLocale, getLocale, plural } from "./i18n.js";

test("i18n: t() возвращает строку ru по умолчанию и en после переключения", () => {
  setLocale("ru");
  assert.equal(getLocale(), "ru");
  assert.equal(t("nav.chat"), "Чат");
  setLocale("en");
  assert.equal(t("nav.chat"), "Chat");
  setLocale("ru");
});

test("i18n: t() подставляет параметры и падает в ключ при отсутствии", () => {
  assert.equal(t("palette.title"), "Команды и поиск");
  assert.equal(t("missing.key"), "missing.key");
});

test("i18n: plural() через Intl.PluralRules для ru", () => {
  const forms = { one: "человек", few: "человека", many: "человек" };
  assert.equal(plural(1, forms), "1 человек");
  assert.equal(plural(3, forms), "3 человека");
  assert.equal(plural(11, forms), "11 человек");
  assert.equal(plural(21, forms), "21 человек");
});
