import { Hono } from "hono";
import { z } from "zod";
import type { User } from "@griha/secretary-core";
import { AppError, appErrorResponse } from "../errors.js";
import { appUser } from "../auth/middleware.js";
import type { ProviderService } from "./service.js";
import { PROVIDER_DESCRIPTORS, bundledModelCatalog } from "@griha/providers";

const ModelsSchema = z.record(z.string(), z.string().min(1));
const ProviderCreateSchema = z.object({
  kind: z.enum(["deepseek", "openai", "openai_compatible", "ollama", "mock"]),
  label: z.string().max(80).optional(),
  baseUrl: z.string().url().optional(),
  models: ModelsSchema.optional(),
  apiKey: z.string().min(4).optional(),
  enabled: z.boolean().optional(),
  limits: z.object({ rpm: z.number().int().positive().optional(), dailyTokens: z.number().int().positive().optional(), monthlyCostUsd: z.number().nonnegative().optional() }).optional(),
});
const ProviderUpdateSchema = z.object({
  label: z.string().max(80).optional(),
  baseUrl: z.string().url().optional(),
  models: ModelsSchema.optional(),
  apiKey: z.string().min(4).optional(),
  enabled: z.boolean().optional(),
  limits: z.object({ rpm: z.number().int().positive().optional(), dailyTokens: z.number().int().positive().optional(), monthlyCostUsd: z.number().nonnegative().optional() }).optional(),
});

function account(c: { get: (key: "appUser") => User | undefined }): User {
  return appUser(c);
}

export function createProviderRoutes(service: ProviderService): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = account(c);
      return c.json({ ok: true, providers: service.list(user) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/catalog", (c) => {
    try {
      const available = Object.values(PROVIDER_DESCRIPTORS).filter((descriptor) => descriptor.capabilities.implemented);
      return c.json({
        ok: true,
        providers: available,
        catalogs: Object.fromEntries(
          available.map((descriptor) => [descriptor.kind, bundledModelCatalog(descriptor.kind)]),
        ),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = account(c);
      const body = await c.req.json().catch(() => null);
      const parsed = ProviderCreateSchema.safeParse(body);
      if (!parsed.success) throw new AppError(400, "validation_error", { issues: parsed.error.issues.map((i) => i.path.join(".")) });
      const provider = service.create(user, parsed.data);
      return c.json({ ok: true, provider });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/:id", async (c) => {
    try {
      const user = account(c);
      const body = await c.req.json().catch(() => null);
      const parsed = ProviderUpdateSchema.safeParse(body);
      if (!parsed.success) throw new AppError(400, "validation_error");
      return c.json({ ok: true, provider: service.update(user, c.req.param("id"), parsed.data) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:id", (c) => {
    try {
      service.delete(account(c), c.req.param("id"));
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/test", async (c) => {
    try {
      const result = await service.test(account(c), c.req.param("id"));
      return c.json(result);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/activate", (c) => {
    try {
      return c.json({ ok: true, provider: service.activate(account(c), c.req.param("id")) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
