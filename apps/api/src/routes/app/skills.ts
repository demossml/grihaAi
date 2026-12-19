import { Hono } from "hono";
import { discoverSkills } from "@griha/skills";
import { appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

export function createSkillRoutes(): Hono {
  const app = new Hono();
  app.get("/", async (c) => {
    try {
      appUser(c);
      const skills = await discoverSkills();
      return c.json({
        ok: true,
        skills: skills.map((skill) => ({
          name: skill.name,
          description: skill.description,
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
  return app;
}
