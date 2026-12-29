/**
 * AES-256-GCM token vault for per-user connector credentials.
 * Key comes from GRIHA_SECRET_KEY (hashed to 32 bytes) or a local 0600 key file.
 * When GRIHA_MASTER_KEY is present (W7-29) new tokens are encrypted with it, while
 * tokens written earlier with a legacy key remain readable via legacyVaultKeys()
 * (D14 / V4-01). Legacy keys are never deleted.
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

/** Keys that earlier versions may have used to encrypt tokens (D14: read-only fallback). */
export function legacyVaultKeys(env: NodeJS.ProcessEnv = process.env): Buffer[] {
  const keys: Buffer[] = [];
  if (env.GRIHA_SECRET_KEY?.trim()) keys.push(createHash("sha256").update(env.GRIHA_SECRET_KEY).digest());
  try {
    const legacyPath = path.join(getConfigDir(), ".vault-key");
    if (fs.existsSync(legacyPath)) {
      const raw = fs.readFileSync(legacyPath);
      if (raw.length === 32) keys.push(raw);
    }
  } catch {
    /* unreadable legacy key file: keep going without it */
  }
  return keys;
}

export class TokenVault {
  private readonly key: Buffer;
  private readonly legacyKeys: Buffer[];

  constructor(key: Buffer = defaultVaultKey(), legacyKeys: Buffer[] = legacyVaultKeys()) {
    if (key.length !== 32) throw new Error("TokenVault key must be 32 bytes");
    this.key = key;
    this.legacyKeys = legacyKeys.filter((candidate) => candidate.length === 32 && !candidate.equals(key));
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

  private decryptWith(key: Buffer, token: EncryptedToken): string {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(token.iv, "base64"));
    decipher.setAuthTag(Buffer.from(token.tag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(token.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
  }

  /** Decrypt with the current key first, then with keys left over from before GRIHA_MASTER_KEY (D14). */
  decryptWithSource(token: EncryptedToken): { plaintext: string; legacy: boolean } {
    try {
      return { plaintext: this.decryptWith(this.key, token), legacy: false };
    } catch (primaryError) {
      for (const key of this.legacyKeys) {
        try {
          return { plaintext: this.decryptWith(key, token), legacy: true };
        } catch {
          /* try the next legacy key */
        }
      }
      throw primaryError;
    }
  }

  decrypt(token: EncryptedToken): string {
    return this.decryptWithSource(token).plaintext;
  }

  /** Re-encrypt a token that was written with a legacy key, so it is stored under the current key. */
  reencrypt(token: EncryptedToken): EncryptedToken {
    const { plaintext } = this.decryptWithSource(token);
    return this.encrypt(plaintext);
  }
}
