import { descriptorsFromEnabledEntries, dynamicManifestEntriesFromDescriptors, type CliToolDescriptor } from "@griha/cli-tools";
import { openSecretaryStore } from "@griha/secretary-data";

export function loadCliDescriptorsForTelegramUser(telegramUserId: string | undefined): CliToolDescriptor[] {
  if (!telegramUserId) return [];
  const store = openSecretaryStore();
  try {
    const user = store.getUserByTelegramId(telegramUserId);
    if (!user || user.role !== "owner") return [];
    return descriptorsFromEnabledEntries(store.listEnabledCliTools(user.tenantId, user.id));
  } catch {
    return [];
  } finally {
    store.close();
  }
}

export function dynamicManifestForTelegramUser(telegramUserId: string | undefined, toolName: string) {
  const descriptors = loadCliDescriptorsForTelegramUser(telegramUserId);
  const entries = dynamicManifestEntriesFromDescriptors(descriptors);
  return entries.find((entry) => entry.name === toolName || entry.aliases.includes(toolName));
}

export function dynamicManifestEntriesForTelegramUser(telegramUserId: string | undefined) {
  return dynamicManifestEntriesFromDescriptors(loadCliDescriptorsForTelegramUser(telegramUserId));
}
