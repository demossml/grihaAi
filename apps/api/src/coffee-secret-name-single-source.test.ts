import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("V4-27 COFFEE_AGENT_SECRET_NAME single source", () => {
  it("is declared only in coffee-secret.ts and imported by worker.ts", () => {
    const worker = fs.readFileSync(path.join(ROOT, "apps/api/src/app/turns/worker.ts"), "utf8");
    const secret = fs.readFileSync(path.join(ROOT, "apps/api/src/app/turns/coffee-secret.ts"), "utf8");
    assert.match(secret, /export const COFFEE_AGENT_SECRET_NAME = "API_APP_67COFFEE_RU"/);
    assert.equal(/export const COFFEE_AGENT_SECRET_NAME\b/.test(worker), false);
    assert.equal(/^const COFFEE_AGENT_SECRET_NAME\b/m.test(worker), false);
    assert.match(worker, /import \{ COFFEE_AGENT_SECRET_NAME \} from "\.\/coffee-secret\.js"/);
  });
});
