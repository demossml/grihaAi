/**
 * Stage 6 two-pass receipt extraction: cheap light pass first, deep pass only
 * when confidence is low or required fields are missing. Every attempt is
 * stored with per-field confidence and reasons.
 */
import type { DocumentExtractor, ExtractorInput, ExtractorResult } from "./extractors/types.js";
import type { ReceiptIntelligenceService } from "./ReceiptIntelligenceService.js";

export interface ReceiptExtractionInput extends ExtractorInput {
  documentId: string;
}

export interface ReceiptExtractionResult {
  result: ExtractorResult;
  mode: "light" | "deep";
  confidence: Record<string, number>;
  reasons: string[];
  attempts: number;
}

export function fieldConfidence(result: ExtractorResult): {
  confidence: Record<string, number>;
  reasons: string[];
} {
  const confidence: Record<string, number> = {
    kind: result.kind !== "unknown" ? 0.9 : 0.2,
    total: result.total != null ? Math.max(0.5, Math.min(1, result.confidence)) : 0,
    supplier: result.supplier ? Math.max(0.5, Math.min(1, result.confidence)) : 0,
    docDate: result.docDate ? 0.7 : 0,
    items: result.items && result.items.length > 0 ? 0.7 : 0,
  };
  const reasons: string[] = [];
  if (result.total == null) reasons.push("missing_total");
  if (!result.supplier) reasons.push("missing_supplier");
  if (!result.docDate) reasons.push("missing_date");
  if (result.kind === "unknown") reasons.push("unknown_kind");
  if (result.needsReview) reasons.push("extractor_needs_review");
  return { confidence, reasons };
}

export class ReceiptExtractionPipeline {
  constructor(
    private readonly light: DocumentExtractor,
    private readonly deep: DocumentExtractor | undefined,
    private readonly receipts: ReceiptIntelligenceService,
    private readonly threshold = 0.75,
  ) {}

  async extract(input: ReceiptExtractionInput): Promise<ReceiptExtractionResult> {
    const lightResult = await this.light.extract(input);
    const lightMeta = fieldConfidence(lightResult);
    this.receipts.recordExtraction({
      documentId: input.documentId,
      attempt: 1,
      mode: "light",
      fields: lightResult,
      confidence: lightMeta.confidence,
      reasons: lightMeta.reasons,
    });

    const minTotalConfidence = lightMeta.confidence.total ?? 0;
    const needsDeep =
      this.deep !== undefined &&
      (lightResult.confidence < this.threshold ||
        lightResult.needsReview ||
        minTotalConfidence < this.threshold ||
        lightMeta.reasons.length > 0);

    if (!needsDeep || !this.deep) {
      return {
        result: lightResult,
        mode: "light",
        confidence: lightMeta.confidence,
        reasons: lightMeta.reasons,
        attempts: 1,
      };
    }

    try {
      const deepResult = await this.deep.extract(input);
      const deepMeta = fieldConfidence(deepResult);
      this.receipts.recordExtraction({
        documentId: input.documentId,
        attempt: 2,
        mode: "deep",
        fields: deepResult,
        confidence: deepMeta.confidence,
        reasons: deepMeta.reasons,
      });
      const useDeep =
        deepResult.confidence >= lightResult.confidence &&
        (deepResult.total != null || lightResult.total == null);
      if (useDeep) {
        return {
          result: deepResult,
          mode: "deep",
          confidence: deepMeta.confidence,
          reasons: deepMeta.reasons,
          attempts: 2,
        };
      }
      return {
        result: lightResult,
        mode: "light",
        confidence: lightMeta.confidence,
        reasons: [...lightMeta.reasons, "deep_not_better"],
        attempts: 2,
      };
    } catch (err: unknown) {
      return {
        result: lightResult,
        mode: "light",
        confidence: lightMeta.confidence,
        reasons: [...lightMeta.reasons, `deep_failed:${err instanceof Error ? err.message : String(err)}`],
        attempts: 2,
      };
    }
  }
}
