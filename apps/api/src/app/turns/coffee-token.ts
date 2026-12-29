/**
 * D5/CON-03: the 6.7 Coffee token may come from the process environment, but only the server
 * reads it. The env names are a fixed allowlist — nothing is taken from model arguments.
 */
export const COFFEE_TOKEN_ENV_NAMES = ["GRIHA_COFFEE_TOKEN", "GRIHA_APP_API_TOKEN"] as const;

export type CoffeeTokenEnvName = (typeof COFFEE_TOKEN_ENV_NAMES)[number];

export interface ResolvedCoffeeToken {
  envName: CoffeeTokenEnvName;
  value: string;
}

export function resolveCoffeeToken(env: NodeJS.ProcessEnv = process.env): ResolvedCoffeeToken | undefined {
  for (const envName of COFFEE_TOKEN_ENV_NAMES) {
    const value = env[envName]?.trim();
    if (value && !/[\r\n]/.test(value)) return { envName, value };
  }
  return undefined;
}
