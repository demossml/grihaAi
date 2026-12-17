/**
 * Mini App domain catalog: settings definitions, presets and deterministic
 * effective-settings / simulation logic. Mirrors the agent's RulePresets and
 * ChatPolicyEngine contracts without importing the agent workspace.
 */

export type ChatStatus = "pending" | "active" | "archived" | "disabled";
export type VisibilityMode = "mentions_only" | "shared_group" | "archive_only";
export type MemoryMode = "off" | "decisions_only" | "full";
export type ModerationMode = "off" | "observe" | "ask" | "auto";
export type PresetId = "safe_default" | "team" | "secretary" | "listener" | "shop" | "only_me";
export type SettingSource = "default" | "chat" | "preset" | "system";
export type SettingType = "toggle" | "segmented";

export interface SettingOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SettingDefinition {
  id: string;
  group: "visibility" | "behavior" | "advanced" | "style" | "memory" | "moderation";
  label: string;
  description: string;
  type: SettingType;
  risk: "low" | "medium" | "high";
  defaultValue: boolean | string;
  options?: SettingOption[];
}

export interface EffectiveSetting {
  id: string;
  group: SettingDefinition["group"];
  label: string;
  description: string;
  type: SettingType;
  risk: SettingDefinition["risk"];
  options?: SettingOption[];
  value: boolean | string;
  defaultValue: boolean | string;
  source: SettingSource;
  sourceLabel: string;
  overridden: boolean;
}

export interface PresetRule {
  key: string;
  value: string | boolean;
  kind: "hard" | "soft";
}

export interface PresetDefinition {
  id: PresetId;
  title: string;
  description: string;
  rules: PresetRule[];
}

export const MANAGED_RULE_KEYS = [
  "require_mention",
  "reply_to_bot",
  "ignore_bots",
  "ignore_service",
  "ignore_if_other_mention",
  "listen_only",
  "only_my_messages",
  "only_my_messages_user_id",
  "language_mirror",
  "style",
  "length",
  "memory_write",
  "no_hallucinate_data",
  "archive_media",
  "archive_ocr_ingest",
  "notify_poor_ocr",
  "notify_expense_brief",
  "auto_reminders",
  "agent_profile",
] as const;

export const HARD_RULE_KEYS: Record<string, true> = {
  require_mention: true,
  reply_to_bot: true,
  ignore_bots: true,
  ignore_service: true,
  ignore_if_other_mention: true,
  listen_only: true,
  only_my_messages: true,
  only_my_messages_user_id: true,
};

export const CHAT_SETTINGS: SettingDefinition[] = [
  {
    id: "visibility",
    group: "visibility",
    label: "Как отвечает в группе",
    description: "Основной режим участия Гриши в этом чате.",
    type: "segmented",
    risk: "medium",
    defaultValue: "mentions_only",
    options: [
      { value: "mentions_only", label: "Только по обращению" },
      { value: "shared_group", label: "Свободно в группе" },
      { value: "archive_only", label: "Только наблюдать" },
    ],
  },
  {
    id: "require_mention",
    group: "behavior",
    label: "Отвечать только по @упоминанию или reply",
    description: "Гриша молчит в группе, пока его не упомянут или не ответят на его сообщение.",
    type: "toggle",
    risk: "medium",
    defaultValue: true,
  },
  {
    id: "reply_to_bot",
    group: "behavior",
    label: "Отвечать на reply к сообщениям Гриши",
    description: "Если участник ответил на сообщение Гриши, это считается обращением.",
    type: "toggle",
    risk: "low",
    defaultValue: true,
  },
  {
    id: "only_my_messages",
    group: "behavior",
    label: "Отвечать только владельцу",
    description: "Гриша реагирует только на сообщения владельца в этом чате.",
    type: "toggle",
    risk: "medium",
    defaultValue: false,
  },
  {
    id: "ignore_bots",
    group: "behavior",
    label: "Игнорировать других ботов",
    description: "Сообщения от ботов не запускают Гришу.",
    type: "toggle",
    risk: "low",
    defaultValue: true,
  },
  {
    id: "ignore_service",
    group: "behavior",
    label: "Игнорировать сервисные сообщения",
    description: "Вход/выход участников, закрепления и системные события не вызывают Гришу.",
    type: "toggle",
    risk: "low",
    defaultValue: true,
  },
  {
    id: "ignore_if_other_mention",
    group: "behavior",
    label: "Не вмешиваться, если упомянут другого",
    description: "Сообщение с @другим_пользователем не считается обращением к Грише.",
    type: "toggle",
    risk: "low",
    defaultValue: true,
  },
  {
    id: "listen_only",
    group: "behavior",
    label: "Только слушать (не отвечать)",
    description: "Гриша может архивировать сообщения, но не отвечает в этом чате.",
    type: "toggle",
    risk: "medium",
    defaultValue: false,
  },
  {
    id: "style",
    group: "style",
    label: "Стиль ответа в группе",
    description: "Как Гриша формулирует ответы в этом чате.",
    type: "segmented",
    risk: "low",
    defaultValue: "neutral",
    options: [
      { value: "business", label: "Деловой" },
      { value: "neutral", label: "Нейтральный" },
      { value: "friendly", label: "Дружелюбный" },
      { value: "concise", label: "Кратко" },
    ],
  },
  {
    id: "length",
    group: "style",
    label: "Длина ответа",
    description: "Объём ответов Гриши в этом чате.",
    type: "segmented",
    risk: "low",
    defaultValue: "balanced",
    options: [
      { value: "short", label: "Кратко" },
      { value: "balanced", label: "Сбалансированно" },
      { value: "detailed", label: "Подробно" },
    ],
  },
  {
    id: "language_mirror",
    group: "advanced",
    label: "Отвечать на языке участника",
    description: "Язык ответа подстраивается под язык сообщения.",
    type: "toggle",
    risk: "low",
    defaultValue: true,
  },
  {
    id: "memory_write",
    group: "advanced",
    label: "Сохранять решения и договорённости",
    description: "Гриша записывает решения, открытые вопросы и follow-up в память группы.",
    type: "toggle",
    risk: "medium",
    defaultValue: true,
  },
  {
    id: "no_hallucinate_data",
    group: "advanced",
    label: "Не выдумывать цифры и данные",
    description: "Если данных нет, Гриша честно скажет об этом, а не придумает значения.",
    type: "toggle",
    risk: "low",
    defaultValue: false,
  },
  {
    id: "archive_media",
    group: "advanced",
    label: "Архивировать медиа",
    description: "Сохранять фото, документы и голосовые сообщения в архив.",
    type: "toggle",
    risk: "medium",
    defaultValue: false,
  },
  {
    id: "archive_ocr_ingest",
    group: "advanced",
    label: "Распознавать документы и фото (OCR)",
    description: "Запускать OCR для входящих медиа и сохранять извлечённый текст.",
    type: "toggle",
    risk: "medium",
    defaultValue: false,
  },
  {
    id: "memoryMode",
    group: "memory",
    label: "Режим памяти",
    description: "Что Гриша запоминает в этой группе.",
    type: "segmented",
    risk: "medium",
    defaultValue: "decisions_only",
    options: [
      { value: "off", label: "Выкл" },
      { value: "decisions_only", label: "Решения" },
      { value: "full", label: "Полная" },
    ],
  },
  {
    id: "moderationMode",
    group: "moderation",
    label: "Режим модерации",
    description: "Как Гриша реагирует на подозрительные сообщения.",
    type: "segmented",
    risk: "high",
    defaultValue: "off",
    options: [
      { value: "off", label: "Выкл" },
      { value: "observe", label: "Наблюдать" },
      { value: "ask", label: "Спрашивать" },
      { value: "auto", label: "Авто (скоро)", disabled: true },
    ],
  },
];

/** toggle keys resolved from user_rules; excludes visibility/memoryMode/moderationMode. */
export const RULE_SETTING_IDS = new Set(
  CHAT_SETTINGS.filter((d) => !["visibility", "memoryMode", "moderationMode"].includes(d.id)).map((d) => d.id),
);

export const PRESETS: Record<PresetId, PresetDefinition> = {
  safe_default: {
    id: "safe_default",
    title: "Безопасный режим",
    description: "До настройки: только @mention и reply.",
    rules: [
      { key: "require_mention", value: true, kind: "hard" },
      { key: "reply_to_bot", value: true, kind: "hard" },
      { key: "ignore_bots", value: true, kind: "hard" },
      { key: "ignore_service", value: true, kind: "hard" },
      { key: "ignore_if_other_mention", value: true, kind: "hard" },
      { key: "listen_only", value: false, kind: "hard" },
      { key: "only_my_messages", value: false, kind: "hard" },
      { key: "language_mirror", value: true, kind: "soft" },
    ],
  },
  team: {
    id: "team",
    title: "Участник команды",
    description: "Отвечает по @ или reply, деловой стиль, кратко.",
    rules: [
      { key: "require_mention", value: true, kind: "hard" },
      { key: "reply_to_bot", value: true, kind: "hard" },
      { key: "ignore_bots", value: true, kind: "hard" },
      { key: "ignore_service", value: true, kind: "hard" },
      { key: "ignore_if_other_mention", value: true, kind: "hard" },
      { key: "listen_only", value: false, kind: "hard" },
      { key: "only_my_messages", value: false, kind: "hard" },
      { key: "language_mirror", value: true, kind: "soft" },
      { key: "style", value: "business", kind: "soft" },
      { key: "length", value: "short", kind: "soft" },
      { key: "memory_write", value: true, kind: "soft" },
      { key: "no_hallucinate_data", value: true, kind: "soft" },
    ],
  },
  secretary: {
    id: "secretary",
    title: "Секретарь в группе",
    description: "Отвечает по @ или reply, запоминает решения, кратко.",
    rules: [
      { key: "require_mention", value: true, kind: "hard" },
      { key: "reply_to_bot", value: true, kind: "hard" },
      { key: "ignore_bots", value: true, kind: "hard" },
      { key: "ignore_service", value: true, kind: "hard" },
      { key: "listen_only", value: false, kind: "hard" },
      { key: "only_my_messages", value: false, kind: "hard" },
      { key: "language_mirror", value: true, kind: "soft" },
      { key: "style", value: "concise", kind: "soft" },
      { key: "length", value: "short", kind: "soft" },
      { key: "memory_write", value: true, kind: "soft" },
    ],
  },
  listener: {
    id: "listener",
    title: "Слушатель",
    description: "Архивирует всё, отвечает только по @mention.",
    rules: [
      { key: "listen_only", value: true, kind: "hard" },
      { key: "archive_media", value: true, kind: "hard" },
      { key: "archive_ocr_ingest", value: true, kind: "hard" },
      { key: "require_mention", value: true, kind: "hard" },
      { key: "reply_to_bot", value: true, kind: "hard" },
      { key: "ignore_bots", value: true, kind: "hard" },
      { key: "ignore_service", value: true, kind: "hard" },
      { key: "memory_write", value: true, kind: "soft" },
      { key: "notify_poor_ocr", value: false, kind: "soft" },
      { key: "language_mirror", value: true, kind: "soft" },
    ],
  },
  shop: {
    id: "shop",
    title: "Магазин / API",
    description: "Только по @, без выдуманных цифр, кратко.",
    rules: [
      { key: "require_mention", value: true, kind: "hard" },
      { key: "reply_to_bot", value: true, kind: "hard" },
      { key: "ignore_bots", value: true, kind: "hard" },
      { key: "ignore_service", value: true, kind: "hard" },
      { key: "listen_only", value: false, kind: "hard" },
      { key: "language_mirror", value: true, kind: "soft" },
      { key: "style", value: "business", kind: "soft" },
      { key: "length", value: "short", kind: "soft" },
      { key: "no_hallucinate_data", value: true, kind: "soft" },
      { key: "memory_write", value: false, kind: "soft" },
    ],
  },
  only_me: {
    id: "only_me",
    title: "Только мои сообщения",
    description: "Отвечает только тому, кто настроил группу.",
    rules: [
      { key: "require_mention", value: false, kind: "hard" },
      { key: "reply_to_bot", value: true, kind: "hard" },
      { key: "only_my_messages", value: true, kind: "hard" },
      { key: "ignore_bots", value: true, kind: "hard" },
      { key: "ignore_service", value: true, kind: "hard" },
      { key: "listen_only", value: false, kind: "hard" },
      { key: "language_mirror", value: true, kind: "soft" },
      { key: "style", value: "concise", kind: "soft" },
      { key: "length", value: "short", kind: "soft" },
    ],
  },
};

export function isPresetId(value: unknown): value is PresetId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(PRESETS, value);
}

export function presetRulesWithActor(presetId: PresetId, actorId: string): PresetRule[] {
  const rules = PRESETS[presetId].rules.map((r) => ({ ...r }));
  if (presetId === "only_me") {
    rules.push({ key: "only_my_messages_user_id", value: actorId, kind: "hard" });
  }
  return rules;
}

export interface ChatRecord {
  chatId: string;
  title: string;
  chatType: string;
  status: ChatStatus;
  visibilityMode: VisibilityMode;
  presetId?: PresetId;
  scenario?: string;
  workspaceId?: string;
  capabilities: {
    botIsAdmin: boolean;
    botCanReadAll: boolean;
  };
  updatedAt?: string;
  lastSeenAt?: string;
  migratedFrom?: string;
  migratedTo?: string;
  storage: "telegram" | "legacy";
}

export interface RuleRowInput {
  ruleKey: string;
  value: boolean | string;
  source?: string | null;
  enabled?: boolean;
  updatedAt?: string;
}

export interface ResolveInput {
  chat: ChatRecord;
  rules: RuleRowInput[];
  memoryMode: MemoryMode;
  memoryModeExplicit: boolean;
  moderationMode: ModerationMode;
  moderationModeExplicit: boolean;
}

function parseValue(raw: unknown): boolean | string | undefined {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    if (raw === "true") return true;
    if (raw === "false") return false;
    return raw;
  }
  return undefined;
}

export function resolveEffectiveSettings(input: ResolveInput): EffectiveSetting[] {
  const byKey = new Map<string, RuleRowInput>();
  const sorted = [...input.rules].sort((a, b) => (a.updatedAt ?? "").localeCompare(b.updatedAt ?? ""));
  for (const row of sorted) {
    if (row.enabled === false) continue;
    byKey.set(row.ruleKey, row);
  }
  const preset = input.chat.presetId ? PRESETS[input.chat.presetId] : null;
  const presetByKey = new Map<string, boolean | string>();
  for (const rule of preset?.rules ?? []) presetByKey.set(rule.key, rule.value);

  return CHAT_SETTINGS.map((def) => {
    const base = {
      id: def.id,
      group: def.group,
      label: def.label,
      description: def.description,
      type: def.type,
      risk: def.risk,
      ...(def.options ? { options: def.options } : {}),
      defaultValue: def.defaultValue,
    };

    if (def.id === "visibility") {
      return {
        ...base,
        value: input.chat.visibilityMode,
        source: "chat" as const,
        sourceLabel: "Ваше изменение",
        overridden: false,
      };
    }
    if (def.id === "memoryMode") {
      return {
        ...base,
        value: input.memoryMode,
        source: input.memoryModeExplicit ? ("chat" as const) : ("default" as const),
        sourceLabel: input.memoryModeExplicit ? "Ваше изменение" : "По умолчанию",
        overridden: input.memoryModeExplicit,
      };
    }
    if (def.id === "moderationMode") {
      return {
        ...base,
        value: input.moderationMode,
        source: input.moderationModeExplicit ? ("chat" as const) : ("default" as const),
        sourceLabel: input.moderationModeExplicit ? "Ваше изменение" : "По умолчанию",
        overridden: input.moderationModeExplicit,
      };
    }

    const explicit = byKey.get(def.id);
    if (explicit) {
      const value = parseValue(explicit.value) ?? def.defaultValue;
      const isPreset = typeof explicit.source === "string" && explicit.source.startsWith("preset:");
      return {
        ...base,
        value,
        source: isPreset ? ("preset" as const) : ("chat" as const),
        sourceLabel: isPreset ? presetSourceLabel(input.chat.presetId) : "Ваше изменение",
        overridden: !isPreset,
      };
    }
    if (presetByKey.has(def.id)) {
      const value = presetByKey.get(def.id) ?? def.defaultValue;
      return {
        ...base,
        value,
        source: "preset" as const,
        sourceLabel: presetSourceLabel(input.chat.presetId),
        overridden: false,
      };
    }
    return {
      ...base,
      value: def.defaultValue,
      source: "default" as const,
      sourceLabel: "По умолчанию",
      overridden: false,
    };
  });
}

function presetSourceLabel(presetId?: PresetId): string {
  return presetId && PRESETS[presetId] ? `Сценарий «${PRESETS[presetId].title}»` : "Из сценария";
}

export function settingValue(settings: EffectiveSetting[], id: string): boolean | string | undefined {
  return settings.find((s) => s.id === id)?.value;
}

export function behaviorSummary(chat: ChatRecord, settings: EffectiveSetting[]): string {
  if (chat.status === "pending") return "Ещё не настроена";
  if (chat.status === "archived") return "В архиве — не отвечает";
  if (chat.status === "disabled") return "Отключена";
  if (chat.visibilityMode === "archive_only") return "Только наблюдает";
  if (chat.visibilityMode === "shared_group") return "Отвечает участникам группы";
  if (settingValue(settings, "listen_only") === true) return "Только слушает, не отвечает";
  if (settingValue(settings, "only_my_messages") === true) return "Отвечает только владельцу";
  if (settingValue(settings, "require_mention") === true) {
    return settingValue(settings, "reply_to_bot") === true ? "Отвечает по @ и reply" : "Отвечает только по @";
  }
  return "Отвечает на все сообщения";
}

export interface SimulationInput {
  text?: string;
  flags?: {
    mention?: boolean;
    reply?: boolean;
    bot?: boolean;
    owner?: boolean;
    otherMention?: boolean;
    service?: boolean;
  };
  /** Flat aliases accepted from API clients. */
  botMentioned?: boolean;
  repliedToBot?: boolean;
  fromIsBot?: boolean;
  isOwner?: boolean;
  startsWithOtherMention?: boolean;
  isService?: boolean;
}

export interface SimulationStep {
  ok: boolean;
  label: string;
}

export interface SimulationResult {
  decision: "reply" | "silent" | "archive";
  reason: string;
  steps: SimulationStep[];
  explanation: string;
  usedSettings: Array<{ id: string; value: boolean | string; source: string }>;
}

export function simulateChat(input: {
  chat: ChatRecord;
  settings: EffectiveSetting[];
  sim: SimulationInput;
}): SimulationResult {
  const { chat, settings, sim } = input;
  const flags = {
    mention: sim.flags?.mention ?? sim.botMentioned ?? false,
    reply: sim.flags?.reply ?? sim.repliedToBot ?? false,
    bot: sim.flags?.bot ?? sim.fromIsBot ?? false,
    owner: sim.flags?.owner ?? sim.isOwner ?? true,
    otherMention: sim.flags?.otherMention ?? sim.startsWithOtherMention ?? false,
    service: sim.flags?.service ?? sim.isService ?? false,
  };
  const get = (id: string) => settingValue(settings, id);
  const steps: SimulationStep[] = [];
  const add = (ok: boolean, label: string) => steps.push({ ok, label });
  const used: SimulationResult["usedSettings"] = [];
  const use = (id: string) => {
    const s = settings.find((x) => x.id === id);
    if (s) used.push({ id, value: s.value, source: s.sourceLabel });
  };

  const done = (
    decision: SimulationResult["decision"],
    reason: string,
    explanation: string,
  ): SimulationResult => ({ decision, reason, steps, explanation, usedSettings: used });

  if (chat.status !== "active") {
    const archived = chat.status === "archived" || chat.visibilityMode === "archive_only";
    add(false, archived ? "Группа в архиве — Гриша не отвечает" : "Группа не активна (требует настройки)");
    return done(archived ? "archive" : "silent", archived ? "archived-silent" : "group-not-configured", "Сначала активируйте группу.");
  }
  add(true, "Группа активна");

  if (chat.visibilityMode === "shared_group" && !(chat.capabilities.botIsAdmin || chat.capabilities.botCanReadAll)) {
    add(false, "Режим «Свободно в группе» требует прав администратора или доступа ко всем сообщениям");
    use("visibility");
    return done("silent", "visibility-needs-admin", "Сделайте Гришу администратором или отключите privacy mode.");
  }
  add(true, `Видимость: ${labelFor("visibility", chat.visibilityMode)}`);
  use("visibility");

  if (chat.visibilityMode === "archive_only") {
    add(false, "Группа в режиме «Только наблюдать» — ответы отключены");
    return done("archive", "archived-silent", "Гриша только читает и архивирует сообщения.");
  }
  if (get("ignore_bots") === true && flags.bot) {
    add(false, "Сообщение от бота — такие сообщения игнорируются");
    use("ignore_bots");
    return done("silent", "bot-ignored", "Гриша не отвечает на сообщения ботов.");
  }
  if (get("ignore_service") === true && flags.service) {
    add(false, "Сервисное сообщение игнорируется");
    use("ignore_service");
    return done("silent", "service-ignored", "Гриша не отвечает на системные события.");
  }
  if (get("ignore_if_other_mention") === true && flags.otherMention) {
    add(false, "В сообщении упомянут другой пользователь — Гриша не вмешивается");
    use("ignore_if_other_mention");
    return done("silent", "other-mention", "Гриша не отвечает, когда обращаются к другому участнику.");
  }
  if (get("only_my_messages") === true && !flags.owner) {
    add(false, "Разрешено отвечать только владельцу");
    use("only_my_messages");
    return done("silent", "only-from", "Сообщение от другого участника — Гриша его пропускает.");
  }
  add(true, "Отправитель и фильтры сообщений проверены");
  if (get("listen_only") === true) {
    add(false, "Включён режим «Только слушать» — ответ не отправляется");
    use("listen_only");
    return done("archive", "listen_only", "Гриша слушает и архивирует, но молчит.");
  }
  const mentioned = flags.mention;
  const replied = get("reply_to_bot") === true && flags.reply;
  const needsMention = get("require_mention") === true;
  if (needsMention && !mentioned && !replied) {
    add(false, "Гришу не упомянули, и это не reply на его сообщение");
    use("require_mention");
    use("reply_to_bot");
    return done("silent", "require_mention", "В этом чате Гриша отвечает только по @упоминанию или reply.");
  }
  if (needsMention) add(true, mentioned ? "Гришу упомянули" : "Это reply на сообщение Гриши");
  else add(true, "Режим «Отвечать на все сообщения» — обращение не требуется");
  add(true, "Правила и модерация не запрещают ответ");
  const why = !needsMention
    ? "в этом чате разрешено отвечать на все сообщения"
    : mentioned
      ? "Гришу упомянули"
      : "это ответ на сообщение Гриши";
  use("require_mention");
  return done("reply", "agent", `Гриша ответит, потому что ${why}.`);
}

function labelFor(id: string, value: string): string {
  const def = CHAT_SETTINGS.find((d) => d.id === id);
  return def?.options?.find((o) => o.value === value)?.label ?? value;
}

export function validateSettingValue(id: string, value: unknown): boolean | string {
  const def = CHAT_SETTINGS.find((d) => d.id === id);
  if (!def) throw new Error(`unknown_setting:${id}`);
  if (def.type === "toggle") {
    if (typeof value !== "boolean") throw new Error(`invalid_value:${id}`);
    return value;
  }
  if (typeof value !== "string" || !value.trim()) throw new Error(`invalid_value:${id}`);
  if (def.options && !def.options.some((o) => o.value === value)) {
    throw new Error(`invalid_value:${id}`);
  }
  return value;
}

export const MODERATION_MODE_LABELS: Record<ModerationMode, string> = {
  off: "Выключена",
  observe: "Только наблюдать",
  ask: "Спрашивать меня",
  auto: "Автоматически",
};

export const MEMORY_MODE_LABELS: Record<MemoryMode, string> = {
  off: "Выключена",
  decisions_only: "Решения и договорённости",
  full: "Полная",
};
