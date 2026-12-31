/** Q3: панель комнаты — участники, галки доставки, задачи комнаты. */
import { esc } from "../lib/html.js";

export interface RoomPanelInput {
  members: ReadonlyArray<{ name: string; role?: string }>;
  delivery?: { sent: number; delivered: number; read: number };
  tasks: ReadonlyArray<{ id: string; title: string; status: string; dueDate?: string }>;
}

const STATUS_LABEL: Record<string, string> = { open: "открыто", accepted: "принято", in_progress: "в работе", done: "готово", declined: "отклонено", cancelled: "отменено" };

export function roomPanelHtml(input: RoomPanelInput): string {
  const members = input.members.length === 0
    ? `<div class="insp-empty">Участников пока нет</div>`
    : input.members.slice(0, 12).map((m) => `<div class="insp-row"><span class="rav">${esc(m.name.trim().slice(0, 1).toUpperCase() || "—")}</span><span>${esc(m.name)}</span>${m.role ? `<time>${esc(m.role)}</time>` : ""}</div>`).join("");
  const d = input.delivery ?? { sent: 0, delivered: 0, read: 0 };
  const ticks = `<div class="insp-row"><span>✓ Отправляется</span><time>${d.sent}</time></div><div class="insp-row"><span>✓✓ Доставлено</span><time>${d.delivered}</time></div><div class="insp-row"><span>✓✓ Прочитано</span><time>${d.read}</time></div>`;
  const tasks = input.tasks.length === 0
    ? `<div class="insp-empty">Задач в комнате нет</div>`
    : input.tasks.slice(0, 6).map((t) => `<div class="insp-row"><span>${esc(t.title)}</span><time>${esc(STATUS_LABEL[t.status] ?? t.status)}${t.dueDate ? ` · ${esc(t.dueDate)}` : ""}</time></div>`).join("");
  const grishaRow = `<div class="insp-row"><span class="rav">Г</span><span>Гриша</span><time>+</time></div>`;
  return `<div class="room-panel">
    <div class="inspector-section"><div class="section-title">Участники</div>${members}${grishaRow}</div>
    <div class="inspector-section"><div class="section-title">Какие галочки</div>${ticks}</div>
    <div class="inspector-section"><div class="section-title">Задачи комнаты</div>${tasks}</div>
  </div>`;
}
