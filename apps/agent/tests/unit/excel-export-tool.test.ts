import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { detectFormatIntent } from "../../src/runtime/routing/format-intent.js";
import { setRequestedFormat, clearRequestedFormat } from "../../src/utils/telegram/output-format.js";
import { takeSessionFileRecord } from "../../src/utils/telegram/session-files.js";

interface CapturedTool {
  name: string;
  execute: (
    id: string,
    params: Record<string, unknown>,
    signal: unknown,
    onUpdate: unknown,
    ctx: unknown,
  ) => Promise<{ content: Array<{ type: string; text?: string }>; details?: { path?: string; error?: string } }>;
}

const SESSION = "sess-excel-tool";
let tmpHome = "";
const tools = new Map<string, CapturedTool>();

before(async () => {
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "excel-tool-home-"));
  process.env.HOME = tmpHome;
  const mod = await import("../../.pi/extensions/excel-export/index.js");
  const pi = {
    registerTool: (t: unknown) => {
      const tool = t as CapturedTool;
      tools.set(tool.name, tool);
    },
  } as unknown as ExtensionAPI;
  mod.default(pi);
});

after(() => {
  clearRequestedFormat(SESSION);
  takeSessionFileRecord(SESSION);
  if (tmpHome) fs.rmSync(tmpHome, { recursive: true, force: true });
});

function ctx() {
  return { sessionManager: { getSessionId: () => SESSION } };
}

describe("excel-export skill", () => {
  it("направляет Excel-запрос в xlsx-инструменты и запрещает PDF", () => {
    const skillPath = path.resolve(process.cwd(), "../../packages/skills/skills/excel-export/SKILL.md");
    const text = fs.readFileSync(skillPath, "utf8");
    assert.match(text, /export_expenses_excel/);
    assert.match(text, /export_excel/);
    assert.match(text, /PDF в ответ на просьбу про Excel — запрещён/);
    assert.match(text, /SUMIF/);
    assert.match(text, /Не вызывай `send_file`/);
  });
});

describe("export_excel tool", () => {
  it("заблокирован, если пользователь просил PDF (контракт формата)", async () => {
    const tool = tools.get("export_excel");
    assert.ok(tool, "export_excel не зарегистрирован");
    setRequestedFormat(SESSION, detectFormatIntent("пришли pdf отчёт"));
    const res = await tool!.execute(
      "c1",
      {
        title: "Данные",
        sheets: [
          {
            name: "Лист",
            columns: [{ key: "a", header: "A" }],
            rows: [{ a: "x" }],
          },
        ],
      },
      null,
      null,
      ctx(),
    );
    assert.equal(res.details?.error, "FORMAT_GUARD");
    assert.match(res.content[0].text ?? "", /заблокирована/);
  });

  it("создаёт xlsx по запросу Excel и регистрирует файл для доставки", async () => {
    const tool = tools.get("export_excel");
    assert.ok(tool);
    setRequestedFormat(SESSION, detectFormatIntent("скинь таблицу в Excel"));
    const res = await tool!.execute(
      "c2",
      {
        title: "Расходы",
        fileName: "Расходы",
        sheets: [
          {
            name: "Данные",
            columns: [
              { key: "name", header: "Название", type: "text" },
              { key: "amount", header: "Сумма", type: "money" },
            ],
            rows: [
              { name: "Цемент", amount: 1000 },
              { name: "Песок", amount: 500 },
            ],
            totals: true,
          },
        ],
      },
      null,
      null,
      ctx(),
    );
    assert.equal(res.details?.error, undefined);
    const filePath = res.details?.path;
    assert.ok(filePath && fs.existsSync(filePath));
    assert.ok(filePath!.endsWith(".xlsx"));
    assert.equal(fs.readFileSync(filePath!).subarray(0, 2).toString("latin1"), "PK");

    const sessionFile = takeSessionFileRecord(SESSION);
    assert.equal(sessionFile?.filePath, filePath);
    clearRequestedFormat(SESSION);
  });

  it("пустые строки → отказ без файла", async () => {
    const tool = tools.get("export_excel");
    assert.ok(tool);
    clearRequestedFormat(SESSION);
    const res = await tool!.execute(
      "c3",
      {
        title: "Пусто",
        sheets: [{ name: "Лист", columns: [{ key: "a", header: "A" }], rows: [] }],
      },
      null,
      null,
      ctx(),
    );
    assert.equal(res.details?.error, "EMPTY_EXPORT");
  });
});
