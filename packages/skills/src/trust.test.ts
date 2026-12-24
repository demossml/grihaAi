import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync, sign } from "node:crypto";
import { discoverSkills, skillProvenanceSigningPayload } from "./index.js";

const tempRoots: string[] = [];

afterEach(async () => {
  delete process.env.GRIHA_SKILLS_INDEX_PUBLIC_KEY;
  await Promise.all(tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function writeIndexedSkill(signature: string, provenance: Record<string, unknown>): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "griha-skill-trust-"));
  tempRoots.push(root);
  const dir = path.join(root, "demo");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, "SKILL.md"),
    "---\nname: demo\ndescription: Indexed demo skill\n---\n# Demo\n",
  );
  await fs.writeFile(path.join(dir, ".source.json"), JSON.stringify({ ...provenance, signature }));
  return root;
}

describe("indexed skill trust", () => {
  it("requires a valid Ed25519 signature with GRIHA_SKILLS_INDEX_PUBLIC_KEY", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const publicDer = Buffer.from(publicKey.export({ format: "der", type: "spki" }) as Buffer).toString("base64");
    const provenance = {
      source: "index" as const,
      repo: "trusted/index",
      commit: "abc123",
      path: "skills/demo",
      sha256: "deadbeef",
      inIndex: true,
    };
    const signature = sign(null, Buffer.from(skillProvenanceSigningPayload(provenance), "utf8"), privateKey).toString("base64");
    const root = await writeIndexedSkill(signature, provenance);

    process.env.GRIHA_SKILLS_INDEX_PUBLIC_KEY = publicDer;
    const valid = await discoverSkills(root);
    assert.equal(valid.find((skill) => skill.name === "demo")?.trustTier, "indexed");

    delete process.env.GRIHA_SKILLS_INDEX_PUBLIC_KEY;
    const noKey = await discoverSkills(root);
    assert.equal(noKey.find((skill) => skill.name === "demo")?.trustTier, "unreviewed");

    process.env.GRIHA_SKILLS_INDEX_PUBLIC_KEY = publicDer;
    const tampered = await writeIndexedSkill(
      sign(null, Buffer.from(skillProvenanceSigningPayload({ ...provenance, sha256: "other" }), "utf8"), privateKey).toString("base64"),
      provenance,
    );
    const invalid = await discoverSkills(tampered);
    assert.equal(invalid.find((skill) => skill.name === "demo")?.trustTier, "unreviewed");
  });
});
