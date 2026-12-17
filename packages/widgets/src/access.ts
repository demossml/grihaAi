import type {
  WidgetAccessCheckInput,
  WidgetAccessResult,
  WidgetActionPermission,
} from "./types.js";

function canPerformAction(
  permission: WidgetActionPermission | undefined,
  isOwner: boolean,
  isMember: boolean,
  isAdmin: boolean,
): boolean {
  if (isOwner) return true;
  if (!permission) return true;
  if (permission === "owner") return false;
  if (permission === "chat_admin") return isAdmin;
  return isMember;
}

export function evaluateWidgetAccess(input: WidgetAccessCheckInput): WidgetAccessResult {
  const { widget, viewerUserId } = input;
  const now = input.now ?? new Date();
  const isOwner = input.isOwner ?? widget.ownerUserId === viewerUserId;
  const membership = input.membership ?? null;
  const isMember = membership?.isMember === true;
  const isAdmin = membership?.isAdmin === true;

  if (widget.status === "revoked") {
    return { allow: false, reason: "widget_revoked", isOwner, isMember, isAdmin, canAct: false };
  }
  if (widget.status === "expired" || (widget.expiresAt && Date.parse(widget.expiresAt) <= now.getTime())) {
    return { allow: false, reason: "widget_expired", isOwner, isMember, isAdmin, canAct: false };
  }
  if (widget.status !== "active") {
    return { allow: false, reason: "widget_inactive", isOwner, isMember, isAdmin, canAct: false };
  }
  if (isOwner) {
    return { allow: true, reason: "owner", isOwner: true, isMember, isAdmin, canAct: true };
  }

  const access = widget.access;
  let allow = false;
  let reason = "widget_forbidden";
  if (access.mode === "owner") {
    reason = "owner_only";
  } else if (access.mode === "users") {
    allow = (access.userIds ?? []).includes(viewerUserId);
    reason = allow ? "user_allowlist" : "not_in_allowlist";
  } else if (access.mode === "chat") {
    if (!access.chatId) {
      reason = "chat_not_bound";
    } else if (!input.launchTokenValid) {
      reason = "launch_token_required";
    } else if (!membership) {
      reason = "membership_unverified";
    } else if (!isMember) {
      reason = "not_chat_member";
    } else {
      allow = true;
      reason = "chat_member";
    }
  }

  const canAct = allow && canPerformAction(input.actionPermission, false, isMember, isAdmin);
  return { allow, reason, isOwner: false, isMember, isAdmin, canAct };
}
