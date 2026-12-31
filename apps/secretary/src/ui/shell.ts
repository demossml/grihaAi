/** W9.1: классы каркаса приложения. Чистая функция — проверяется тестом паритета. */
export interface ShellClassInput {
  design2027: boolean;
  threadMode: boolean;
  /** 2027: 4-колоночная сетка прототипа (.app.with-c) */
  withChats?: boolean;
}

export function shellClasses(input: ShellClassInput): string {
  const base = input.threadMode ? "mini-shell app-shell thread-mode" : "mini-shell app-shell";
  return input.design2027 ? `${base} ph-nav app${input.withChats ? " with-c" : ""}` : base;
}

/** W9.1: колонка «Чаты» в 4-колоночном десктопе (только при design2027). */
export function chatsColumnHtml(inner: string, enabled: boolean): string {
  return enabled ? `<aside class="ph-chats chats" aria-label="Чаты">${inner}</aside>` : "";
}
