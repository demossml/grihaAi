/**
 * R-46: backup → restore drill (in-process, on a temporary copy — never on production data).
 *
 * Usage: npx tsx scripts/restore-drill.ts
 *
 * Seeds a temporary data dir, takes a full backup (apps/agent/scripts/backup.ts:
 * VACUUM INTO + master.key + config + attachments/exports + manifest), restores it into
 * a NEW data dir (like restoring onto a fresh server) and verifies:
 *  - manifest sha256 checksums,
 *  - SQLite quick_check,
 *  - row counts match the pre-backup snapshot,
 *  - master.key / attachments / exports are byte-identical,
 *  - /ready-like store health check passes.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { openSecretaryStore } from "@griha/secretary-data";
import { backupFullState } from "../apps/agent/scripts/backup.js";

function sha256(file: string): string {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function main(): void {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "griha-restore-drill-"));
  const sourceDir = path.join(work, "source", ".grish-ai");
  const restoreDir = path.join(work, "restored", ".grish-ai");
  const failures: string[] = [];
  try {
    fs.mkdirSync(path.join(sourceDir, "attachments"), { recursive: true });
    fs.mkdirSync(path.join(sourceDir, "exports"), { recursive: true });
    fs.writeFileSync(path.join(sourceDir, "master.key"), "drill-master-key-32-bytes-0000000");
    fs.writeFileSync(path.join(sourceDir, "config.json"), JSON.stringify({ version: 1, provider: "deepseek", model: "deepseek-v4-pro" }));
    fs.writeFileSync(path.join(sourceDir, "attachments", "invoice.txt"), "invoice content");
    fs.writeFileSync(path.join(sourceDir, "exports", "report.xlsx"), "fake-xlsx");

    const archive = new Database(path.join(sourceDir, "agent-archive.sqlite"));
    archive.exec("CREATE TABLE archive_items (id TEXT PRIMARY KEY, body TEXT NOT NULL)");
    archive.prepare("INSERT INTO archive_items (id, body) VALUES (?, ?)").run("a1", "legacy archive");
    archive.close();

    const store = openSecretaryStore(path.join(sourceDir, "secretary.sqlite"));
    const owner = store.ensureOwner("777000111", "Owner");
    const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Drill" });
    for (let i = 0; i < 5; i++) store.appendMessage({ conversationId: conv.id, role: i % 2 === 0 ? "user" : "assistant", content: `сообщение ${i}` });
    store.recordUsage({ tenantId: owner.tenantId, userId: owner.id, model: "deepseek-flash", inputTokens: 100, outputTokens: 20, costUsd: 0.001 });
    const before = {
      users: store.listUsers(owner.tenantId).length,
      messages: store.listMessages(conv.id, { limit: 50 }).length,
      conversations: store.listConversations(owner.tenantId, owner.id).length,
    };
    store.close();

    const backupsDir = path.join(sourceDir, "backups");
    fs.mkdirSync(backupsDir, { recursive: true });
    const result = backupFullState(sourceDir, backupsDir);
    if (result.failed.length || result.integrityFailures.length) {
      failures.push(`backup reported failures: ${JSON.stringify({ failed: result.failed, integrity: result.integrityFailures })}`);
    }

    // Restore into a brand-new directory (as on a fresh server).
    fs.mkdirSync(restoreDir, { recursive: true });
    fs.cpSync(result.destination, restoreDir, { recursive: true });
    const manifest = JSON.parse(fs.readFileSync(path.join(result.destination, "manifest.json"), "utf8")) as { checksums: Record<string, string> };
    for (const [rel, expected] of Object.entries(manifest.checksums)) {
      const restored = path.join(restoreDir, rel);
      if (!fs.existsSync(restored)) {
        failures.push(`missing after restore: ${rel}`);
        continue;
      }
      if (sha256(restored) !== expected) failures.push(`checksum mismatch after restore: ${rel}`);
    }

    const restoredArchive = new Database(path.join(restoreDir, "agent-archive.sqlite"), { readonly: true });
    try {
      const row = restoredArchive.prepare("SELECT body FROM archive_items WHERE id = ?").get("a1") as { body?: string } | undefined;
      if (row?.body !== "legacy archive") failures.push(`archive row missing after restore: ${JSON.stringify(row)}`);
    } catch (error) {
      failures.push(`archive database failed to restore: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      restoredArchive.close();
    }

    const restoredStore = openSecretaryStore(path.join(restoreDir, "secretary.sqlite"));
    try {
      const health = restoredStore.healthCheck();
      if (!health.ok) failures.push(`quick_check failed: ${health.error ?? health.quickCheck ?? "unknown"}`);
      const restoredOwner = restoredStore.getUserByTelegramId("777000111");
      if (!restoredOwner) failures.push("owner user missing after restore");
      const restoredConv = restoredOwner ? restoredStore.listConversations(restoredOwner.tenantId, restoredOwner.id)[0] : undefined;
      const after = {
        users: restoredOwner ? restoredStore.listUsers(restoredOwner.tenantId).length : 0,
        messages: restoredConv ? restoredStore.listMessages(restoredConv.id, { limit: 50 }).length : 0,
        conversations: restoredOwner ? restoredStore.listConversations(restoredOwner.tenantId, restoredOwner.id).length : 0,
      };
      if (JSON.stringify(before) !== JSON.stringify(after)) failures.push(`row counts differ: before=${JSON.stringify(before)} after=${JSON.stringify(after)}`);
      const usage = restoredOwner ? restoredStore.getUsageSummary(restoredOwner.tenantId, restoredOwner.id) : undefined;
      if (!usage || usage.today.totalTokens !== 120) failures.push(`usage not restored: ${JSON.stringify(usage?.today)}`);
    } finally {
      restoredStore.close();
    }
    if (fs.readFileSync(path.join(restoreDir, "master.key"), "utf8") !== "drill-master-key-32-bytes-0000000") failures.push("master.key content differs");
    if (fs.readFileSync(path.join(restoreDir, "attachments", "invoice.txt"), "utf8") !== "invoice content") failures.push("attachment content differs");
    if (!fs.existsSync(path.join(restoreDir, "exports", "report.xlsx"))) failures.push("exports file missing");

    if (failures.length > 0) {
      console.error("RESTORE DRILL FAILED:");
      for (const failure of failures) console.error(` - ${failure}`);
      process.exitCode = 1;
      return;
    }
    console.log(`restore drill OK: backup → restore → verify (users=${before.users}, conversations=${before.conversations}, messages=${before.messages}, usage=120 tokens, manifest checksums OK, quick_check ok)`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main();
