import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { openSecretaryStore } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";

function sse(events: unknown[]): Response {
  const encoder = new TextEncoder();
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(body));
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
}

function tarEntry(name: string, content: Buffer, mode = 0o755): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  header.write(mode.toString(8).padStart(7, "0") + "\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(content.length.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
  header.write("00000000000\0", 136, 12, "ascii");
  header.write("        ", 148, 8, "ascii");
  header.write("0", 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  const padding = Buffer.alloc(Math.ceil(content.length / 512) * 512 - content.length);
  return Buffer.concat([header, content, padding]);
}

function platformAssetName(): string {
  const platform = process.platform === "darwin" ? "darwin" : process.platform === "win32" ? "windows" : "linux";
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  return `fixture-${platform}-${arch}.tar.gz`;
}

describe("PWA worker CLI lifecycle", () => {
  it("prepares via client, gates apply with approval and installs the release", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-cli-worker-"));
    const previousRoot = process.env.GRIHA_CLI_ROOT;
    process.env.GRIHA_CLI_ROOT = path.join(home, "cli");
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000333", "Owner");
      const config = resolveSecretaryConfig({
        enabled: true,
        devMode: true,
        ownerTelegramId: owner.telegramId,
        masterKey: Buffer.alloc(32, 9),
        voiceDir: path.join(home, "voice"),
      });
      const script = `#!/usr/bin/env node
if (process.argv.includes("--version")) { console.log("fixture 1.0.0"); process.exit(0); }
if (process.argv.includes("--help")) { console.log("fixture help"); process.exit(0); }
console.log("ok");
`;
      const archive = gzipSync(Buffer.concat([tarEntry("bin/fixture", Buffer.from(script, "utf8")), Buffer.alloc(1024)]));
      const digest = createHash("sha256").update(archive).digest("hex");
      const assetName = platformAssetName();
      const releaseFetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/repos/acme/fixture")) return new Response(JSON.stringify({ full_name: "acme/fixture" }), { status: 200 });
        if (url.includes("/releases/latest")) {
          return new Response(JSON.stringify({
            tag_name: "v1.0.0",
            assets: [{
              name: assetName,
              browser_download_url: `https://github.com/acme/fixture/releases/download/v1.0.0/${assetName}`,
              digest: `sha256:${digest}`,
            }],
          }), { status: 200 });
        }
        if (url.endsWith(assetName)) return new Response(archive, { status: 200 });
        throw new Error(`unexpected release fetch ${url}`);
      }) as typeof fetch;

      let providerCalls = 0;
      const providerFetch: typeof fetch = async (_input, init) => {
        providerCalls += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as { tools?: Array<{ function: { name: string } }> };
        if (providerCalls === 1) {
          assert.ok(body.tools?.some((tool) => tool.function.name === "cli_install_prepare"), "cli_install_prepare schema must be sent");
          return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_prep", function: { name: "cli_install_prepare", arguments: JSON.stringify({ url: "https://github.com/acme/fixture" }) } }] } }] }]);
        }
        if (providerCalls === 2) {
          return sse([{ choices: [{ delta: { content: "План подготовлен." } }] }, { usage: { prompt_tokens: 10, completion_tokens: 4 } }]);
        }
        if (providerCalls === 3) {
          assert.ok(body.tools?.some((tool) => tool.function.name === "cli_install_apply"), "cli_install_apply schema must be sent");
          const plan = store.listCliInstallPlans(owner.tenantId, owner.id)[0];
          assert.ok(plan);
          const args = { planId: plan.id, planHash: plan.planHash };
          return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_apply", function: { name: "cli_install_apply", arguments: JSON.stringify(args) } }] } }] }]);
        }
        return sse([{ choices: [{ delta: { content: "Установлено." } }] }, { usage: { prompt_tokens: 10, completion_tokens: 4 } }]);
      };
      const providers = new ProviderService(store, config, providerFetch);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
      const worker = new TurnWorker(store, providers, () => new Date(), undefined, undefined, undefined, undefined, releaseFetch);
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "CLI" });
      const prepareTurn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "cli-worker-prep" }).turn;
      store.appendMessage({ conversationId: conv.id, turnId: prepareTurn.id, role: "user", content: "Установи https://github.com/acme/fixture" });
      assert.equal(await worker.tick(), true);
      assert.equal(store.getTurn(prepareTurn.id)?.status, "completed");
      const prepareFinished = store.listEvents(prepareTurn.id, 0).find((event) => event.type === "tool.finished");
      assert.equal(prepareFinished?.payload.ok, true);
      const plans = store.listCliInstallPlans(owner.tenantId, owner.id);
      assert.equal(plans.length, 1);

      const applyTurn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "cli-worker-apply" }).turn;
      store.appendMessage({ conversationId: conv.id, turnId: applyTurn.id, role: "user", content: `Примени cli_install_apply для плана ${plans[0]!.id}` });
      assert.equal(await worker.tick(), true);
      assert.equal(store.getTurn(applyTurn.id)?.status, "waiting_approval");
      const pending = store.listApprovals(owner.tenantId, owner.id, "pending");
      assert.equal(pending.length, 1);
      assert.equal(pending[0]?.toolName, "cli_install_apply");
      assert.equal(store.listCliApps(owner.tenantId, owner.id).length, 0);

      store.decideApproval(pending[0]!.id, owner.tenantId, owner.id, "approve");
      assert.equal(await worker.tick(), true);
      assert.equal(store.getTurn(applyTurn.id)?.status, "completed");
      const apps = store.listCliApps(owner.tenantId, owner.id);
      assert.equal(apps.length, 1);
      assert.equal(apps[0]?.slug, "fixture");
      assert.equal(apps[0]?.status, "awaiting_manifest");
      const applyFinished = store.listEvents(applyTurn.id, 0).filter((event) => event.type === "tool.finished");
      assert.ok(applyFinished.some((event) => event.payload.name === "cli_install_apply" && event.payload.ok === true));
    } finally {
      store.close();
      if (previousRoot === undefined) delete process.env.GRIHA_CLI_ROOT;
      else process.env.GRIHA_CLI_ROOT = previousRoot;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
