import { Hono } from "hono";
import { requireAuth } from "../auth.js";
import type { ControlPlaneProvider } from "../types.js";

/**
 * Owner control-plane endpoints: status, durable turns, learning proposals
 * (approve/reject), approvals and update backups. All routes require the
 * admin API key. Secrets are never returned.
 */
export function control(provider: ControlPlaneProvider, apiKey?: string): Hono {
  const app = new Hono();
  app.use("*", requireAuth(apiKey));

  app.get("/status", async (c) => c.json(await provider.getControlStatus()));
  app.get("/turns", async (c) => c.json({ turns: await provider.listTurns() }));
  app.get("/approvals", async (c) => c.json({ approvals: await provider.listApprovals() }));
  app.get("/backups", async (c) => c.json({ backups: await provider.listBackups() }));

  app.get("/learning/proposals", async (c) =>
    c.json({ proposals: await provider.listLearningProposals() }),
  );

  app.post("/learning/proposals/:id/:action", async (c) => {
    const action = c.req.param("action");
    if (action !== "approve" && action !== "reject") {
      return c.json({ ok: false, error: "action must be approve or reject" }, 400);
    }
    const result = await provider.decideLearningProposal(c.req.param("id"), action);
    if (!result.ok) {
      const status = result.error === "not found" ? 404 : 409;
      return c.json(result, status);
    }
    return c.json(result);
  });

  return app;
}
