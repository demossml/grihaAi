#!/usr/bin/env tsx
import { openSecretaryStore } from "@griha/secretary-data";

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const apply = args.has("--apply");
  const store = openSecretaryStore();
  try {
    const owners = store.db
      .prepare(`SELECT DISTINCT tenant_id, user_id FROM memory_items`)
      .all() as Array<{ tenant_id?: string; user_id?: string }>;
    let scanned = 0;
    let missing = 0;
    let created = 0;
    for (const owner of owners) {
      const tenantId = String(owner.tenant_id ?? "");
      const userId = String(owner.user_id ?? "");
      if (!tenantId || !userId) continue;
      for (const item of store.listAllMemory(tenantId, userId)) {
        scanned += 1;
        if (store.listMemoryItemRevisions(item.id, tenantId).length > 0) continue;
        missing += 1;
        if (apply) {
          store.saveMemoryItemRevision(item, "backfill");
          created += 1;
        }
      }
    }
    console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", scanned, missing, created }, null, 2));
  } finally {
    store.close();
  }
}

void main();
