import { openSecretaryStore } from "@griha/secretary-data";
import { parseMasterKey } from "@griha/providers";
import { rotateMasterKey } from "../apps/api/dist/app/providers/key-rotation.js";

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
  if (result.errors.length > 0) process.exitCode = 1;
} finally {
  store.close();
}
