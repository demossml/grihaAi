/**
 * Orchestration for one cleaning check (P03). Pure of Telegram/HTTP:
 * all side effects are injected, so unit tests need no network.
 */
import type { ModelConfig } from "@griha/shared-types";
import type { ImageInput, VisionCaller } from "../../utils/vision/image-analyzer.js";
import { formatCleaningVerdict } from "./format.js";
import {
  buildCleaningPrompt,
  extractRoleFromCaption,
  extractZoneFromCaption,
  normalizeZone,
} from "./prompt.js";
import type { CleaningCheckInsert } from "./service.js";
import type { CleaningCheckRecord, CleaningVerdictResult } from "./types.js";
import { parseCleaningResponse } from "./validate.js";

export const DEFAULT_MAX_CLEANING_CHECKS_PER_DAY = 100;

export interface CleaningCheckInput {
  chatId: string;
  threadId?: string;
  messageId?: string;
  caption?: string;
  zone?: string;
  fileIds: string[];
}

export interface CleaningVisionDeps {
  config: ModelConfig;
  caller: VisionCaller;
}

export interface CleaningCheckDeps {
  getVision: () => CleaningVisionDeps | null;
  /** Telegram file_id → data URL / base64. */
  downloadImage: (fileId: string) => Promise<string>;
  record: (input: CleaningCheckInsert) => CleaningCheckRecord;
  lookupMedia?: (
    fileId: string,
  ) => { fileUniqueId?: string; storageKey?: string; messageId?: number } | undefined;
  countToday?: (chatId: string) => number;
  maxPerDay?: number;
  now?: () => Date;
}

export interface CleaningCheckOutcome {
  ok: boolean;
  text: string;
  record?: CleaningCheckRecord;
  error?: string;
}

/** Start of the current Europe/Moscow day as a UTC ISO instant (UTC+3, no DST). */
export function startOfMskDay(now: Date = new Date()): string {
  const offsetMs = 3 * 60 * 60 * 1000;
  const msk = new Date(now.getTime() + offsetMs);
  return new Date(
    Date.UTC(msk.getUTCFullYear(), msk.getUTCMonth(), msk.getUTCDate()) - offsetMs,
  ).toISOString();
}

function unknownResult(zone?: string, issue?: string): CleaningVerdictResult {
  return {
    verdict: "unknown",
    zone: zone ?? "",
    ok: [],
    issues: issue ? [issue] : [],
    confidence: 0,
  };
}

export async function runCleaningCheck(
  input: CleaningCheckInput,
  deps: CleaningCheckDeps,
): Promise<CleaningCheckOutcome> {
  const now = deps.now ?? (() => new Date());
  const caption = input.caption?.trim();
  const zone = normalizeZone(input.zone) ?? extractZoneFromCaption(caption);
  const role = extractRoleFromCaption(caption);
  const fileIds = input.fileIds.map((f) => f.trim()).filter(Boolean);

  const finish = (
    result: CleaningVerdictResult,
    opts: { ok: boolean; error?: string },
  ): CleaningCheckOutcome => {
    const text = formatCleaningVerdict(result, { zone, role });
    if (fileIds.length === 0) return { ok: false, text, error: opts.error };
    const media = deps.lookupMedia?.(fileIds[0]);
    const record = deps.record({
      chatId: input.chatId,
      threadId: input.threadId,
      messageId:
        input.messageId ?? (media?.messageId !== undefined ? String(media.messageId) : undefined),
      zone: result.zone,
      verdict: result.verdict,
      ok: result.ok,
      issues: result.issues,
      confidence: result.confidence,
      photoFileId: fileIds[0],
      fileUniqueId: media?.fileUniqueId,
      storageKey: media?.storageKey,
      status: result.verdict === "unknown" ? "needs_review" : "new",
      source: "telegram",
      createdAt: now().toISOString(),
    });
    return { ok: opts.ok, text, record, error: opts.error };
  };

  if (fileIds.length === 0) {
    return finish(unknownResult(zone, "нет фото для проверки"), { ok: false, error: "no-file" });
  }

  const maxPerDay = deps.maxPerDay ?? DEFAULT_MAX_CLEANING_CHECKS_PER_DAY;
  if (deps.countToday && deps.countToday(input.chatId) >= maxPerDay) {
    return finish(unknownResult(zone, "дневной лимит проверок исчерпан"), {
      ok: false,
      error: "daily-limit",
    });
  }

  const vision = deps.getVision();
  if (!vision) {
    return finish(unknownResult(zone, "vision не настроен"), { ok: false, error: "vision-not-configured" });
  }

  let images: string[];
  try {
    images = await Promise.all(fileIds.map((id) => deps.downloadImage(id)));
  } catch (err: unknown) {
    return finish(unknownResult(zone, "не удалось скачать фото"), {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  try {
    const imageInputs: ImageInput[] = images.map((value) => ({ source: "base64", value }));
    const raw = await vision.caller(vision.config, imageInputs, "describe", undefined, {
      prompt: buildCleaningPrompt(zone, caption),
      temperature: 0.1,
    });
    const parsed = parseCleaningResponse(raw, { zone });
    const result: CleaningVerdictResult = {
      ...parsed,
      zone: parsed.zone || zone || "",
      ok: parsed.ok.slice(0, 3),
      issues: parsed.issues.slice(0, 3),
    };
    return finish(result, { ok: true });
  } catch (err: unknown) {
    return finish(unknownResult(zone, "vision не ответил"), {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
