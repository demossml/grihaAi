/** Roles and permissions (Roam-style): who may read, propose, review, merge. */
export type Action = "read" | "propose" | "review" | "merge" | "admin";
export type Actor = "owner" | "agent" | "viewer" | "autopilot";

const MATRIX: Record<Actor, Action[]> = {
  owner: ["read", "propose", "review", "merge", "admin"],
  autopilot: ["read", "propose", "review", "merge"],
  agent: ["read", "propose"],
  viewer: ["read"],
};

export function can(actor: Actor, action: Action): boolean {
  return MATRIX[actor]?.includes(action) ?? false;
}

export class RoleGuard {
  constructor(private readonly actor: Actor) {}
  can(action: Action): boolean {
    return can(this.actor, action);
  }
  assert(action: Action): void {
    if (!this.can(action)) throw new Error(`role ${this.actor} is not allowed to ${action}`);
  }
}
