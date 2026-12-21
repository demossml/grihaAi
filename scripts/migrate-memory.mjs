import { openSecretaryStore, migrateLegacyMemory, defaultLegacyMemoryPath } from "@griha/secretary-data";

const apply = process.argv.includes("--apply");
const store = openSecretaryStore();
try {
  const report = migrateLegacyMemory(store, { legacyPath: defaultLegacyMemoryPath(), apply });
  console.log(JSON.stringify(report, null, 2));
  if (report.errors.length > 0) process.exitCode = 1;
} finally {
  store.close();
}
