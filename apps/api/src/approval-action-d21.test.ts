import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { assertPushApprovalToken, deriveApprovalActionKey, signApprovalAction } from "./app/notifications/approval-action.js";

describe("V4-34 / D21 push action token is approval-bound and single-use", () => {
  it("claims do not bind a decision; nonce enforces single use", () => {
    const secret = deriveApprovalActionKey(Buffer.alloc(32, 71));
    const nowMs = 1_800_000_000_000;
    const token = signApprovalAction({ approvalId: "apr-1", userId: "u1", tenantId: "t1", expiresAtMs: nowMs + 60_000, secret });
    const claims = JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString("utf8")) as Record<string, unknown>;
    assert.equal("d" in claims, false);
    assert.equal(assertPushApprovalToken({ token, secret, approvalId: "apr-1", userId: "u1", tenantId: "t1", nowMs }).nonce, claims.n);
  });
});
