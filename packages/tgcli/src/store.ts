import type { TgCliSecretStore, TgCliVaultLike } from "./types.js";

/** Per-user adapter over AppSecretVault; internal tgcli values are reusable secrets. */
export function createTgCliVaultStore(
  vault: TgCliVaultLike,
  tenantId: string,
  userId: string,
): TgCliSecretStore {
  return {
    get(name) {
      try {
        return vault.resolveRef({ tenantId, userId, ref: `secret:${name}` });
      } catch {
        return undefined;
      }
    },
    set(name, value, options) {
      vault.save({
        tenantId,
        userId,
        name,
        value,
        hint: options?.hint ?? "Telegram CLI (tgcli) internal",
        usageMode: "reusable",
      });
    },
    delete(name) {
      return vault.delete(tenantId, userId, name);
    },
  };
}
