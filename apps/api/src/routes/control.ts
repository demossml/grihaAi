import { Hono } from "hono";
import { requireAnyAuth, requireScope } from "../auth.js";
import type { ControlPlaneProvider } from "../types.js";
import type { AuthStore } from "../auth-store.js";

/**
 * Owner control-plane endpoints: status, durable turns, learning proposals
 * (approve/reject), approvals, backups, environment and events.
 *
 * Auth: admin API key OR a scoped bearer session token. Each route declares
 * the scope it needs; `read` covers GETs, approve/reject requires
 * `learning:approve` (or supervised/full).
 */
export function control(
  provider: ControlPlaneProvider,
  apiKey?: string,
  authStore?: AuthStore,
): Hono {
  const app = new Hono();
  app.use("*", requireAnyAuth(apiKey, authStore));

  app.get("/status", requireScope("read"), async (c) => c.json(await provider.getControlStatus()));
  app.get("/turns", requireScope("read"), async (c) => c.json({ turns: await provider.listTurns() }));
  app.get("/approvals", requireScope("read"), async (c) => c.json({ approvals: await provider.listApprovals() }));
  app.get("/backups", requireScope("read"), async (c) => c.json({ backups: await provider.listBackups() }));
  app.get("/usage", requireScope("read"), async (c) =>
    c.json({ usage: provider.listUsage ? await provider.listUsage() : [] }),
  );

  app.get("/learning/proposals", requireScope("read"), async (c) =>
    c.json({ proposals: await provider.listLearningProposals() }),
  );

  app.post("/learning/proposals/:id/:action", requireScope("learning:approve", "supervised"), async (c) => {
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
