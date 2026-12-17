import { migrateLegacyTelegramData } from "../src/services/telegram/migrations.js";

const dryRun = process.argv.includes("--dry-run");
const report = migrateLegacyTelegramData({ dryRun });
console.log(JSON.stringify(report, null, 2));
if (report.errors.length > 0) process.exitCode = 1;
