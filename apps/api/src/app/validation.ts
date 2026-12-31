/**
 * Platform 2027, волна 1: реестр Zod-схем с компиляцией (zod/compile).
 * Поведение ошибок обязано совпадать с обычным parse — см. validation.test.ts.
 */

export interface CompiledParser<T> {
  parse(input: unknown): T;
}

export interface SchemaRegistryEntry {
  readonly name: string;
  readonly compiled: boolean;
  parse(input: unknown): unknown;
  stats(): { name: string; compiled: boolean; calls: number };
}

export interface SchemaRegistry {
  register<T>(name: string, schema: ZodLikeSchema<T>): CompiledParser<T>;
  entries(): readonly SchemaRegistryEntry[];
}

/** Минимальный структурный тип схемы Zod 4, чтобы не тянуть типы в рантайм. */
export interface ZodLikeSchema<T> {
  parse(input: unknown): T;
  compile?: () => { parse(input: unknown): T };
}

export interface SchemaRegistryOptions {
  /** undefined → читаем GRIHA_ZOD_COMPILE !== "0". */
  readonly compile?: boolean;
}

function compileEnabled(options?: SchemaRegistryOptions): boolean {
  if (options?.compile !== undefined) return options.compile;
  const raw = typeof process !== "undefined" ? process.env.GRIHA_ZOD_COMPILE : undefined;
  return raw !== "0";
}

export function createSchemaRegistry(options?: SchemaRegistryOptions): SchemaRegistry {
  const compile = compileEnabled(options);
  const list: SchemaRegistryEntry[] = [];

  return {
    register<T>(name: string, schema: ZodLikeSchema<T>): CompiledParser<T> {
      let parser: { parse(input: unknown): T } = schema;
      let compiled = false;
      if (compile && typeof schema.compile === "function") {
        try {
          parser = schema.compile();
          compiled = true;
        } catch {
          parser = schema;
          compiled = false;
        }
      }
      let calls = 0;
      const entry: SchemaRegistryEntry = {
        name,
        compiled,
        parse(input: unknown): unknown {
          calls += 1;
          return parser.parse(input);
        },
        stats: () => ({ name, compiled, calls }),
      };
      list.push(entry);
      return { parse: (input) => entry.parse(input) as T };
    },
    entries: () => list,
  };
}
