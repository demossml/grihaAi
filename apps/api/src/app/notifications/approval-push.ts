import type { NotificationRecord } from "@griha/secretary-core";

export const APPROVAL_PUSH_ACTIONS = [
  { action: "approve", title: "Одобрить" },
  { action: "reject", title: "Отклонить" },
] as const;

export function buildApprovalNotification(input: {
  approvalId: string;
  turnId: string;
  toolName: string;
  risk?: string;
}): Pick<NotificationRecord, "kind" | "channels" | "payload"> {
  return {
    kind: "approval",
    channels: ["webpush"],
    payload: {
      title: "Нужно подтверждение",
      body: `${input.toolName} ожидает подтверждения${input.risk ? ` · риск: ${input.risk}` : ""}`.slice(0, 160),
      url: "/app/",
      tag: `approval:${input.approvalId}`,
      requireInteraction: true,
      actions: APPROVAL_PUSH_ACTIONS.map((item) => ({ ...item })),
      data: { approvalId: input.approvalId, turnId: input.turnId },
    },
  };
}
