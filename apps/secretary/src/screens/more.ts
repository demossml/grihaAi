/** "More" screen with capability-gated navigation (pure renderer, Tailwind utilities). */

const buttonClass =
  "inline-flex min-h-11 w-full items-center justify-start gap-2 rounded-xl border border-border bg-card px-3 py-2 text-left text-[13px] font-semibold text-card-foreground shadow-sm transition-all hover:-translate-y-px hover:border-primary/30 hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";

const sectionClass = "rounded-2xl border border-border bg-card p-4 shadow-sm";
const headingClass = "mb-3 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground";

export function moreScreenHtml(input: { canUse: (capability?: string) => boolean; isOwner: boolean }): string {
  const button = (capability: string | undefined, attrs: string, label: string, dot = "•"): string =>
    input.canUse(capability)
      ? `<button class="${buttonClass}" ${attrs}><span class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-[11px] text-primary" aria-hidden="true">${dot}</span><span>${label}</span></button>`
      : "";
  const section = (title: string, items: string[]): string => {
    const visible = items.filter(Boolean);
    return visible.length
      ? `<section class="${sectionClass}"><h2 class="${headingClass}">${title}</h2><div class="grid gap-2 sm:grid-cols-2">${visible.join("")}</div></section>`
      : "";
  };
  return `
    <div class="mx-auto flex max-w-4xl flex-col gap-3">
      <div class="overflow-hidden rounded-2xl border border-primary/20 bg-gradient-to-br from-primary/12 via-card to-warning/10 p-5 shadow-sm">
        <div class="text-[10px] font-bold uppercase tracking-[0.16em] text-primary/80">AI workspace</div>
        <h1 class="mt-1 text-xl font-bold tracking-[-0.04em] text-foreground">Возможности Гриши</h1>
        <p class="mt-1 max-w-2xl text-sm leading-relaxed text-muted-foreground">Чат, голос, агентные действия, память, автоматизации и интеграции — в одном установленном приложении.</p>
        <button class="mt-4 inline-flex min-h-11 items-center gap-2 rounded-xl border border-primary/30 bg-card px-3 text-sm font-semibold text-foreground shadow-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-action="open-command-palette"><span class="text-primary">⌘</span> Поиск и команды <kbd class="ml-1 rounded-md border border-border bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">⌘K</kbd></button>
      </div>
      ${section("AI и автоматизации", [
        button("automation.manage", 'data-action="go-screen" data-screen="automations"', "Автоматизации, цели и прогресс", "↻"),
        button("plan.approve", 'data-action="go-screen" data-screen="plans"', "Планы и профили агентов", "◈"),
        button("hooks.manage", 'data-action="go-screen" data-screen="governance"', "Governance: hooks, plugins, права", "⚙"),
        button("kanban.manage", 'data-action="go-screen" data-screen="workspace-ops"', "Workspace: Kanban, watch, QA", "▦"),
      ])}
      ${section("Данные и интеграции", [
        button("providers.read", 'data-action="go-screen" data-screen="providers"', "Провайдеры и API-ключи", "✦"),
        button("integrations", 'data-action="go-screen" data-screen="connectors"', "Коннекторы (календарь/почта)", "⇄"),
        button("remote.control", 'data-action="go-screen" data-screen="environments"', "Окружения и MCP", "◌"),
        button("chat", 'data-action="go-screen" data-screen="skills"', "Скиллы", "◇"),
        button("chat", 'data-action="go-screen" data-screen="workflows"', "Workflows", "⇢"),
        button("widgets.read", 'data-action="go-screen" data-screen="widgets"', "Виджеты", "▣"),
        button("finance.read", 'data-action="go-screen" data-screen="finance"', "Финансы", "₽"),
        button("usage.read", 'data-action="go-screen" data-screen="traces"', "Рабочие чаты и трейсы", "⌁"),
        button("jobs.read", 'data-action="go-screen" data-screen="jobs"', "Фоновые задачи", "⏱"),
      ])}
      ${section("Контекст и поиск", [
        button("chat", 'data-action="open-search"', "Поиск по всему (Ctrl+K)", "⌕"),
        button("tasks", 'data-action="go-screen" data-screen="digest"', "Сводка дня", "☀"),
        button("chat", 'data-action="new-shared-chat"', "Создать общий чат", "＋"),
        button("approvals.read", 'data-action="go-screen" data-screen="approvals"', "Подтверждения", "✓"),
      ])}
      ${section("Команда и доступ", [
        button("remote.control", 'data-action="go-screen" data-screen="members"', "Участники и права", "♙"),
        button("assignments.read", 'data-action="go-screen" data-screen="assignments"', "Поручения сотрудникам", "↗"),
        button("chat", 'data-action="go-screen" data-screen="devices"', "Устройства и pairing", "▯"),
        input.isOwner ? button("chat", 'data-action="go-screen" data-screen="host"', "Доступ к машине / self-changes", "⌘") : "",
      ])}
      ${section("Система", [
        `<button class="${buttonClass}" data-action="go-screen" data-screen="settings"><span class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-[11px] text-primary" aria-hidden="true">☼</span><span>Настройки</span></button>`,
      ])}
      <div class="rounded-2xl border border-border bg-muted/60 px-4 py-3 text-xs leading-relaxed text-muted-foreground">Гриша-Секретарь: чат, голос, задачи, память, BYOK. Тот же агент, что в Telegram.</div>
    </div>
  `;
}
