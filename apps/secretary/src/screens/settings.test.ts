import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { settingsScreenHtml, type SettingsModel } from "./settings.js";

function model(overrides: Partial<SettingsModel> = {}): SettingsModel {
  return {
    user: { displayName: "Тест", role: "member", timezone: "Europe/Moscow" },
    permissionMode: "default",
    canManagePolicy: false,
    usage: {
      today: { inputTokens: 10, outputTokens: 5, totalTokens: 15, costUsd: 0, calls: 1 },
      month: { inputTokens: 10, outputTokens: 5, totalTokens: 15, costUsd: 0, calls: 1 },
      breakdown: { contextTokens: 1, summaryTokens: 0, memoryTokens: 0, toolSchemaTokens: 0, cacheHitTokens: 0 },
    },
    dailyTokenBudget: 0,
    meta: { version: "0.1.0", features: { push: false, serverTts: false } },
    voiceSettings: { voices: [] },
    pushSubscribed: false,
    notifications: [],
    origin: "https://example.test",
    builtinAi: { prompt: false, summarizer: false, translator: false, languageDetector: false },
    assistantStyle: null,
    canEditAssistantStyle: false,
    installAvailable: false,
    themePreference: "system",
    ...overrides,
  };
}

describe("settings screen", () => {
  it("shows everyday sections and hides admin policy controls from regular users", () => {
    const html = settingsScreenHtml(model());
    assert.match(html, /Обо мне/);
    assert.match(html, /Голос/);
    assert.match(html, /Уведомления/);
    assert.match(html, /Внешний вид и приложение/);
    assert.match(html, /Режим меняет владелец/);
    assert.doesNotMatch(html, /id="perm-mode"/);
    assert.doesNotMatch(html, /id="daily-budget"/);
    assert.doesNotMatch(html, /data-action="save-assistant-style"/);
  });

  it("shows assistant style and admin controls for owner/admin", () => {
    const html = settingsScreenHtml(
      model({
        user: { displayName: "Владелец", role: "owner", timezone: "Europe/Moscow" },
        canManagePolicy: true,
        canEditAssistantStyle: true,
        assistantStyle: { tone: "friendly", length: "short", language: "auto", emoji: "low", address: "you" },
      }),
    );
    assert.match(html, /id="perm-mode"/);
    assert.match(html, /id="daily-budget"/);
    assert.match(html, /id="style-tone"/);
    assert.match(html, /data-action="save-assistant-style"/);
    assert.match(html, /Пример ответа/);
  });

  it("does not render a dead push button when server push is not configured", () => {
    const html = settingsScreenHtml(model({ meta: { version: "0.1.0", features: { push: false } } }));
    assert.doesNotMatch(html, /data-action="push-enable"/);
    assert.match(html, /не настроены на сервере/);
  });

  it("offers a single enable/disable path when push is configured", () => {
    const off = settingsScreenHtml(model({ meta: { version: "0.1.0", features: { push: true } }, pushSubscribed: false }));
    assert.match(off, /data-action="push-enable"/);
    assert.match(off, /Включить уведомления/);
    const on = settingsScreenHtml(model({ meta: { version: "0.1.0", features: { push: true } }, pushSubscribed: true }));
    assert.match(on, /data-action="push-disable"/);
    assert.match(on, /data-action="push-test"/);
    assert.match(on, /Переподключить/);
  });

  it("renders configurable notification preferences", () => {
    const html = settingsScreenHtml(
      model({
        meta: { version: "0.1.0", features: { push: true } },
        notificationPreferences: { roomMessages: "all", repeatImportant: true, personalMessages: true, reminders: false, approvals: true, tasks: true, digests: false, invites: true, system: true },
        unreadNotificationCount: 2,
      }),
    );
    assert.match(html, /id="notify-room-mode"/);
    assert.match(html, /value="all" selected/);
    assert.match(html, /id="notify-reminders"/);
    assert.match(html, /id="notify-personal-messages" checked/);
    assert.match(html, /data-action="push-save-prefs"/);
    assert.match(html, /id="notify-repeat-important"/);
    assert.match(html, /data-action="push-read-all"/);
  });

  it("explains the iPhone home-screen requirement and denied permission", () => {
    const ios = settingsScreenHtml(
      model({
        meta: { version: "0.1.0", features: { push: true } },
        pushClient: { ios: true, standalone: false, permission: "default", supported: true, secureContext: true },
      }),
    );
    assert.match(ios, /экран «Домой»/);
    assert.match(ios, /disabled/);
    const denied = settingsScreenHtml(
      model({
        meta: { version: "0.1.0", features: { push: true } },
        pushClient: { ios: false, standalone: true, permission: "denied", supported: true, secureContext: true },
      }),
    );
    assert.match(denied, /Запрещены/);
  });

  it("offers light/dark/system theme, timezone detection and current timezone option", () => {
    const html = settingsScreenHtml(
      model({
        user: { displayName: "Тест", role: "owner", timezone: "Asia/Vladivostok" },
        canManagePolicy: true,
        themePreference: "dark",
        installAvailable: true,
      }),
    );
    assert.match(html, /data-action="set-theme" data-theme="light"/);
    assert.match(html, /data-action="set-theme" data-theme="dark"/);
    assert.match(html, /data-action="set-theme" data-theme="system"/);
    assert.match(html, /data-action="detect-timezone"/);
    assert.match(html, /value="Asia\/Vladivostok" selected/);
    assert.match(html, /data-action="install-pwa"/);
  });

  it("renders the owner-only secretary cross-room access toggle", () => {
    const hidden = settingsScreenHtml(model());
    assert.equal(hidden.includes('data-card="secretary-rooms"'), false);
    const owner = settingsScreenHtml(model({ canManageSecretaryAccess: true, secretaryCrossRoomAccess: true }));
    assert.match(owner, /data-card="secretary-rooms"/);
    assert.match(owner, /id="secretary-cross-room-access" checked/);
    assert.match(owner, /data-action="save-secretary-cross-room-access"/);
    const off = settingsScreenHtml(model({ canManageSecretaryAccess: true, secretaryCrossRoomAccess: false }));
    assert.doesNotMatch(off, /id="secretary-cross-room-access" checked/);
  });
});
