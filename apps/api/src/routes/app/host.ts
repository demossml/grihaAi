import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const ProposalSchema = z.object({
  title: z.string().trim().min(1).max(200),
  goal: z.string().trim().min(1).max(5000),
  evolutionInvestigationId: z.string().max(120).optional(),
  baseSha: z.string().min(4).max(80),
  branch: z.string().min(1).max(200),
  worktreePath: z.string().max(500).optional(),
  diffHash: z.string().regex(/^[a-f0-9]{64}$/i, "diffHash must be a SHA-256 hex digest"),
  diffPath: z.string().min(1).max(500),
  commands: z.array(z.unknown()).max(100).optional(),
  tests: z.array(z.unknown()).max(100).optional(),
  packageChanges: z.unknown().optional(),
  riskLevel: z.enum(["low", "medium", "high"]),
});

export function createHostRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/operations", (c) => {
    try {
      const user = appUser(c);
      if (user.role !== "owner") throw new AppError(403, "owner_only");
      const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? "50") || 50));
      return c.json({ ok: true, operations: store.listHostOperations(user.tenantId, user.id, limit) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/proposals", (c) => {
    try {
      const user = appUser(c);
      const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? "50") || 50));
      return c.json({ ok: true, proposals: store.listSelfChangeProposals(user.tenantId, user.id, limit) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/proposals", async (c) => {
    try {
      const user = appUser(c);
      if (user.role !== "owner") throw new AppError(403, "owner_only");
      const parsed = ProposalSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const proposal = store.createSelfChangeProposal({
        tenantId: user.tenantId,
        userId: user.id,
        ...parsed.data,
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "host.self_change.propose", targetType: "self_change", targetId: proposal.id });
      return c.json({ ok: true, proposal }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/proposals/:id", (c) => {
    try {
      const user = appUser(c);
      const proposal = store.getSelfChangeProposal(c.req.param("id"), user.tenantId, user.id);
      if (!proposal) throw new AppError(404, "proposal_not_found");
      return c.json({ ok: true, proposal });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
