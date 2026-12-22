import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  APP_TIMEZONE_DEFAULT,
  addTimeInTimeZone,
  appTimeZone,
  startOfDayInTimeZone,
  startOfMonthInTimeZone,
} from "./time.js";
import { looksLikeSecretText } from "./secret-patterns.js";
import { DEFAULT_TIMEZONE, detectGrishaAddress, nowIso } from "./index.js";

const originalTz = process.env.GRIHA_TZ;
afterEach(() => {
  if (originalTz === undefined) delete process.env.GRIHA_TZ;
  else process.env.GRIHA_TZ = originalTz;
});

describe("timezone time helpers", () => {
  it("resolves the app timezone and day/month boundaries", () => {
    delete process.env.GRIHA_TZ;
    assert.equal(appTimeZone(), APP_TIMEZONE_DEFAULT);
    process.env.GRIHA_TZ = " UTC ";
    assert.equal(appTimeZone(), "UTC");
    process.env.GRIHA_TZ = "   ";
    assert.equal(appTimeZone(), APP_TIMEZONE_DEFAULT);

    const utcNoon = new Date("2026-03-15T12:34:56.789Z");
    assert.equal(startOfDayInTimeZone(utcNoon, "UTC").toISOString(), "2026-03-15T00:00:00.000Z");
    assert.equal(startOfMonthInTimeZone(utcNoon, "UTC").toISOString(), "2026-03-01T00:00:00.000Z");

    // Moscow is UTC+3; 2026-03-15T22:30Z is already 2026-03-16 local time.
    assert.equal(startOfDayInTimeZone(new Date("2026-03-15T22:30:00.000Z"), "Europe/Moscow").toISOString(), "2026-03-15T21:00:00.000Z");
    assert.equal(startOfMonthInTimeZone(new Date("2026-03-15T22:30:00.000Z"), "Europe/Moscow").toISOString(), "2026-02-28T21:00:00.000Z");

    // DST transition in New York: March 8 2026 switches to EDT.
    assert.equal(startOfDayInTimeZone(new Date("2026-03-08T12:00:00.000Z"), "America/New_York").toISOString(), "2026-03-08T05:00:00.000Z");
  });

  it("adds days and months with clamping and DST-safe offsets", () => {
    assert.equal(addTimeInTimeZone("not-a-date", { days: 1 }), undefined);
    assert.equal(
      addTimeInTimeZone("2026-01-31T10:20:30.000Z", { months: 1 }, "UTC"),
      "2026-02-28T10:20:30.000Z",
    );
    assert.equal(
      addTimeInTimeZone("2024-01-31T10:20:30.000Z", { months: 1 }, "UTC"),
      "2024-02-29T10:20:30.000Z",
    );
    assert.equal(
      addTimeInTimeZone("2026-12-31T23:00:00.000Z", { days: 1 }, "UTC"),
      "2027-01-01T23:00:00.000Z",
    );
    assert.equal(
      addTimeInTimeZone("2026-03-07T12:00:00.000Z", { days: 1 }, "America/New_York"),
      "2026-03-08T11:00:00.000Z",
    );
    assert.equal(
      addTimeInTimeZone("2026-01-15T10:00:00.000Z", { months: -1, days: 2 }, "UTC"),
      "2025-12-17T10:00:00.000Z",
    );
    assert.equal(
      addTimeInTimeZone("2026-01-15T10:00:00.000Z", {}, "UTC"),
      "2026-01-15T10:00:00.000Z",
    );
  });
});

describe("secret text patterns", () => {
  it("detects credential-like text and ignores ordinary prose", () => {
    assert.equal(looksLikeSecretText("sk-abcdef123456"), true);
    assert.equal(looksLikeSecretText("scx_abcdef123"), true);
    assert.equal(looksLikeSecretText("agt_abcdef123"), true);
    assert.equal(looksLikeSecretText("api key: abc"), true);
    assert.equal(looksLikeSecretText("password"), true);
    assert.equal(looksLikeSecretText("введите пароль"), true);
    assert.equal(looksLikeSecretText("Bearer abcdefghijklmnop"), true);
    assert.equal(looksLikeSecretText("-----BEGIN RSA PRIVATE KEY-----"), true);
    assert.equal(looksLikeSecretText("token: abcd"), true);
    assert.equal(looksLikeSecretText("pin=1234"), true);
    assert.equal(looksLikeSecretText("A1b2C3d4E5f6G7h8I9j0K1l2M3n4"), true);
    assert.equal(looksLikeSecretText("обычный текст про продажи за сегодня"), false);
  });
});

describe("address and default timezone helpers", () => {
  it("detects Grisha addressing variants and strips prefix", () => {
    assert.equal(DEFAULT_TIMEZONE, "Europe/Moscow");
    assert.equal(nowIso(() => new Date("2026-01-01T00:00:00Z")), "2026-01-01T00:00:00.000Z");
    assert.deepEqual(detectGrishaAddress("Гриша, привет"), { addressed: true, cleaned: "привет" });
    assert.deepEqual(detectGrishaAddress("Гриша?"), { addressed: true, cleaned: "Гриша?" });
    assert.deepEqual(detectGrishaAddress("Гриша."), { addressed: true, cleaned: "Гриша." });
    assert.deepEqual(detectGrishaAddress("Гриша: сделай"), { addressed: true, cleaned: "сделай" });
    assert.deepEqual(detectGrishaAddress("@griha test"), { addressed: true, cleaned: "test" });
    assert.deepEqual(detectGrishaAddress("гришечка привет"), { addressed: false, cleaned: "гришечка привет" });
    assert.deepEqual(detectGrishaAddress("  без обращения  "), { addressed: false, cleaned: "  без обращения  " });
  });
});
