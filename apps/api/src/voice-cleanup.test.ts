import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";
import { cleanupOrphanVoiceFiles } from "./app/voice/cleanup.js";

describe("voice asset cleanup", () => {
  it("removes old orphan files but keeps referenced, fresh and unrelated files", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-voice-cleanup-"));
    const voiceDir = path.join(home, "voice");
    fs.mkdirSync(voiceDir, { recursive: true });
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000111", "Owner");
      const keepPath = path.join(voiceDir, "va_keep.webm");
      const oldOrphanPath = path.join(voiceDir, "va_orphan_old.webm");
      const freshOrphanPath = path.join(voiceDir, "va_orphan_fresh.webm");
      const unrelatedPath = path.join(voiceDir, "notes.txt");
      for (const file of [keepPath, oldOrphanPath, freshOrphanPath, unrelatedPath]) fs.writeFileSync(file, "voice");
      const oldTime = new Date(Date.now() - 2 * 60 * 60_000);
      fs.utimesSync(oldOrphanPath, oldTime, oldTime);
      fs.utimesSync(unrelatedPath, oldTime, oldTime);
      store.createVoiceAsset({
        id: "va_keep",
        tenantId: owner.tenantId,
        userId: owner.id,
        kind: "input",
        mime: "audio/webm",
        path: keepPath,
        sizeBytes: 5,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });

      const removed = cleanupOrphanVoiceFiles({ voiceDir, store, nowMs: Date.now(), minAgeMs: 60_000 });
      assert.equal(removed, 1);
      assert.equal(fs.existsSync(keepPath), true, "referenced asset must stay");
      assert.equal(fs.existsSync(oldOrphanPath), false, "old orphan must be removed");
      assert.equal(fs.existsSync(freshOrphanPath), true, "fresh orphan is within the grace period");
      assert.equal(fs.existsSync(unrelatedPath), true, "non-voice files must not be touched");
    } finally {
      store.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
