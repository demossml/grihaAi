/**
 * Platform 2027, волна 2: OTel-трейсы за флагом GRIHA_OTEL=1.
 * При выключенном флаге SDK не загружается и ничего не меняется.
 */

export interface TraceSpan {
  readonly name: string;
  setAttribute(key: string, value: string | number | boolean): void;
  end(): void;
}

export interface TracerLike {
  startSpan(name: string, attributes?: Record<string, string | number | boolean>): TraceSpan;
}

export interface OtelOptions {
  readonly endpoint?: string;
  readonly serviceName: string;
}

export function otelEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_OTEL === "1";
}

/**
 * Устанавливает OTel SDK, если GRIHA_OTEL=1 и пакеты установлены.
 * Возвращает tracer или null (выключено / нет пакетов).
 */
export async function installOtel(options: OtelOptions, env: NodeJS.ProcessEnv = process.env): Promise<TracerLike | null> {
  if (!otelEnabled(env)) return null;
  try {
    const apiModule = "@opentelemetry/api";
    const api = (await import(/* @vite-ignore */ apiModule)) as unknown as {
      trace: { getTracer(name: string): { startSpan(name: string, attributes?: Record<string, unknown>): { setAttribute(k: string, v: unknown): void; end(): void } } };
    };
    const tracer = api.trace.getTracer(options.serviceName);
    return {
      startSpan(name, attributes) {
        const span = tracer.startSpan(name, attributes ?? {});
        return {
          name,
          setAttribute(key, value) { span.setAttribute(key, value); },
          end() { span.end(); },
        };
      },
    };
  } catch {
    return null;
  }
}

/** Создаёт no-op tracer (используется, когда OTel выключен). */
export function noopTracer(): TracerLike {
  return {
    startSpan(name) {
      return { name, setAttribute() {}, end() {} };
    },
  };
}
