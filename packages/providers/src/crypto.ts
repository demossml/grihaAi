import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** AES-256-GCM secret storage for BYOK provider keys. */
export function generateMasterKey(): string {
  return randomBytes(32).toString("base64");
}

export function parseMasterKey(raw: string): Buffer {
  const key = Buffer.from(raw.trim(), "base64");
  if (key.length !== 32) {
    throw new Error("GRIHA_MASTER_KEY must be base64-encoded 32 bytes");
  }
  return key;
}

export function encryptSecret(plain: string, masterKey: Buffer, aad: string): string {
  if (masterKey.length !== 32) throw new Error("master key must be 32 bytes");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", masterKey, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString("base64");
}

export function decryptSecret(token: string, masterKey: Buffer, aad: string): string {
  if (masterKey.length !== 32) throw new Error("master key must be 32 bytes");
  const buf = Buffer.from(token, "base64");
  if (buf.length < 12 + 16 + 1) throw new Error("encrypted secret is too short");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const data = buf.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", masterKey, iv);
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

export function providerKeyAad(tenantId: string, userId: string, configId: string): string {
  return `${tenantId}:${userId}:${configId}`;
}
