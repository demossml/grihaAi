import { buildDataBoundaryReport } from "../apps/api/src/app/security/data-boundary.js";

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const report = await buildDataBoundaryReport({ showPaths: args.has("--show-paths") });
  if (args.has("--json")) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    for (const finding of report.findings) {
      console.log(`[${finding.severity}] ${finding.id}: ${finding.title} — ${finding.evidence}`);
    }
    console.log(`summary: fail=${report.summary.fail} warn=${report.summary.warn} info=${report.summary.info}`);
  }
  if (args.has("--strict") && (report.summary.fail > 0 || report.summary.warn > 0)) process.exit(1);
}

void main();
