/**
 * AUTH-06 (+ FU-A-01, A9-03): одноразовый токен входа живёт только во fragment (`#reentry=`/`#invite=`),
 * не уходит в query/логи/Referer. Legacy query-параметр всё ещё читается и вычищается.
 */
export interface LoginLocationLike {
  search: string;
  hash: string;
}

export interface LoginToken {
  value: string | null;
  source: "hash" | "query" | null;
}

function paramsFrom(raw: string): URLSearchParams {
  return new URLSearchParams(raw.replace(/^[?#]/, ""));
}

/** Читает `#param=` (fragment) и только потом legacy `?param=`. */
export function readLoginToken(param: string, loc: LoginLocationLike = location): LoginToken {
  if (loc.hash) {
    const fromHash = paramsFrom(loc.hash).get(param);
    if (fromHash !== null) return { value: fromHash.trim(), source: "hash" };
  }
  if (loc.search) {
    const fromQuery = paramsFrom(loc.search).get(param);
    if (fromQuery !== null) return { value: fromQuery.trim(), source: "query" };
  }
  return { value: null, source: null };
}

/** Убирает параметр и из search, и из hash, сохраняя остальные параметры и путь. */
export function clearLoginTokenHref(param: string, href: string): string {
  const url = new URL(href);
  url.searchParams.delete(param);
  if (url.hash) {
    const hashParams = paramsFrom(url.hash);
    hashParams.delete(param);
    const rest = hashParams.toString();
    url.hash = rest ? `#${rest}` : "";
  }
  return url.toString().replace(/\?$/, "").replace(/\?#/, "#");
}
