import type { AttachmentRecord } from "@griha/secretary-core";

export function publicAttachment(record: AttachmentRecord): Record<string, unknown> {
  const isNote = Boolean(record.noteType);
  return {
    id: record.id,
    name: record.name,
    mime: record.mime,
    kind: record.kind,
    sizeBytes: record.sizeBytes,
    ...(record.width ? { width: record.width } : {}),
    ...(record.height ? { height: record.height } : {}),
    ...(record.pageCount ? { pageCount: record.pageCount } : {}),
    url: `/api/app/attachments/${record.id}`,
    ...(record.textContent ? { hasText: true } : {}),
    ...(isNote
      ? {
          noteType: record.noteType,
          durationMs: record.durationMs ?? 0,
          waveform: record.waveform ?? [],
          processingStatus: record.processingStatus ?? "ready",
          transcriptStatus: record.transcriptStatus ?? "none",
          ...(record.processingError ? { processingError: record.processingError } : {}),
          ...(record.transcript ? { transcript: record.transcript, hasTranscript: true } : {}),
          ...(record.noteType === "video_note"
            ? { thumbnailUrl: `/api/app/attachments/${encodeURIComponent(record.id)}?variant=thumb` }
            : {}),
        }
      : {}),
  };
}

export function messageAttachment(record: AttachmentRecord) {
  return {
    id: record.id,
    kind: record.kind,
    mime: record.mime,
    url: `/api/app/attachments/${record.id}`,
    name: record.name,
    sizeBytes: record.sizeBytes,
    ...(record.width ? { width: record.width } : {}),
    ...(record.height ? { height: record.height } : {}),
    ...(record.pageCount ? { pageCount: record.pageCount } : {}),
    ...(record.noteType
      ? {
          noteType: record.noteType,
          durationMs: record.durationMs ?? 0,
          waveform: record.waveform ?? [],
          processingStatus: record.processingStatus ?? "ready",
          transcriptStatus: record.transcriptStatus ?? "none",
          ...(record.transcript ? { transcript: record.transcript, hasTranscript: true } : {}),
          ...(record.noteType === "video_note"
            ? { thumbnailUrl: `/api/app/attachments/${encodeURIComponent(record.id)}?variant=thumb` }
            : {}),
        }
      : {}),
  };
}
