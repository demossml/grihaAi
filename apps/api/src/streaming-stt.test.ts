import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LocalStreamingSttProvider, type FinalTranscript } from "./app/voice/live/streaming-stt.js";

const FAKE_SCRIPT = `#!/usr/bin/env python3
import base64, json, sys
buffers = {}
print(json.dumps({"type": "ready", "model": "fake", "partialModel": "fake"}), flush=True)
for raw in sys.stdin:
    line = raw.strip()
    if not line:
        continue
    msg = json.loads(line)
    kind = msg.get("type")
    uid = msg.get("utteranceId", "u")
    if kind == "start":
        buffers[uid] = bytearray()
    elif kind == "audio":
        buffers.setdefault(uid, bytearray()).extend(base64.b64decode(msg.get("pcm", "")))
    elif kind == "partial":
        print(json.dumps({"type": "partial", "utteranceId": uid, "text": "частично", "durationMs": 5}), flush=True)
    elif kind == "end":
        pcm = bytes(buffers.pop(uid, b""))
        print(json.dumps({"type": "final", "utteranceId": uid, "text": "финал " + uid, "language": "ru", "model": "fake", "audioMs": int(len(pcm) / 32), "durationMs": 7}), flush=True)
`;

describe("LocalStreamingSttProvider session", () => {
  it("supports overlapping pending finals, metadata and throttled partial requests", async () => {
    if (spawnSync("python3", ["--version"]).status !== 0) return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-stt-fake-"));
    const script = path.join(dir, "fake_stream.py");
    fs.writeFileSync(script, FAKE_SCRIPT);
    const provider = new LocalStreamingSttProvider({ scriptPath: script, pythonPath: "python3", timeoutMs: 5000 });
    const finals: FinalTranscript[] = [];
    const partials: string[] = [];
    const endpoints: string[] = [];
    const session = provider.createSession({
      onPartial: (id, text) => partials.push(`${id}:${text}`),
      onFinal: (result) => finals.push(result),
      onEndpoint: (id) => endpoints.push(id),
      onError: (error) => assert.fail(error.message),
    });
    try {
      session.startUtterance("u1");
      session.pushAudio(Buffer.alloc(640, 1));
      void session.partial();
      void session.partial();
      const first = session.endUtterance("u1");
      session.startUtterance("u2");
      session.pushAudio(Buffer.alloc(640, 2));
      const second = session.endUtterance("u2");
      const [r1, r2] = await Promise.all([first, second]);
      assert.equal(r1?.utteranceId, "u1");
      assert.equal(r1?.text, "финал u1");
      assert.equal(r1?.model, "fake");
      assert.equal(r1?.audioMs, 20);
      assert.equal(r1?.durationMs, 7);
      assert.equal(r2?.utteranceId, "u2");
      assert.equal(r2?.text, "финал u2");
      assert.deepEqual(endpoints.sort(), ["u1", "u2"]);
      assert.equal(finals.length, 2);
      assert.ok(partials.length <= 1, `expected throttled partial, got ${partials.length}`);
    } finally {
      await session.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
