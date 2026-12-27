/**
 * Turn-taking configuration ported from LiveKit Agents JS (Apache-2.0)
 * and Pipecat (BSD-2-Clause). Defaults match their production options.
 */

export interface InterruptionOptions {
  enabled: boolean;
  mode: "adaptive" | "vad" | undefined;
  discardAudioIfUninterruptible: boolean;
  minDuration: number;
  minWords: number;
  falseInterruptionTimeout: number;
  resumeFalseInterruption: boolean;
  backchannelBoundary: number | [number, number] | null;
}

export const defaultInterruptionOptions = {
  enabled: true,
  mode: undefined,
  discardAudioIfUninterruptible: true,
  minDuration: 500,
  minWords: 0,
  falseInterruptionTimeout: 2000,
  resumeFalseInterruption: true,
  backchannelBoundary: [1000, 1000],
} as const satisfies InterruptionOptions;

export interface PreemptiveGenerationOptions {
  enabled: boolean;
  preemptiveTts: boolean;
  maxSpeechDuration: number;
  maxRetries: number;
}

export const defaultPreemptiveGenerationOptions = {
  enabled: true,
  preemptiveTts: false,
  maxSpeechDuration: 10_000,
  maxRetries: 3,
} as const satisfies PreemptiveGenerationOptions;

export interface UserIdleOptions {
  userIdleTimeoutMs: number;
  userWaitingTimeoutMs: number;
}

export interface AddressedSpeechOptions {
  /** Personal chat accepts all speech. Room chats require an explicit address unless push-to-talk. */
  mode: "automatic" | "addressed" | "push_to_talk";
  wakePhrases: readonly string[];
  replyWindowMs: number;
  followUpWindowMs: number;
  maxFollowUpWords: number;
}

export const defaultAddressedSpeechOptions: AddressedSpeechOptions = {
  mode: "addressed",
  wakePhrases: ["гриша", "гриш", "грише", "гришу", "гришей", "griha", "@griha", "гришенька"],
  replyWindowMs: 30_000,
  followUpWindowMs: 30_000,
  maxFollowUpWords: 8,
};

export interface LiveTurnOptions {
  endpointing: {
    mode: "fixed" | "dynamic";
    minDelay: number;
    maxDelay: number;
    alpha: number;
  };
  interruption: InterruptionOptions;
  preemptive: PreemptiveGenerationOptions;
  addressed: AddressedSpeechOptions;
  idle: UserIdleOptions;
  completionMode: "heuristic" | "semantic_llm";
}

export function resolveLiveTurnOptions(env: NodeJS.ProcessEnv = process.env): LiveTurnOptions {
  const num = (name: string, fallback: number, min = 0, max = 600_000): number => {
    const text = env[name];
    if (text === undefined || text.trim() === "") return fallback;
    const raw = Number(text);
    return Number.isFinite(raw) ? Math.min(max, Math.max(min, Math.floor(raw))) : fallback;
  };
  const endpointMode = env.GRIHA_LIVE_ENDPOINT_MODE === "dynamic" ? "dynamic" : "fixed";
  const interruptionMode = env.GRIHA_LIVE_INTERRUPT_MODE === "adaptive" ? "adaptive" : "vad";
  return {
    endpointing: {
      mode: endpointMode,
      minDelay: num("GRIHA_LIVE_ENDPOINT_MIN_MS", 500, 100, 10_000),
      maxDelay: num("GRIHA_LIVE_ENDPOINT_MAX_MS", 3000, 500, 30_000),
      alpha: 0.9,
    },
    interruption: {
      ...defaultInterruptionOptions,
      enabled: env.GRIHA_LIVE_INTERRUPTION_ENABLED !== "0",
      mode: interruptionMode,
      minDuration: num("GRIHA_LIVE_INTERRUPT_MIN_MS", 500, 100, 5000),
      minWords: num("GRIHA_LIVE_MIN_INTERRUPT_WORDS", 2, 0, 20),
      falseInterruptionTimeout: num("GRIHA_LIVE_FALSE_INTERRUPTION_MS", 2000, 100, 30_000),
      resumeFalseInterruption: env.GRIHA_LIVE_RESUME_FALSE_INTERRUPTION !== "0",
    },
    preemptive: {
      ...defaultPreemptiveGenerationOptions,
      enabled: env.GRIHA_LIVE_PREEMPTIVE_GENERATION !== "0",
      preemptiveTts: env.GRIHA_LIVE_PREEMPTIVE_TTS === "1",
      maxSpeechDuration: num("GRIHA_LIVE_PREEMPTIVE_MAX_SPEECH_MS", 10_000, 1000, 60_000),
      maxRetries: num("GRIHA_LIVE_PREEMPTIVE_MAX_RETRIES", 3, 0, 10),
    },
    addressed: {
      ...defaultAddressedSpeechOptions,
      mode: env.GRIHA_LIVE_ADDRESSED_MODE === "automatic" ? "automatic" : env.GRIHA_LIVE_ADDRESSED_MODE === "push_to_talk" ? "push_to_talk" : "addressed",
    },
    idle: {
      userIdleTimeoutMs: num("GRIHA_LIVE_USER_IDLE_TIMEOUT_MS", 0, 0, 600_000),
      userWaitingTimeoutMs: num("GRIHA_LIVE_USER_WAITING_TIMEOUT_MS", 30_000, 0, 600_000),
    },
    completionMode: env.GRIHA_LIVE_TURN_MODE === "semantic_llm" ? "semantic_llm" : "heuristic",
  };
}
