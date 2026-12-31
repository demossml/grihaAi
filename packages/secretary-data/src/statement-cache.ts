/**
 * Platform 2027, волна 1: кэш prepared statements для node:sqlite.
 * Ограниченный LRU (по умолчанию 200), finalize() при вытеснении/сбросе.
 */

export interface StatementLike {
  finalize?: () => void;
}

export interface StatementCache<S extends StatementLike> {
  get(sql: string, prepare: (sql: string) => S): S;
  size(): number;
  clear(): void;
  stats(): { hits: number; misses: number; evictions: number };
}

export function createStatementCache<S extends StatementLike>(limit = 200): StatementCache<S> {
  const max = Math.max(1, limit);
  const map = new Map<string, S>();
  let hits = 0;
  let misses = 0;
  let evictions = 0;

  return {
    get(sql: string, prepare: (sql: string) => S): S {
      const existing = map.get(sql);
      if (existing) {
        hits += 1;
        map.delete(sql);
        map.set(sql, existing);
        return existing;
      }
      misses += 1;
      const statement = prepare(sql);
      map.set(sql, statement);
      if (map.size > max) {
        const oldestKey = map.keys().next().value as string | undefined;
        if (oldestKey !== undefined) {
          const oldest = map.get(oldestKey);
          map.delete(oldestKey);
          evictions += 1;
          try { oldest?.finalize?.(); } catch { /* finalize не должен ронять */ }
        }
      }
      return statement;
    },
    size: () => map.size,
    clear(): void {
      for (const statement of map.values()) {
        try { statement.finalize?.(); } catch { /* ignore */ }
      }
      map.clear();
    },
    stats: () => ({ hits, misses, evictions }),
  };
}
