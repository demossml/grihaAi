/**
 * Notification policy: notify only when the user's input is needed, unless
 * the user explicitly opts into progress/completion notifications.
 */
export type NotificationKind =
  | "approval_required"
  | "question"
  | "error"
  | "system_update"
  | "turn_completed"
  | "background_done";

export type NotificationPrefs = {
  enabled?: boolean;
  /** When true (default), only kinds that need human input are sent. */
  onlyNeedsInput?: boolean;
  kinds?: Partial<Record<NotificationKind, boolean>>;
};

const NEEDS_INPUT: Readonly<Partial<Record<NotificationKind, true>>> = {
  approval_required: true,
  question: true,
  error: true,
  system_update: true,
};

export function shouldNotify(kind: NotificationKind, prefs: NotificationPrefs = {}): boolean {
  if (prefs.enabled === false) return false;
  const explicit = prefs.kinds?.[kind];
  if (typeof explicit === "boolean") return explicit;
  const onlyNeedsInput = prefs.onlyNeedsInput !== false;
  if (onlyNeedsInput) return NEEDS_INPUT[kind] === true;
  return true;
}
