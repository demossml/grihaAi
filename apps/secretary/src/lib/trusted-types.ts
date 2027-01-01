/**
 * Trusted Types (план Platform 2027, волна 1).
 * Политика создаётся один раз при старте; в браузерах без Trusted Types — no-op.
 */

export const TT_POLICY_NAME = "griha-secretary";

interface TrustedTypePolicyLike {
  createHTML(input: string): unknown;
  createScriptURL?(input: string): unknown;
}

interface TrustedTypesLike {
  createPolicy(name: string, rules: { createHTML(input: string): string; createScriptURL?(input: string): string }): TrustedTypePolicyLike;
}

export function trustedTypesSupported(): boolean {
  return typeof window !== "undefined" && typeof (window as unknown as { trustedTypes?: TrustedTypesLike }).trustedTypes === "object";
}

let policy: TrustedTypePolicyLike | null = null;
let installed = false;

/** Создаёт политику `griha-secretary` (идемпотентно). */
export function installTrustedTypesPolicy(): boolean {
  if (installed) return policy !== null;
  installed = true;
  const api = typeof window !== "undefined"
    ? (window as unknown as { trustedTypes?: TrustedTypesLike }).trustedTypes
    : undefined;
  if (!api || typeof api.createPolicy !== "function") {
    policy = null;
    return false;
  }
  try {
    policy = api.createPolicy(TT_POLICY_NAME, {
      createHTML(input: string): string {
        return input;
      },
      createScriptURL(input: string): string {
        return input;
      },
    });
    return true;
  } catch {
    // политика с таким именем уже создана или CSP запрещает — работаем как есть
    policy = null;
    return false;
  }
}

/** Пропускает HTML через политику (или возвращает строку как есть). */
export function toTrustedHtml(html: string): string {
  if (!installed) installTrustedTypesPolicy();
  if (!policy) return html;
  try {
    return policy.createHTML(html) as string;
  } catch {
    return html;
  }
}

/** URL скрипта/ворклета через политику (нужен для audioWorklet.addModule под require-trusted-types-for 'script'). */
export function toTrustedScriptUrl(url: string): string {
  if (!installed) installTrustedTypesPolicy();
  if (!policy || typeof policy.createScriptURL !== "function") return url;
  try {
    return policy.createScriptURL(url) as string;
  } catch {
    return url;
  }
}

/** Только для тестов. */
export function resetTrustedTypesForTests(): void {
  policy = null;
  installed = false;
}
