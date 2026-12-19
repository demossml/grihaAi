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
  // Strict chat widgets require a confirmed member (or owner). Token-only
  // access is explicit (`membership: "token"`) for public/non-sensitive pages.
  const membershipPolicy = widget.access.membership ?? "strict";
  const tokenMember =
    widget.access.mode === "chat" &&
    membershipPolicy === "token" &&
    input.launchTokenValid === true &&
    membership === null;
  const isMember = membership?.isMember === true || tokenMember;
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
    } else if (membership && !isMember) {
      reason = "not_chat_member";
    } else if (!membership && membershipPolicy === "strict") {
      reason = "membership_unverified";
    } else if (!membership && !tokenMember) {
      reason = "membership_unverified";
    } else {
      allow = true;
      reason = membership ? "chat_member" : "chat_link";
    }
  }

  const canAct = allow && canPerformAction(input.actionPermission, false, isMember, isAdmin);
  return { allow, reason, isOwner: false, isMember, isAdmin, canAct };
}
