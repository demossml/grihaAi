import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertPushApprovalToken, deriveApprovalActionKey, signApprovalAction } from "./app/notifications/approval-action.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("V4-35 / D22 master key rotation and approval tokens", () => {
  it("documents that rotation invalidates pending approval tokens", () => {
    const doc = fs.readFileSync(path.join(ROOT, "docs/SECURITY.md"), "utf8");
    assert.match(doc, /Master key rotation/);
    assert.match(doc, /approval/i);
    assert.match(doc, /ротац|rotation/i);
  });

  it("derived approval key changes after rotation", () => {
    const oldKey = deriveApprovalActionKey(Buffer.alloc(32, 81));
    const newKey = deriveApprovalActionKey(Buffer.alloc(32, 82));
    const nowMs = 1_800_000_000_000;
    const token = signApprovalAction({ approvalId: "apr-1", userId: "u1", tenantId: "t1", expiresAtMs: nowMs + 60_000, secret: oldKey });
    assert.throws(
      () => assertPushApprovalToken({ token, secret: newKey, approvalId: "apr-1", userId: "u1", tenantId: "t1", nowMs }),
      /approval_token_invalid/,
    );
  });
});
