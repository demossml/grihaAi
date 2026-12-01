/**
 * U10 — onboarding handlers: add a firm / bind a chat without SQL.
 *
 * Pure-ish orchestration over WorkspaceService with an explicit owner/admin
 * guard. No bot creation, no forum conversion, no messages to foreign chats.
 */
import type { WorkspaceService, Workspace, ChatBinding } from "./WorkspaceService.js";

export interface OnboardingDeps {
  canManage: (userId: string) => Promise<boolean>;
  svc: WorkspaceService;
}

export interface OnboardingResult {
  ok: boolean;
  reason?: "no-user" | "forbidden" | "invalid";
  text: string;
  workspaceId?: string;
  chatId?: string;
}

const CHAT_ID_RE = /^-?\d{3,}$/;

export function normalizeChatId(raw: string | undefined): string | undefined {
  const value = String(raw ?? "").trim();
  return CHAT_ID_RE.test(value) ? value : undefined;
}

async function guard(
  userId: string | undefined,
  deps: OnboardingDeps,
): Promise<OnboardingResult | null> {
  if (!userId) return { ok: false, reason: "no-user", text: "Нет контекста пользователя." };
  if (!(await deps.canManage(userId))) {
    return {
      ok: false,
      reason: "forbidden",
      text: "Управлять workspace может только владелец или админ.",
    };
  }
  return null;
}

export async function createWorkspaceHandler(
  input: { userId?: string; name?: string },
  deps: OnboardingDeps,
): Promise<OnboardingResult> {
  const denied = await guard(input.userId, deps);
  if (denied) return denied;
  const name = String(input.name ?? "").trim();
  if (!name) return { ok: false, reason: "invalid", text: "Нужно название фирмы." };
  const existing = deps.svc.list().find((w) => w.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    return {
      ok: false,
      reason: "invalid",
      text: `Workspace «${existing.name}» уже есть (${existing.id}).`,
      workspaceId: existing.id,
    };
  }
  const ws = deps.svc.create(name);
  return {
    ok: true,
    text: [
      `Workspace создан: ${ws.name} (${ws.id}).`,
      "Дальше: добавь бота в рабочий чат/канал и вызови workspace_bind_chat с этим id.",
    ].join("\n"),
    workspaceId: ws.id,
  };
}

export async function bindChatHandler(
  input: { userId?: string; chatId?: string; workspaceId?: string; chatTitle?: string },
  deps: OnboardingDeps,
): Promise<OnboardingResult> {
  const denied = await guard(input.userId, deps);
  if (denied) return denied;
  const chatId = normalizeChatId(input.chatId);
  if (!chatId) {
    return {
      ok: false,
      reason: "invalid",
      text: "Некорректный chatId: нужен числовой Telegram id (например -1001234567890).",
    };
  }
  const workspaceId = String(input.workspaceId ?? "").trim();
  if (!workspaceId) return { ok: false, reason: "invalid", text: "Нужен workspaceId." };
  const ws = deps.svc.get(workspaceId);
  if (!ws) {
    return { ok: false, reason: "invalid", text: `Workspace ${workspaceId} не найден.` };
  }
  const binding = deps.svc.bindChat({
    chatId,
    workspaceId,
    ...(input.chatTitle ? { chatTitle: String(input.chatTitle).trim().slice(0, 120) } : {}),
  });
  return {
    ok: true,
    text: `Чат ${chatId} привязан к ${ws.name} (${ws.id}).`,
    workspaceId: ws.id,
    chatId: binding.chatId,
  };
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  status: string;
  chats: Array<{ chatId: string; chatTitle?: string }>;
  skillsConfigured: boolean;
}

export async function listWorkspacesHandler(
  input: { userId?: string },
  deps: OnboardingDeps,
): Promise<OnboardingResult & { workspaces?: WorkspaceSummary[] }> {
  const denied = await guard(input.userId, deps);
  if (denied) return denied;
  const workspaces: WorkspaceSummary[] = deps.svc.list().map((ws) => ({
    id: ws.id,
    name: ws.name,
    status: ws.status,
    chats: deps.svc.listBindings(ws.id).map((b: ChatBinding) => ({
      chatId: b.chatId,
      ...(b.chatTitle ? { chatTitle: b.chatTitle } : {}),
    })),
    skillsConfigured: deps.svc.listSkills(ws.id).length > 0,
  }));
  const lines =
    workspaces.length === 0
      ? ["Workspace пока нет — создай первый через workspace_create."]
      : [
          `Workspace: ${workspaces.length}`,
          ...workspaces.map((ws) => {
            const chats = ws.chats.length
              ? ws.chats.map((c) => `${c.chatTitle ?? "без названия"} (${c.chatId})`).join(", ")
              : "чатов нет";
            const skills = ws.skillsConfigured ? "skills: ограничены" : "skills: все";
            return `- ${ws.name} (${ws.id}) — ${chats}; ${skills}`;
          }),
        ];
  return { ok: true, text: lines.join("\n"), workspaces };
}

export async function showWorkspaceHandler(
  input: { userId?: string; workspaceId?: string },
  deps: OnboardingDeps,
): Promise<OnboardingResult> {
  const denied = await guard(input.userId, deps);
  if (denied) return denied;
  const workspaceId = String(input.workspaceId ?? "").trim();
  if (!workspaceId) return { ok: false, reason: "invalid", text: "Нужен workspaceId." };
  const ws: Workspace | undefined = deps.svc.get(workspaceId);
  if (!ws) {
    return { ok: false, reason: "invalid", text: `Workspace ${workspaceId} не найден.` };
  }
  const bindings = deps.svc.listBindings(ws.id);
  const skills = deps.svc.listSkills(ws.id);
  const lines = [
    `Workspace: ${ws.name}`,
    `id: ${ws.id} · статус: ${ws.status}`,
    `Чаты: ${bindings.length}`,
    ...bindings.map((b) => `- ${b.chatTitle ?? "без названия"} (${b.chatId})`),
    skills.length === 0
      ? "Skills: все (legacy)"
      : `Skills: ${skills.filter((s) => s.enabled).map((s) => s.skillId).join(", ") || "только core"}`,
  ];
  return { ok: true, text: lines.join("\n"), workspaceId: ws.id };
}
