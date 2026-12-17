import type { AssistantStyleConfig } from "@griha/shared-types";

const TONE: Record<NonNullable<AssistantStyleConfig["tone"]>, string> = {
  friendly: "дружелюбный, живой",
  neutral: "нейтральный, спокойный",
  business: "деловой, точный",
};

const LENGTH: Record<NonNullable<AssistantStyleConfig["length"]>, string> = {
  short: "максимально кратко: 1–3 предложения, только суть",
  balanced: "сбалансированно: суть и важные детали без лишнего",
  detailed: "подробно: раскрой контекст и дай пошаговые пояснения",
};

const LANGUAGE: Record<NonNullable<AssistantStyleConfig["language"]>, string> = {
  auto: "отвечай на языке пользователя",
  ru: "отвечай на русском языке",
  en: "answer in English",
};

const EMOJI: Record<NonNullable<AssistantStyleConfig["emoji"]>, string> = {
  none: "не используй эмодзи",
  low: "эмодзи допустимы редко, только по смыслу",
  normal: "эмодзи уместны",
};

const ADDRESS: Record<NonNullable<AssistantStyleConfig["address"]>, string> = {
  you: "обращайся к пользователю на «ты»",
  formal: "обращайся к пользователю на «вы»",
};

/**
 * Human-readable prompt section for the owner's answer-style settings.
 * Undefined returns an empty string so legacy configs keep the old prompt.
 */
export function buildStyleSection(style?: AssistantStyleConfig): string {
  if (!style) return "";
  const lines: string[] = [];
  if (style.tone) lines.push(`Тон: ${TONE[style.tone]}.`);
  if (style.length) lines.push(`Длина: ${LENGTH[style.length]}.`);
  if (style.language) lines.push(`Язык: ${LANGUAGE[style.language]}.`);
  if (style.emoji) lines.push(`Эмодзи: ${EMOJI[style.emoji]}.`);
  if (style.address) lines.push(`Обращение: ${ADDRESS[style.address]}.`);
  if (lines.length === 0) return "";
  return ["## Ответы пользователю", ...lines].join("\n");
}
