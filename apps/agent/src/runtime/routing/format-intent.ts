/**
 * Output-format contract: жёсткое правило «что просили — то и отдаём».
 *
 * Пользователь явно назвал формат (Excel/CSV/Word/PPTX/PDF) → другой формат
 * отдавать нельзя. «Ответь в чате» / «без файла» → файл не прикрепляем вообще.
 * PDF допустим только при явном запросе PDF/документа; generic data-вопрос
 * получает ответ в чате, а не PDF «по умолчанию».
 */

export type RequestedFormat =
  | "pdf"
  | "xlsx"
  | "csv"
  | "docx"
  | "pptx"
  | "txt"
  | "json"
  | "xml"
  | "md"
  | "html";

export interface FormatIntent {
  /** Форматы, явно названные пользователем (может быть несколько). */
  explicitFormats: RequestedFormat[];
  /** Пользователь попросил ответ в чате / без файла (и формат не назван). */
  chatOnly: boolean;
  /** Пользователь просит документ/отчёт/файл без указания формата. */
  documentRequested: boolean;
  /** Пользователь просит веб-страницу/интерактивный виджет в Telegram. */
  widgetRequested: boolean;
}

const FORMAT_PATTERNS: ReadonlyArray<readonly [RequestedFormat, RegExp]> = [
  ["pdf", /\bpdf\b|пдф/i],
  ["xlsx", /excel|эксел|xlsx|\bxls\b|google\s*sheets|гугл\s*таблиц/i],
  ["csv", /\bcsv\b/i],
  ["docx", /\bword\b|ворд|docx|\bdoc\b/i],
  ["pptx", /powerpoint|power point|pptx|презентац|слайд/i],
  ["txt", /\btxt\b|текстов(?:ый|ом)\s+файл/i],
  ["json", /\bjson\b/i],
  ["xml", /\bxml\b/i],
  ["md", /\bmd\b|markdown|маркдаун/i],
  ["html", /\bhtml\b/i],
];

/** Явный запрос документа/файла без указания формата. */
const DOCUMENT_PATTERN = /отч[её]т|табел|timesheet|документ|\bфайл|вложени|прикреп|\breport\b|\bdocument\b/i;

/** Запрос веб-страницы/дашборда/мини-приложения Telegram. */
const WIDGET_PATTERN =
  /веб[\s-]?страниц|вебстраниц|виджет|мини[\s-]?приложен|mini\s*app|пульт\s+гриш|интерактивн(?:ая|ую|ой|ый|ого)?\s+(?:карточк|страниц|виджет)/i;

const CHAT_ONLY_PATTERNS: ReadonlyArray<RegExp> = [
  /(?:ответ|напиши|пришли|скинь|покажи|выведи|выдай)[^.!?\n]{0,40}(?:в чате|в этот чат|сюда|текстом|сообщением)/i,
  /(?:только|просто)\s+(?:текст|текстом|в чате)/i,
  /без\s+(?:файл|вложени|документ)/i,
  /не\s+(?:скидывай|присылай|отправляй)[^.!?\n]{0,20}(?:файл|pdf|документ)/i,
  /\b(?:in chat|as text|text only|no files?|without (?:a )?file)\b/i,
];

/** Формат упомянут с отрицанием: «не pdf», «без pdf», «вместо pdf», «не нужен pdf». */
function isNegatedMention(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 24), index);
  if (/не\s+только[^.!?\n]{0,12}$/i.test(before)) return false;
  return /(?:не|без|вместо)[^.!?\n]{0,12}$/i.test(before);
}

function hasFormat(text: string, re: RegExp): boolean {
  const global = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
  let match: RegExpExecArray | null;
  while ((match = global.exec(text)) !== null) {
    if (!isNegatedMention(text, match.index)) return true;
    if (match.index === global.lastIndex) global.lastIndex += 1;
  }
  return false;
}

export function detectFormatIntent(text: string): FormatIntent {
  const raw = text ?? "";
  const explicitFormats: RequestedFormat[] = [];
  for (const [format, re] of FORMAT_PATTERNS) {
    if (hasFormat(raw, re)) explicitFormats.push(format);
  }
  const chatAsked = CHAT_ONLY_PATTERNS.some((re) => re.test(raw));
  // Явный формат сильнее «в чате»: «пришли в Excel, не в чат» — это Excel.
  const chatOnly = chatAsked && explicitFormats.length === 0;
  return {
    explicitFormats,
    chatOnly,
    documentRequested: DOCUMENT_PATTERN.test(raw),
    widgetRequested: WIDGET_PATTERN.test(raw),
  };
}

/**
 * Разрешён ли PDF для этого запроса.
 * - «ответь в чате» → нет;
 * - назван формат → только если среди них есть pdf;
 * - иначе → только при явном запросе документа/файла/отчёта.
 */
export function shouldGeneratePdf(intent: FormatIntent): boolean {
  if (intent.chatOnly) return false;
  if (intent.widgetRequested) return false;
  if (intent.explicitFormats.length > 0) return intent.explicitFormats.includes("pdf");
  return intent.documentRequested;
}

/** Разрешён ли конкретный формат файла (для guard'ов инструментов). */
export function isFormatAllowed(intent: FormatIntent, format: RequestedFormat): boolean {
  if (intent.chatOnly) return false;
  if (intent.widgetRequested) return false;
  if (intent.explicitFormats.length > 0) return intent.explicitFormats.includes(format);
  return true;
}

/** Формат по расширению файла (для проверки фактически созданного артефакта). */
export function formatFromPath(filePath: string): RequestedFormat | "other" {
  const ext = (filePath.split(".").pop() ?? "").toLowerCase();
  switch (ext) {
    case "pdf":
      return "pdf";
    case "xlsx":
    case "xls":
      return "xlsx";
    case "csv":
      return "csv";
    case "docx":
    case "doc":
      return "docx";
    case "pptx":
      return "pptx";
    case "txt":
      return "txt";
    case "json":
      return "json";
    case "xml":
      return "xml";
    case "md":
    case "markdown":
      return "md";
    case "html":
    case "htm":
      return "html";
    default:
      return "other";
  }
}

/** Быстрый PDF-путь отчёта допустим только по контракту формата. */
export function shouldRunReportPdfFastPath(
  decision: { kind: string } | null | undefined,
  text: string,
): boolean {
  if (decision?.kind !== "report_dispatch") return false;
  return shouldGeneratePdf(detectFormatIntent(text));
}
