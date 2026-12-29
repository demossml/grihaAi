/**
 * FU-COF-03: единое определение «кофейного токена» для промпта (context-builder) и воркера (worker.ts).
 * Точное совпадение имени — как в воркере: `API_APP_67COFFEE_RU`, без `startsWith`.
 */
export const COFFEE_AGENT_SECRET_NAME = "API_APP_67COFFEE_RU";

export function isCoffeeSecretName(name: string): boolean {
  return name === COFFEE_AGENT_SECRET_NAME;
}

export function hasCoffeeCredentials(
  secretNames: Iterable<string>,
  env: Record<string, string | undefined> = process.env,
): boolean {
  for (const name of secretNames) if (isCoffeeSecretName(name)) return true;
  return Boolean(
    env.GRIHA_COFFEE_TOKEN?.trim() ||
      env.GRIHA_APP_API_TOKEN?.trim() ||
      env.GRIHA_COFFEE_AGENT_SECRET_REF?.trim() ||
      env.GRIHA_COFFEE_STORE_UUID?.trim(),
  );
}
