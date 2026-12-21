import { openSecretaryStore, migrateLegacyApprovals, defaultLegacyApprovalsPath } from "@griha/secretary-data";

const apply = process.argv.includes("--apply");
const store = openSecretaryStore();
try {
  const report = migrateLegacyApprovals(store, { legacyPath: defaultLegacyApprovalsPath(), apply });
  console.log(JSON.stringify(report, null, 2));
  if (report.errors.length > 0) process.exitCode = 1;
} finally {
  store.close();
}
