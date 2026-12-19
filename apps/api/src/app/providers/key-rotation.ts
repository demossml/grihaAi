import type { SecretaryStore } from "@griha/secretary-data";
import { decryptSecret, encryptSecret, providerKeyAad } from "@griha/providers";

export interface RotationResult {
  providers: number;
  connectors: number;
  errors: Array<{ entity: string; id: string; error: string }>;
}

/** Re-encrypt BYOK provider keys and OAuth connector tokens with a new master key. */
export function rotateMasterKey(store: SecretaryStore, oldKey: Buffer, newKey: Buffer): RotationResult {
  const result: RotationResult = { providers: 0, connectors: 0, errors: [] };
  if (oldKey.length !== 32 || newKey.length !== 32) {
    throw new Error("oldKey and newKey must be 32-byte buffers");
  }
  for (const provider of store.listAllProviders()) {
    if (!provider.apiKeyEncrypted) continue;
    try {
      const plain = decryptSecret(provider.apiKeyEncrypted, oldKey, providerKeyAad(provider.tenantId, provider.userId, "provider"));
      const encrypted = encryptSecret(plain, newKey, providerKeyAad(provider.tenantId, provider.userId, "provider"));
      store.updateProvider(provider.id, { apiKeyEncrypted: encrypted });
      result.providers += 1;
    } catch (error) {
      result.errors.push({ entity: "provider", id: provider.id, error: error instanceof Error ? error.name : "rotation_error" });
    }
  }
  for (const connector of store.listAllConnectors()) {
    if (!connector.accessTokenEncrypted && !connector.refreshTokenEncrypted) continue;
    try {
      const aad = providerKeyAad(connector.tenantId, connector.userId, `connector:${connector.provider}`);
      const access = connector.accessTokenEncrypted
        ? encryptSecret(decryptSecret(connector.accessTokenEncrypted, oldKey, aad), newKey, aad)
        : undefined;
      const refresh = connector.refreshTokenEncrypted
        ? encryptSecret(decryptSecret(connector.refreshTokenEncrypted, oldKey, aad), newKey, aad)
        : undefined;
      store.upsertConnector({
        tenantId: connector.tenantId,
        userId: connector.userId,
        provider: connector.provider,
        status: connector.status,
        scopes: connector.scopes,
        ...(access ? { accessTokenEncrypted: access } : {}),
        ...(refresh ? { refreshTokenEncrypted: refresh } : {}),
        ...(connector.tokenExpiresAt ? { tokenExpiresAt: connector.tokenExpiresAt } : {}),
        ...(connector.accountLabel ? { accountLabel: connector.accountLabel } : {}),
      });
      result.connectors += 1;
    } catch (error) {
      result.errors.push({ entity: "connector", id: connector.id, error: error instanceof Error ? error.name : "rotation_error" });
    }
  }
  return result;
}
