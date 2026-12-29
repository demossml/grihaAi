/**
 * AES-256-GCM token vault for per-user connector credentials.
 * Key comes from GRIHA_SECRET_KEY (hashed to 32 bytes) or a local 0600 key file.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getConfigDir, resolveMasterKey } from "@griha/config";

export interface EncryptedToken {
  ciphertext: string;
  iv: string;
  tag: string;
}

export function defaultVaultKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  if (!env.GRIHA_MASTER_KEY) {
    if (env.GRIHA_SECRET_KEY?.trim()) return createHash("sha256").update(env.GRIHA_SECRET_KEY).digest(); // legacy
    const legacyPath = path.join(getConfigDir(), ".vault-key");
    if (fs.existsSync(legacyPath)) {
      const raw = fs.readFileSync(legacyPath);
      if (raw.length === 32) return raw;
    }
  }
  return resolveMasterKey(env); // GRIHA_MASTER_KEY → master.key → новый ключ
}

export class TokenVault {
  private readonly key: Buffer;

  constructor(key: Buffer = defaultVaultKey()) {
    if (key.length !== 32) throw new Error("TokenVault key must be 32 bytes");
    this.key = key;
  }

  encrypt(plaintext: string): EncryptedToken {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return {
      ciphertext: ciphertext.toString("base64"),
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
    };
  }

  decrypt(token: EncryptedToken): string {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      this.key,
      Buffer.from(token.iv, "base64"),
    );
    decipher.setAuthTag(Buffer.from(token.tag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(token.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
  }
}
