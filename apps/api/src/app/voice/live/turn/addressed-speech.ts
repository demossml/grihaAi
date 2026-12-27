/**
 * Addressed-speech gate inspired by OpenAI Realtime Agents AddressedSpeechTransport
 * and input-gate (MIT, commit b1f89876). In Griha the gate runs before turn creation.
 */
import { defaultAddressedSpeechOptions, type AddressedSpeechOptions } from "./options.js";

export interface AddressedSpeechInput {
  readonly text: string;
  readonly isRoom: boolean;
  readonly pushToTalk: boolean;
  readonly replyToAssistant?: boolean;
  readonly assistantAskedQuestion?: boolean;
  readonly lastAssistantAt?: number;
  readonly now: number;
  readonly wake?: boolean;
}

export interface AddressedSpeechDecision {
  readonly addressed: boolean;
  readonly reason:
    | "personal"
    | "push_to_talk"
    | "wake_phrase"
    | "reply_to_assistant"
    | "follow_up_question"
    | "automatic_mode"
    | "not_addressed";
}

export class AddressedSpeechGate {
  private options: AddressedSpeechOptions;

  constructor(options: Partial<AddressedSpeechOptions> = {}) {
    this.options = { ...defaultAddressedSpeechOptions, ...options };
  }

  configure(options: Partial<AddressedSpeechOptions>): void {
    this.options = { ...this.options, ...options };
  }

  get config(): Readonly<AddressedSpeechOptions> {
    return this.options;
  }

  evaluate(input: AddressedSpeechInput): AddressedSpeechDecision {
    if (!input.isRoom) return { addressed: true, reason: "personal" };
    if (input.pushToTalk || this.options.mode === "push_to_talk") {
      return { addressed: true, reason: "push_to_talk" };
    }
    if (this.options.mode === "automatic") return { addressed: true, reason: "automatic_mode" };

    const normalized = normalizeSpeech(input.text);
    if (input.wake === true || mentionsWakePhrase(normalized, this.options.wakePhrases)) {
      return { addressed: true, reason: "wake_phrase" };
    }
    if (input.replyToAssistant) return { addressed: true, reason: "reply_to_assistant" };

    const words = normalized.split(/\s+/u).filter(Boolean).length;
    if (
      input.assistantAskedQuestion === true &&
      typeof input.lastAssistantAt === "number" &&
      input.now - input.lastAssistantAt <= this.options.followUpWindowMs &&
      words > 0 &&
      words <= this.options.maxFollowUpWords
    ) {
      return { addressed: true, reason: "follow_up_question" };
    }

    return { addressed: false, reason: "not_addressed" };
  }
}

export function normalizeSpeech(text: string): string {
  return text
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}@\s-]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function mentionsWakePhrase(normalizedText: string, wakePhrases: readonly string[]): boolean {
  return wakePhrases.some((raw) => {
    const phrase = normalizeSpeech(raw);
    if (!phrase) return false;
    if (phrase.startsWith("@")) return normalizedText.includes(phrase) || normalizedText.includes(phrase.slice(1));
    return new RegExp(`(?:^|\\s)${escapeRegExp(phrase)}(?:$|\\s)`, "u").test(normalizedText);
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
