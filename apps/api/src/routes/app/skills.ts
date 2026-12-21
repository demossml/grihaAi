import { Hono } from "hono";
import { discoverSkills } from "@griha/skills";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

export function createSkillRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  app.get("/", async (c) => {
    try {
      const user = appUser(c);
      const skills = await discoverSkills();
      const settings = store.listSkillSettings(user.id);
      return c.json({
        ok: true,
        skills: skills.map((skill) => ({
          name: skill.name,
          description: skill.description,
          enabled: settings[skill.name] ?? true,
          ...(skill.version ? { version: skill.version } : {}),
          ...(skill.tags?.length ? { tags: skill.tags } : {}),
          ...(skill.commands?.length ? { commands: skill.commands } : {}),
          ...(skill.autoCreated ? { autoCreated: true } : {}),
        })),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  app.patch("/:name", async (c) => {
    try {
      const user = appUser(c);
      const name = c.req.param("name");
      const skills = await discoverSkills();
      if (!skills.some((skill) => skill.name === name)) throw new AppError(404, "skill_not_found");
      const body: unknown = await c.req.json().catch(() => null);
      if (!body || typeof body !== "object" || !("enabled" in body) || typeof body.enabled !== "boolean") {
        throw new AppError(400, "enabled_boolean_required");
      }
      store.setSkillEnabled(user.id, name, body.enabled);
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "skill.toggle",
        targetType: "skill",
        targetId: name,
        meta: { enabled: body.enabled },
      });
      return c.json({ ok: true, skill: { name, enabled: body.enabled } });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  return app;
}
