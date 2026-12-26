import { looksLikeSecretText } from "@griha/secretary-core";

const SENSITIVE_PATTERNS: readonly RegExp[] = [
  /(?:api[_-]?key|token|secret|password|passwd|authorization|cookie|session)["']?\s*[:=]\s*["']?[^\s"',;]+/gi,
  /\b\d{13,19}\b/g,
  /\b\d{3}-\d{2}-\d{4}\b/g,
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
];

export function redactBrowserText(input: string, maxChars = 8_000): string {
  let text = input.replace(/\u0000/g, "");
  for (const pattern of SENSITIVE_PATTERNS) {
    text = text.replace(pattern, (match) => (match.includes("@") ? "[REDACTED_EMAIL]" : "[REDACTED]"));
  }
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  for (const line of lines) {
    if (looksLikeSecretText(line)) {
      kept.push("[REDACTED_SECRET_LINE]");
      continue;
    }
    kept.push(line);
  }
  text = kept.join("\n");
  if (text.length > maxChars) text = `${text.slice(0, Math.max(0, maxChars - 1))}…`;
  return text;
}

export function redactScreenshotBuffer(buffer: Buffer): { readonly buffer: Buffer; readonly redacted: boolean; readonly note: string } {
  // Without OCR we cannot safely inspect pixels in-process. Never leak raw bytes to model-visible output;
  // callers must save only masked screenshots or provide an external redactor hook.
  return {
    buffer,
    redacted: false,
    note: "pixel_redaction_not_applied_use_redactScreenshotHook",
  };
}
