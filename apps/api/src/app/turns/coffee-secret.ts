import { resolveCoffeeToken } from "./coffee-token.js";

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
  const names = new Set(secretNames);
  for (const name of names) if (isCoffeeSecretName(name)) return true;
  // D24(A): хранилище/точка без резолвимого токена не включает кофейные инструменты —
  // иначе промпт обещает coffee_*, а воркер отвечает coffee_not_configured.
  if (resolveCoffeeToken(env as NodeJS.ProcessEnv)) return true;
  const explicitRef = env.GRIHA_COFFEE_AGENT_SECRET_REF?.trim();
  if (explicitRef?.startsWith("secret:")) {
    const refName = explicitRef.slice("secret:".length).trim();
    if (refName && names.has(refName)) return true;
  }
  return false;
}
