/** "More" screen: everyday tools for everyone, admin console for owners/admins. */

const buttonClass =
  "inline-flex min-h-11 w-full items-center justify-start gap-2 rounded-xl border border-border bg-card px-3 py-2 text-left text-[13px] font-semibold text-card-foreground shadow-sm transition-all hover:-translate-y-px hover:border-primary/30 hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";

const sectionClass = "rounded-2xl border border-border bg-card p-4 shadow-sm";
const headingClass = "mb-3 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground";

export function moreScreenHtml(input: { canUse: (capability?: string) => boolean; isOwner: boolean; isAdmin: boolean }): string {
  const button = (capability: string | undefined, attrs: string, label: string, dot = "•"): string =>
    input.canUse(capability)
      ? `<button class="${buttonClass}" ${attrs}><span class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-[11px] text-primary" aria-hidden="true">${dot}</span><span>${label}</span></button>`
      : "";
  const adminButton = (capability: string | undefined, attrs: string, label: string, dot = "•"): string =>
    input.isAdmin ? button(capability, attrs, label, dot) : "";
  const section = (title: string, items: string[], note = ""): string => {
    const visible = items.filter(Boolean);
    return visible.length
      ? `<section class="${sectionClass}"><h2 class="${headingClass}">${title}</h2>${note ? `<p class="mb-3 text-xs leading-relaxed text-muted-foreground">${note}</p>` : ""}<div class="grid gap-2 sm:grid-cols-2">${visible.join("")}</div></section>`
      : "";
  };
  return `
    <div class="mx-auto flex max-w-4xl flex-col gap-3">
      <div class="overflow-hidden rounded-2xl border border-primary/20 bg-gradient-to-br from-primary/12 via-card to-warning/10 p-5 shadow-sm">
        <div class="text-[10px] font-bold uppercase tracking-[0.16em] text-primary/80">AI workspace</div>
        <h1 class="mt-1 text-xl font-bold tracking-[-0.04em] text-foreground">Возможности Гриши</h1>
        <p class="mt-1 max-w-2xl text-sm leading-relaxed text-muted-foreground">Чат, голос, задачи, память и подключения — в одном установленном приложении.</p>
        <button class="mt-4 inline-flex min-h-11 items-center gap-2 rounded-xl border border-primary/30 bg-card px-3 text-sm font-semibold text-foreground shadow-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-action="open-command-palette"><span class="text-primary">⌘</span> Поиск и команды <kbd class="ml-1 rounded-md border border-border bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">⌘K</kbd></button>
      </div>
      ${section("Инструменты", [
        button("tasks", 'data-action="go-screen" data-screen="tasks"', "Задачи", "✓"),
        button("memory.read", 'data-action="go-screen" data-screen="memory"', "Память", "◈"),
        button("widgets.read", 'data-action="go-screen" data-screen="widgets"', "Мои страницы", "▣"),
        button("integrations", 'data-action="go-screen" data-screen="connectors"', "Календарь и почта", "⇄"),
        button("finance.read", 'data-action="go-screen" data-screen="finance"', "Финансы", "₽"),
        button("tasks", 'data-action="go-screen" data-screen="digest"', "Сводка дня", "☀"),
        button("chat", 'data-action="go-screen" data-screen="action-center"', "Центр действий", "◉"),
        button("chat", 'data-action="go-screen" data-screen="inbox"', "Входящие запросы", "✉"),
        button("chat", 'data-action="open-search"', "Поиск по всему", "⌕"),
        button("chat", 'data-action="new-shared-chat"', "Создать общий чат", "＋"),
      ])}
      ${section("Пульт администратора", [
        adminButton("automation.manage", 'data-action="go-screen" data-screen="automations"', "Автоматизации и цели", "↻"),
        adminButton("plan.approve", 'data-action="go-screen" data-screen="plans"', "Планы и профили агентов", "◈"),
        adminButton("hooks.manage", 'data-action="go-screen" data-screen="governance"', "Безопасность и правила", "⚙"),
        adminButton("kanban.manage", 'data-action="go-screen" data-screen="workspace-ops"', "Workspace: Kanban, watch, QA", "▦"),
        adminButton("providers.read", 'data-action="go-screen" data-screen="providers"', "Модель Гриши и API-ключи", "✦"),
        adminButton("remote.control", 'data-action="go-screen" data-screen="environments"', "Окружения и MCP", "◌"),
        adminButton("chat", 'data-action="go-screen" data-screen="skills"', "Скиллы", "◇"),
        adminButton("chat", 'data-action="go-screen" data-screen="workflows"', "Workflows", "⇢"),
        adminButton("usage.read", 'data-action="go-screen" data-screen="traces"', "Рабочие чаты и трейсы", "⌁"),
        adminButton("jobs.read", 'data-action="go-screen" data-screen="jobs"', "Фоновые задачи", "⏱"),
        adminButton("approvals.read", 'data-action="go-screen" data-screen="approvals"', "Подтверждения", "✓"),
        adminButton("remote.control", 'data-action="go-screen" data-screen="members"', "Участники и права", "♙"),
        adminButton("assignments.read", 'data-action="go-screen" data-screen="assignments"', "Поручения сотрудникам", "↗"),
        adminButton("remote.control", 'data-action="go-screen" data-screen="devices"', "Устройства и pairing", "▯"),
        input.isOwner ? adminButton("chat", 'data-action="go-screen" data-screen="host"', "Доступ к машине / self-changes", "⌘") : "",
      ], "Для владельца и администратора: автоматизации, доступы, разработка и диагностика.")}
      ${section("Система", [
        `<button class="${buttonClass}" data-action="go-screen" data-screen="settings"><span class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-[11px] text-primary" aria-hidden="true">☼</span><span>Настройки</span></button>`,
      ])}
      <div class="rounded-2xl border border-border bg-muted/60 px-4 py-3 text-xs leading-relaxed text-muted-foreground">Гриша-Секретарь: чат, голос, задачи, память, BYOK. Тот же агент, что в Telegram.</div>
    </div>
  `;
}
