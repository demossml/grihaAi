import { openSecretaryStore } from "@griha/secretary-data";
import { parseMasterKey } from "@griha/providers";
// CFG-02: импорт из исходников API (через tsx), без зависимости от собранного dist.
import { rotateMasterKey } from "../apps/api/src/app/providers/key-rotation.js";

const oldRaw = process.env.GRIHA_MASTER_KEY_OLD?.trim();
const newRaw = process.env.GRIHA_MASTER_KEY_NEW?.trim();
if (!oldRaw || !newRaw) {
  console.error("Set GRIHA_MASTER_KEY_OLD and GRIHA_MASTER_KEY_NEW (base64 32-byte keys).");
  process.exit(2);
}
const oldKey = parseMasterKey(oldRaw);
const newKey = parseMasterKey(newRaw);
const store = openSecretaryStore();
try {
  const result = rotateMasterKey(store, oldKey, newKey);
  console.log(JSON.stringify(result, null, 2));
  // Сводка в stderr, чтобы stdout оставался чистым JSON (CFG-02-тест парсит stdout).
  console.error(`rotate-master-key: providers=${result.providers} connectors=${result.connectors} appSecrets=${result.appSecrets} errors=${result.errors.length}`);
  if (result.errors.length > 0) process.exitCode = 1;
} finally {
  store.close();
}
