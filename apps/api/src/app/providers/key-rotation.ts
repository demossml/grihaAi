import type { SecretaryStore } from "@griha/secretary-data";
import { decryptSecret, encryptSecret, providerKeyAad } from "@griha/providers";
import { appSecretAad, decryptAppSecret, encryptAppSecret } from "@griha/secretary-core";

export interface RotationResult {
  providers: number;
  connectors: number;
  appSecrets: number;
  errors: Array<{ entity: string; id: string; error: string }>;
}

/** Re-encrypt BYOK provider keys and OAuth connector tokens with a new master key. */
export function rotateMasterKey(store: SecretaryStore, oldKey: Buffer, newKey: Buffer): RotationResult {
  const result: RotationResult = { providers: 0, connectors: 0, appSecrets: 0, errors: [] };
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
  // CFG-01/SEC-02: app_secrets are encrypted with the same master key (AAD: app-secret:<tenant>:<user>:<name>).
  const rotateAppSecrets = store.db.transaction(() => {
    const rows = store.db
      .prepare(`SELECT id, tenant_id, user_id, name, ciphertext FROM app_secrets`)
      .all() as Array<{ id: string; tenant_id: string; user_id: string; name: string; ciphertext: string }>;
    let rotated = 0;
    for (const row of rows) {
      try {
        const aad = appSecretAad(row.tenant_id, row.user_id, row.name);
        const ciphertext = encryptAppSecret(decryptAppSecret(row.ciphertext, oldKey, aad), newKey, aad);
        store.db
          .prepare(`UPDATE app_secrets SET ciphertext = ?, updated_at = ? WHERE id = ?`)
          .run(ciphertext, new Date().toISOString(), row.id);
        store.appendAudit({
          tenantId: row.tenant_id,
          userId: row.user_id,
          action: "security.master_key.rotate",
          targetType: "app_secret",
          targetId: row.name,
          meta: { entity: "app_secret" },
        });
        rotated += 1;
      } catch (error) {
        result.errors.push({ entity: "app_secret", id: row.id, error: error instanceof Error ? error.name : "rotation_error" });
      }
    }
    return rotated;
  });
  result.appSecrets = rotateAppSecrets();
  return result;
}
