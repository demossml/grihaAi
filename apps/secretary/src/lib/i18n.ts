/**
 * F20: каркас i18n. Один словарь ru (текущие строки — источник правды), заготовка en.
 * t(key) возвращает строку из активного словаря; при отсутствии — ru → key.
 * Намеренно без внешних зависимостей; экраны переводятся постепенно.
 */
export type Locale = "ru" | "en";

const DICTIONARIES: Record<Locale, Record<string, string>> = {
  ru: {
    "nav.chat": "Чат",
    "nav.rooms": "Комнаты",
    "nav.tasks": "Задачи",
    "nav.memory": "Память",
    "nav.more": "Ещё",
    "nav.settings": "Настройки",
    "common.close": "Закрыть",
    "common.retry": "Повторить",
    "common.loading": "Загрузка…",
    "common.empty": "Пока пусто",
    "common.error": "Не удалось загрузить",
    "time.justNow": "только что",
    "palette.title": "Команды и поиск",
  },
  en: {
    "nav.chat": "Chat",
    "nav.rooms": "Rooms",
    "nav.tasks": "Tasks",
    "nav.memory": "Memory",
    "nav.more": "More",
    "nav.settings": "Settings",
    "common.close": "Close",
    "common.retry": "Retry",
    "common.loading": "Loading…",
    "common.empty": "Nothing here yet",
    "common.error": "Failed to load",
    "time.justNow": "just now",
    "palette.title": "Commands and search",
  },
};

let locale: Locale = "ru";

export function setLocale(next: Locale): void {
  locale = next;
}

export function getLocale(): Locale {
  return locale;
}

type Params = Readonly<Record<string, string | number>>;

export function t(key: string, params?: Params): string {
  const template = DICTIONARIES[locale][key] ?? DICTIONARIES.ru[key] ?? key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? `{${name}}`));
}

/** Плюрализация через Intl.PluralRules (F20: вместо ручных тернарников). */
export function plural(count: number, forms: { one: string; few: string; many: string; other?: string }, loc: Locale = locale, key = "count"): string {
  const rule = new Intl.PluralRules(loc).select(count) as "one" | "few" | "many" | "other";
  const form = rule === "other" ? forms.other ?? forms.many : forms[rule];
  return `${count} ${form}`;
}
