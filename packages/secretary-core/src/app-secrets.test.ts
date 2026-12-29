import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  appSecretAad,
  captureSecretsInText,
  containsSecretToken,
  decryptAppSecret,
  encryptAppSecret,
  extractSecretTokens,
  redactSecretTokens,
} from "./app-secrets.js";

describe("app-secrets", () => {
  it("captures a prefixed token with host binding and redacts it", () => {
    const token = "agt_abcdefghijklmnop1234";
    const input = `Вот тебе токен для app.67coffee.ru: ${token}\nПодключайся`;
    const result = captureSecretsInText(input);
    assert.equal(result.secrets.length, 1);
    assert.equal(result.secrets[0]?.token, token);
    assert.equal(result.secrets[0]?.name, "API_APP_67COFFEE_RU");
    assert.equal(result.secrets[0]?.host, "app.67coffee.ru");
    assert.equal(result.text.includes(token), false);
    assert.match(result.text, /\[секрет сохранён: secret:API_APP_67COFFEE_RU\]/);
  });

  it("names unlabelled tokens by hash and supports bare opaque tokens", () => {
    const token = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4";
    assert.deepEqual(extractSecretTokens(`вот ${token}`), [token]);
    const result = captureSecretsInText(`Вот тебе токен ${token}, подключайся`);
    assert.equal(result.secrets.length, 1);
    assert.match(result.secrets[0]?.name ?? "", /^SECRET_[0-9A-F]{8}$/);
    assert.equal(result.secrets[0]?.host, undefined);
    assert.equal(result.text.includes(token), false);
  });

  it("captures shorter tokens after an explicit token label", () => {
    const token = "abc123def456ghi7";
    const result = captureSecretsInText(`вот тебе токен: ${token}, подключайся`);
    assert.equal(result.secrets.length, 1);
    assert.equal(result.secrets[0]?.token, token);
    assert.equal(result.text.includes(token), false);
    assert.equal(captureSecretsInText("токен для app.67coffee.ru").secrets.length, 0);
  });

  it("ignores UUIDs and tokens embedded in URLs", () => {
    const uuid = "550e8400-e29b-41d4-a716-446655440000";
    assert.equal(containsSecretToken(uuid), false);
    assert.equal(containsSecretToken("https://example.com/path/agt_abcdefghijklmnop1234"), false);
    assert.equal(containsSecretToken("обычный текст без секретов"), false);
  });

  it("redacts without claiming storage", () => {
    const token = "sk-live-abcdefgh12345678";
    const redacted = redactSecretTokens(`token: ${token}`);
    assert.equal(redacted.count, 1);
    assert.equal(redacted.text.includes(token), false);
    assert.equal(redacted.text.includes("сохранён"), false);
  });

  it("encrypts and decrypts with AAD binding", () => {
    const key = Buffer.alloc(32, 7);
    const aad = appSecretAad("t1", "u1", "API_APP_67COFFEE_RU");
    const encrypted = encryptAppSecret("agt_secret_value_123456", key, aad);
    assert.equal(encrypted.includes("agt_secret"), false);
    assert.equal(decryptAppSecret(encrypted, key, aad), "agt_secret_value_123456");
    assert.throws(() => decryptAppSecret(encrypted, key, appSecretAad("t1", "u2", "API_APP_67COFFEE_RU")));
  });

  it("does not mark a negated or reusable token as single-use", () => {
    const negated = captureSecretsInText("Вот токен на app.67coffee.ru, он не одноразовый: agt_abcdefghijklmnop1234");
    assert.equal(negated.secrets[0]?.usageMode, "reusable");
    const reusable = captureSecretsInText("Этот ключ reusable и многоразовый: agt_abcdefghijklmnop1234");
    assert.equal(reusable.secrets[0]?.usageMode, "reusable");
    const single = captureSecretsInText("Одноразовый токен на один запрос: agt_abcdefghijklmnop1234");
    assert.equal(single.secrets[0]?.usageMode, "single_use");
  });

  it("a coffee token sent with a subdomain host normalises to the agent secret name", () => {
    for (const host of ["api.app.67coffee.ru", "app.67coffee.ru"]) {
      const result = captureSecretsInText(`Вот тебе токен для ${host}: agt_test_0001, подключайся`);
      assert.equal(result.secrets.length, 1, host);
      assert.equal(result.secrets[0]?.name, "API_APP_67COFFEE_RU", host);
      assert.equal(result.secrets[0]?.host, "app.67coffee.ru", host);
    }
  });

  it("a token sent after an https:// link is captured once and named after the coffee host", () => {
    const variants = [
      "Держи токен для https://app.67coffee.ru: agt_test_0001",
      "Вот тебе токен для app.67coffee.ru: agt_test_0001",
      "Вот тебе токен для https://app.67coffee.ru: agt_test_0001",
      "Вот тебе токен для api.app.67coffee.ru: agt_test_0001",
      "Вот тебе токен для app.67coffee.ru и api.app.67coffee.ru: agt_test_0001",
    ];
    for (const input of variants) {
      const result = captureSecretsInText(input);
      assert.equal(result.secrets.length, 1, `${input} -> ${JSON.stringify(result.secrets.map((s) => s.name))}`);
      assert.equal(result.secrets[0]?.name, "API_APP_67COFFEE_RU", input);
      assert.equal(result.secrets[0]?.host, "app.67coffee.ru", input);
      assert.equal(result.secrets[0]?.token, "agt_test_0001", input);
      assert.equal(extractSecretTokens(input).some((token) => token.startsWith("//")), false, input);
    }
  });

  it("names external scx_ keys distinctly from the agt_ agent token", () => {
    const agt = captureSecretsInText("Вот тебе токен для app.67coffee.ru: agt_abcdefghijklmnop1234");
    const scx = captureSecretsInText("Вот тебе ключ внешнего API для app.67coffee.ru: scx_abcdefghijklmnop1234");
    assert.equal(agt.secrets[0]?.name, "API_APP_67COFFEE_RU");
    assert.equal(scx.secrets[0]?.name, "API_APP_67COFFEE_RU_EXTERNAL");
    assert.equal(scx.secrets[0]?.host, "app.67coffee.ru");
  });
});
