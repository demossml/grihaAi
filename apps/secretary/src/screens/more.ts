/** "More" screen with capability-gated navigation (pure renderer, Tailwind utilities). */

const buttonClass =
  "inline-flex min-h-11 w-full items-center justify-start rounded-md border border-border bg-secondary px-3 py-2 text-left text-sm font-medium text-secondary-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";

export function moreScreenHtml(input: { canUse: (capability?: string) => boolean; isOwner: boolean }): string {
  const button = (capability: string | undefined, attrs: string, label: string): string =>
    input.canUse(capability) ? `<button class="${buttonClass}" ${attrs}>${label}</button>` : "";
  return `
    <div class="space-y-2 rounded-lg border border-border bg-card p-4 text-card-foreground shadow-sm">
      ${button("chat", 'data-action="open-command-palette"', "Команды и поиск (Ctrl+K)")}
      ${button("providers.read", 'data-action="go-screen" data-screen="providers"', "Провайдеры и API-ключи")}
      ${button("approvals.read", 'data-action="go-screen" data-screen="approvals"', "Подтверждения")}
      ${button("automation.manage", 'data-action="go-screen" data-screen="automations"', "Автоматизации, цели и прогресс")}
      ${button("plan.approve", 'data-action="go-screen" data-screen="plans"', "Планы и профили агентов")}
      ${button("hooks.manage", 'data-action="go-screen" data-screen="governance"', "Governance: hooks, plugins, права")}
      ${button("kanban.manage", 'data-action="go-screen" data-screen="workspace-ops"', "Workspace: Kanban, watch, QA")}
      ${button("chat", 'data-action="open-search"', "Поиск по всему (Ctrl+K)")}
      ${button("tasks", 'data-action="go-screen" data-screen="digest"', "Сводка дня")}
      ${button("widgets.read", 'data-action="go-screen" data-screen="widgets"', "Виджеты")}
      ${button("jobs.read", 'data-action="go-screen" data-screen="jobs"', "Фоновые задачи")}
      ${button("usage.read", 'data-action="go-screen" data-screen="traces"', "Рабочие чаты и трейсы")}
      ${button("finance.read", 'data-action="go-screen" data-screen="finance"', "Финансы")}
      ${button("integrations", 'data-action="go-screen" data-screen="connectors"', "Коннекторы (календарь/почта)")}
      ${button("remote.control", 'data-action="go-screen" data-screen="environments"', "Окружения и MCP")}
      ${button("chat", 'data-action="go-screen" data-screen="skills"', "Скиллы")}
      ${button("chat", 'data-action="go-screen" data-screen="workflows"', "Workflows")}
      ${button("chat", 'data-action="go-screen" data-screen="devices"', "Устройства и pairing")}
      ${input.isOwner ? button("chat", 'data-action="go-screen" data-screen="host"', "Доступ к машине / self-changes") : ""}
      ${button("remote.control", 'data-action="go-screen" data-screen="members"', "Участники и права")}
      ${button("assignments.read", 'data-action="go-screen" data-screen="assignments"', "Поручения сотрудникам")}
      ${button("chat", 'data-action="new-shared-chat"', "Создать общий чат")}
      <button class="${buttonClass}" data-action="go-screen" data-screen="settings">Настройки</button>
    </div>
    <div class="mt-3 rounded-lg border border-border bg-muted p-4 text-sm text-muted-foreground">
      Гриша-Секретарь: чат, голос, задачи, память, BYOK. Тот же агент, что в Telegram.
    </div>
  `;
}
