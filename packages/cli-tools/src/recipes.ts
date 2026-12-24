import type { CliManifest } from "./types.js";

export interface CliRecipe {
  slug: string;
  displayName: string;
  description: string;
  repo?: string;
  binaryHints: string[];
  keywords: string[];
  createManifest(version?: string): CliManifest;
}

const ytDlpRecipe: CliRecipe = {
  slug: "ytdlp",
  displayName: "yt-dlp",
  description: "Скачивание видео и метаданных с сайтов через yt-dlp.",
  repo: "yt-dlp/yt-dlp",
  binaryHints: ["yt-dlp", "ytdlp"],
  keywords: ["ytdlp", "yt-dlp", "видео", "скачать видео", "youtube", "download video"],
  createManifest(version?: string): CliManifest {
    return {
      schemaVersion: 1,
      app: "ytdlp",
      displayName: "yt-dlp",
      description: "Скачивание видео и метаданных через yt-dlp.",
      ...(version ? { version } : {}),
      keywords: ["ytdlp", "yt-dlp", "видео", "youtube", "скачать видео"],
      actions: [
        {
          name: "cli_ytdlp_info",
          description: "Получить метаданные видео по URL без скачивания файла (название, длительность, форматы).",
          parameters: {
            type: "object",
            properties: {
              url: { type: "string", format: "uri", description: "Ссылка на видео." },
            },
            required: ["url"],
            additionalProperties: false,
          },
          argv: ["--dump-single-json", "--no-download", { param: "url", positional: true, after: "--" }],
          cwd: "run",
          risk: "low",
          write: false,
          requiresApproval: false,
          timeoutMs: 60000,
          output: { format: "json", maxBytes: 65536 },
        },
        {
          name: "cli_ytdlp_download",
          description: "Скачать видео или аудио по URL в файл в рабочем каталоге запуска. Возвращает список созданных файлов.",
          parameters: {
            type: "object",
            properties: {
              url: { type: "string", format: "uri", description: "Ссылка на видео." },
              format: {
                type: "string",
                enum: ["best", "audio"],
                description: "best — лучшее видео, audio — только аудио.",
              },
            },
            required: ["url"],
            additionalProperties: false,
          },
          argv: [
            { param: "format", option: "--format", map: { best: "bestvideo+bestaudio/best", audio: "bestaudio/best" } },
            { param: "url", positional: true, after: "--" },
          ],
          cwd: "run",
          risk: "high",
          write: true,
          requiresApproval: true,
          timeoutMs: 300000,
          output: { format: "text", maxBytes: 65536 },
          artifacts: { maxFiles: 10, maxBytes: 524_288_000 },
        },
      ],
    };
  },
};

export const CLI_RECIPES: readonly CliRecipe[] = [ytDlpRecipe];

export function getRecipeForRepo(owner: string, repo: string): CliRecipe | undefined {
  const full = `${owner}/${repo}`.toLowerCase();
  return CLI_RECIPES.find((recipe) => recipe.repo?.toLowerCase() === full);
}

export function getRecipeForSlug(slug: string): CliRecipe | undefined {
  return CLI_RECIPES.find((recipe) => recipe.slug === slug);
}

export function getRecipeForRepoUrl(sourceUrl: string): CliRecipe | undefined {
  const match = /^https?:\/\/github\.com\/([^/]+)\/([^/?#]+)/i.exec(sourceUrl.trim());
  if (!match) return undefined;
  return getRecipeForRepo(match[1]!, match[2]!.replace(/\.git$/i, ""));
}
