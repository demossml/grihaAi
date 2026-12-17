/**
 * Stage 7 group insights: aggregated counts and money only, no raw message
 * text. Reuses existing stores; missing optional stores yield zeros.
 */
import type { DocumentsRepository } from "../documents/DocumentsRepository.js";
import type { GroupMemoryService } from "../memory/GroupMemoryService.js";
import type { ModerationService } from "../moderation/ModerationService.js";
import type { HandoffService } from "../handoff/HandoffService.js";

export interface GroupInsights {
  chatId: string;
  sinceHours: number;
  generatedAt: string;
  messages: number;
  media: number;
  expenses: { count: number; sum: number };
  decisions: number;
  openQuestions: number;
  followUps: number;
  moderation: { queued: number; approved: number; rejected: number; executed: number; failed: number };
  handoffs: { open: number; assigned: number; resolved: number; closed: number; overdue: number };
}

export interface GroupAnalyticsDeps {
  documents?: DocumentsRepository;
  memory?: GroupMemoryService;
  moderation?: ModerationService;
  handoffs?: HandoffService;
  now?: () => Date;
}

const MEDIA_KINDS = ["photo", "document", "voice", "video", "video_note", "audio"];

export class GroupAnalyticsService {
  constructor(private readonly deps: GroupAnalyticsDeps = {}) {}

  async buildInsights(chatId: string, sinceHours = 24): Promise<GroupInsights> {
    const hours = Math.min(Math.max(Math.floor(sinceHours), 1), 168);
    const now = this.deps.now ? this.deps.now() : new Date();
    const sinceIso = new Date(now.getTime() - hours * 3_600_000).toISOString();
    const sinceDate = sinceIso.slice(0, 10);

    let messages = 0;
    let media = 0;
    let expenseCount = 0;
    let expenseSum = 0;
    if (this.deps.documents) {
      try {
        messages = this.deps.documents.countMessages({ chatId, fromDate: sinceIso });
        media = this.deps.documents.countMessages({ chatId, fromDate: sinceIso, kinds: MEDIA_KINDS });
      } catch {
        /* missing archive — zero */
      }
      try {
        const result = await this.deps.documents.query({ chatId, fromDate: sinceDate, limit: 500 });
        expenseCount = result.documents.length;
        expenseSum = result.documents.reduce((sum, doc) => sum + (doc.total ?? 0), 0);
      } catch {
        /* missing expenses — zero */
      }
    }

    let decisions = 0;
    let openQuestions = 0;
    let followUps = 0;
    if (this.deps.memory) {
      try {
        const catchUp = this.deps.memory.catchUp(chatId, 200);
        decisions = catchUp.decisions.length;
        openQuestions = catchUp.openQuestions.length;
        followUps = catchUp.followUps.length;
      } catch {
        /* missing memory — zero */
      }
    }

    const moderation = this.deps.moderation?.stats(chatId) ?? {
      queued: 0,
      approved: 0,
      rejected: 0,
      executed: 0,
      failed: 0,
    };
    const handoffs = this.deps.handoffs?.stats(chatId) ?? {
      open: 0,
      assigned: 0,
      resolved: 0,
      closed: 0,
      overdue: 0,
    };

    return {
      chatId,
      sinceHours: hours,
      generatedAt: now.toISOString(),
      messages,
      media,
      expenses: { count: expenseCount, sum: expenseSum },
      decisions,
      openQuestions,
      followUps,
      moderation,
      handoffs,
    };
  }
}
