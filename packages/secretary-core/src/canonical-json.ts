/**
 * Canonical JSON and approval action hashing.
 *
 * Canonicalization algorithm adapted from T3 Code
 * (packages/contracts/src/canonicalDigest.ts, MIT, Copyright (c) 2026 T3 Tools Inc).
 * Note: T3's FNV-1a digest is non-cryptographic; approval hashes here use SHA-256.
 */
import { createHash } from "node:crypto";

export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`).join(",")}}`;
}

export function actionHash(input: unknown): string {
  return createHash("sha256").update(canonicalizeJson(input)).digest("hex");
}
