/** Learning pipeline v2 feature flag (default OFF = legacy behavior). */
export function isLearningPipelineEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.GRIHA_LEARNING_PIPELINE;
  return raw === "1" || raw?.toLowerCase() === "true";
}
