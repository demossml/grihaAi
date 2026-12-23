import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { resolveMasterKey } from "@griha/config";
import { containsSecretToken, formatSavedSecretsForPrompt, redactSecretTokens } from "@griha/secretary-core";
import { AppSecretVault, captureAndStoreSecrets, openSecretaryStore } from "@griha/secretary-data";
import { getSessionContext } from "../user-rules/context.js";

/**
 * Telegram path for user-provided API tokens.
 *
 * Incoming text is intercepted before it reaches the model: token-looking
 * strings are encrypted into secretary.sqlite and replaced with a `secret:NAME`
 * placeholder. Saved secret references (never values) are then injected into
 * the prompt so the model can use them through `http_request`.
 */
export default function appSecrets(pi: ExtensionAPI): void {
  pi.on("input", (event, ctx) => {
    if (!containsSecretToken(event.text)) return;
    const tctx = getSessionContext(ctx.sessionManager.getSessionId());
    if (!tctx?.userId) return;
    const privateChat = Boolean(tctx.chatId && Number(tctx.chatId) > 0);
    if (!privateChat) {
      const redacted = redactSecretTokens(event.text);
      return redacted.text !== event.text ? { action: "transform" as const, text: redacted.text } : undefined;
    }
    const store = openSecretaryStore();
    try {
      const user = store.getUserByTelegramId(tctx.userId);
      if (!user) {
        const redacted = redactSecretTokens(event.text);
        return redacted.text !== event.text ? { action: "transform" as const, text: redacted.text } : undefined;
      }
      const result = captureAndStoreSecrets({
        store,
        vault: new AppSecretVault(store, resolveMasterKey()),
        tenantId: user.tenantId,
        userId: user.id,
        text: event.text,
        source: "telegram",
        persist: true,
      });
      return result.text !== event.text ? { action: "transform" as const, text: result.text } : undefined;
    } finally {
      store.close();
    }
  });

  pi.on("before_agent_start", (event, ctx) => {
    const tctx = getSessionContext(ctx.sessionManager.getSessionId());
    if (!tctx?.userId || !tctx.chatId || Number(tctx.chatId) <= 0) return;
    const store = openSecretaryStore();
    try {
      const user = store.getUserByTelegramId(tctx.userId);
      if (!user) return;
      const secrets = store.listAppSecrets(user.tenantId, user.id).filter((secret) => !secret.name.startsWith("TGCLI_"));
      if (secrets.length === 0) return;
      return { systemPrompt: `${event.systemPrompt}\n\n${formatSavedSecretsForPrompt(secrets)}` };
    } finally {
      store.close();
    }
  });
}
