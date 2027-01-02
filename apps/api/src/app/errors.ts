export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, details?: Record<string, unknown>) {
    super(code);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function appErrorResponse(error: unknown): Response {
  if (error instanceof AppError) {
    return new Response(
      JSON.stringify({ ok: false, error: error.code, ...(error.details ?? {}), ...(error.details ? { details: error.details } : {}) }),
      { status: error.status, headers: { "Content-Type": "application/json; charset=utf-8" } },
    );
  }
  console.error("[app-api]", error instanceof Error ? error.message : String(error));
  return new Response(JSON.stringify({ ok: false, error: "internal_error" }), {
    status: 500,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
