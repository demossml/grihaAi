/** Small browser/domain helpers shared across the Secretary PWA. */

export function makeIdempotencyKey(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch {
    /* ignore */
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function parseQuickReminder(input: string): { text: string; at: string } {
  let work = input.trim();
  let date = new Date();
  const inMatch = work.match(/через\s+(\d+)\s*(мин|минут[а-я]*|ч|час[а-я]*)/i);
  if (inMatch) {
    const amount = Number(inMatch[1]);
    const isHours = /^ч/i.test(inMatch[2] ?? "");
    date = new Date(date.getTime() + amount * 60_000 * (isHours ? 60 : 1));
    work = work.replace(inMatch[0], "").trim();
  } else {
    const tomorrow = work.match(/завтра(?:\s+в\s+(\d{1,2})(?::(\d{2}))?)?/i);
    if (tomorrow) {
      date = new Date();
      date.setDate(date.getDate() + 1);
      date.setHours(Number(tomorrow[1] ?? 9), Number(tomorrow[2] ?? 0), 0, 0);
      work = work.replace(tomorrow[0], "").trim();
    } else {
      date = new Date(date.getTime() + 60 * 60_000);
    }
  }
  return { text: work || input.trim(), at: date.toISOString() };
}

export function formatVoiceDuration(startedAt: number): string {
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function preferredAudioMime(): string | undefined {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return undefined;
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const candidates = ios
    ? ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/webm"]
    : ["audio/webm;codecs=opus", "audio/webm", "audio/mp4;codecs=mp4a.40.2", "audio/mp4"];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type));
}

export function microphoneErrorMessage(error: unknown): string {
  const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Доступ к микрофону запрещён. Разрешите микрофон для mini.67coffee.ru в настройках Safari/PWA и перезагрузите приложение.";
  }
  if (name === "NotFoundError") return "Микрофон не найден на устройстве.";
  if (name === "NotReadableError" || name === "AbortError") return "Микрофон занят другим приложением. Закройте его и попробуйте снова.";
  return "Не удалось получить доступ к микрофону.";
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i] ?? 0);
  return btoa(binary);
}

export function base64ToBytes(raw: string): Uint8Array {
  const binary = atob(raw);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export interface ImageThumbnail {
  blob: Blob;
  width: number;
  height: number;
}

const MAX_THUMBNAIL_SOURCE_BYTES = 10 * 1024 * 1024;
const MAX_THUMBNAIL_SOURCE_PIXELS = 20_000_000;

export async function createImageThumbnail(file: File, maxSize = 512): Promise<ImageThumbnail | null> {
  const mime = file.type.toLowerCase();
  if (!mime.startsWith("image/") || mime === "image/svg+xml" || typeof createImageBitmap !== "function") return null;
  if (file.size > MAX_THUMBNAIL_SOURCE_BYTES) return null;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    try {
      const sourceWidth = bitmap.width;
      const sourceHeight = bitmap.height;
      if (sourceWidth <= 0 || sourceHeight <= 0 || sourceWidth * sourceHeight > MAX_THUMBNAIL_SOURCE_PIXELS) return null;
      const scale = Math.min(1, maxSize / Math.max(sourceWidth, sourceHeight));
      const width = Math.max(1, Math.round(sourceWidth * scale));
      const height = Math.max(1, Math.round(sourceHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) return null;
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, width, height);
      context.drawImage(bitmap, 0, 0, width, height);
      const { promise, resolve } = Promise.withResolvers<Blob | null>();
      canvas.toBlob((blob) => resolve(blob && blob.type === "image/jpeg" ? blob : null), "image/jpeg", 0.78);
      const blob = await promise;
      return blob ? { blob, width: sourceWidth, height: sourceHeight } : null;
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}
