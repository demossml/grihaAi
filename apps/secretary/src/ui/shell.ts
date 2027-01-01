/** Классы каркаса приложения. Чистая функция — проверяется тестом паритета. */
export interface ShellClassInput {
  design2027: boolean;
  threadMode: boolean;
  /** 2027: 4-колоночная сетка прототипа (.app.with-chats) */
  withChats?: boolean;
}

export function shellClasses(input: ShellClassInput): string {
  if (input.design2027) {
    // .app / .app.with-chats — как в прототипе v9 (строки 434 / 175 / 247).
    // app-shell оставляем как стабильный e2e-хук входа, стили задаёт .app.
    return input.withChats ? "app app-shell with-chats" : "app app-shell";
  }
  const base = input.threadMode ? "mini-shell app-shell thread-mode" : "mini-shell app-shell";
  return base;
}

/** W9.1: колонка «Чаты» в 4-колоночном десктопе (только при design2027). */
export function chatsColumnHtml(inner: string, enabled: boolean): string {
  return enabled ? `<aside class="chats" aria-label="Чаты">${inner}</aside>` : "";
}
