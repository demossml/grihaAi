import { getCoffeeTimesheetConfig, type CoffeeTimesheetConfig } from "./config.js";

export interface CoffeeStore {
  uuid: string;
  name: string;
  raw: Record<string, unknown>;
}

export interface CoffeeTimesheetClientOptions {
  config?: Partial<CoffeeTimesheetConfig>;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  now?: () => Date;
}

export interface CoffeeTimesheetQuery {
  storeUuid: string;
  month?: string;
  day?: string;
  staffId?: number;
}

export interface CoffeeStoreResolutionInput {
  storeUuid?: string;
  storeName?: string;
}

export class CoffeeTimesheetApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "CoffeeTimesheetApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pickString(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return "";
}

/** The API may wrap collections in `stores`, `data`, `items` or return them directly. */
export function normalizeCoffeeStores(payload: unknown): CoffeeStore[] {
  const root = asRecord(payload);
  const nested = root ? asRecord(root.data) : null;
  const candidates: unknown[] = Array.isArray(payload)
    ? payload
    : root && Array.isArray(root.stores)
      ? root.stores
      : root && Array.isArray(root.items)
        ? root.items
        : root && Array.isArray(root.data)
          ? root.data
          : nested && Array.isArray(nested.stores)
            ? nested.stores
            : nested && Array.isArray(nested.items)
              ? nested.items
              : [];
  const stores: CoffeeStore[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const record = asRecord(candidate);
    if (!record) continue;
    const uuid = pickString(record, ["uuid", "storeUuid", "store_uuid", "id"]);
    if (!uuid || seen.has(uuid)) continue;
    seen.add(uuid);
    const name = pickString(record, ["name", "title", "storeName", "store_name"]) || uuid;
    stores.push({ uuid, name, raw: record });
  }
  return stores;
}

function buildQuery(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && `${value}`.trim().length > 0) search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

function moscowMonth(now: Date): string {
  return new Date(now.getTime() + 3 * 60 * 60 * 1000).toISOString().slice(0, 7);
}

export class CoffeeTimesheetClient {
  private readonly config: CoffeeTimesheetConfig;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => Date;

  constructor(options: CoffeeTimesheetClientOptions = {}) {
    const fromEnv = getCoffeeTimesheetConfig(options.env ?? process.env);
    this.config = {
      ...fromEnv,
      ...options.config,
      storeUuids: options.config?.storeUuids ?? fromEnv.storeUuids,
    };
    this.fetchFn = options.fetchFn ?? fetch;
    this.now = options.now ?? (() => new Date());
  }

  get configuredStoreUuids(): string[] {
    return [...this.config.storeUuids];
  }

  get defaultMonth(): string {
    return moscowMonth(this.now());
  }

  private async request(
    method: string,
    route: string,
    options: {
      query?: Record<string, string | number | undefined>;
      body?: Record<string, unknown>;
      rawText?: boolean;
    } = {},
  ): Promise<unknown> {
    if (!this.config.token) {
      throw new CoffeeTimesheetApiError(
        0,
        "NOT_CONFIGURED",
        "GRIHA_COFFEE_TOKEN не задан. Токен 6.7 Coffee создаётся в админке и выставляется в секретах сервера.",
      );
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      const response = await this.fetchFn(
        `${this.config.baseUrl}${route}${buildQuery(options.query ?? {})}`,
        {
          method,
          headers: {
            Authorization: `Bearer ${this.config.token}`,
            Accept: "application/json",
            ...(options.body ? { "Content-Type": "application/json" } : {}),
          },
          ...(options.body ? { body: JSON.stringify(options.body) } : {}),
          signal: controller.signal,
        },
      );
      const text = await response.text();
      let parsed: unknown = undefined;
      if (text.length > 0) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = undefined;
        }
      }

      if (!response.ok) {
        const record = asRecord(parsed);
        const code =
          (record && typeof record.error === "string" && record.error) ||
          (record && typeof record.code === "string" && record.code) ||
          `HTTP_${response.status}`;
        const message =
          (record && typeof record.message === "string" && record.message) ||
          text.slice(0, 500) ||
          `6.7 Coffee API вернул ${response.status}`;
        throw new CoffeeTimesheetApiError(response.status, code, message, record ?? undefined);
      }

      if (options.rawText) return text;
      if (parsed !== undefined) return parsed;
      return text;
    } catch (err: unknown) {
      if (err instanceof CoffeeTimesheetApiError) throw err;
      if (err instanceof Error && err.name === "AbortError") {
        throw new CoffeeTimesheetApiError(0, "TIMEOUT", `6.7 Coffee API не ответил за ${this.config.timeoutMs} мс`);
      }
      throw new CoffeeTimesheetApiError(
        0,
        "NETWORK_ERROR",
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async me(): Promise<unknown> {
    return this.request("GET", "/me");
  }

  async stores(): Promise<CoffeeStore[]> {
    const payload = await this.request("GET", "/stores");
    return normalizeCoffeeStores(payload);
  }

  async resolveStore(input: CoffeeStoreResolutionInput = {}): Promise<CoffeeStore> {
    const stores = await this.stores();
    const explicitUuid = input.storeUuid?.trim();
    if (explicitUuid) {
      const match = stores.find((store) => store.uuid === explicitUuid);
      if (match) return match;
      if (stores.length > 0) {
        throw new CoffeeTimesheetApiError(
          403,
          "STORE_NOT_ALLOWED",
          `Точка ${explicitUuid} не доступна токену. Доступные: ${stores.map((s) => `${s.name} (${s.uuid})`).join("; ")}`,
          { stores: stores.map((s) => ({ uuid: s.uuid, name: s.name })) },
        );
      }
      return { uuid: explicitUuid, name: explicitUuid, raw: {} };
    }

    const storeName = input.storeName?.trim().toLowerCase();
    if (storeName) {
      const matches = stores.filter(
        (store) => store.name.toLowerCase() === storeName || store.uuid.toLowerCase() === storeName,
      );
      if (matches.length === 1) return matches[0];
      if (matches.length > 1) {
        throw new CoffeeTimesheetApiError(
          400,
          "AMBIGUOUS_STORE",
          `Название «${input.storeName}» совпало с несколькими точками. Укажите storeUuid.`,
          { stores: matches.map((s) => ({ uuid: s.uuid, name: s.name })) },
        );
      }
      throw new CoffeeTimesheetApiError(
        404,
        "STORE_NOT_FOUND",
        `Точка «${input.storeName}» не найдена. Доступные: ${stores.map((s) => `${s.name} (${s.uuid})`).join("; ") || "—"}`,
        { stores: stores.map((s) => ({ uuid: s.uuid, name: s.name })) },
      );
    }

    if (this.config.storeUuids.length === 1) {
      const configured = this.config.storeUuids[0];
      const match = stores.find((store) => store.uuid === configured);
      return match ?? { uuid: configured, name: configured, raw: {} };
    }
    if (stores.length === 1) return stores[0];
    if (stores.length === 0) {
      throw new CoffeeTimesheetApiError(404, "NO_STORES", "Токен не имеет доступных точек.");
    }
    throw new CoffeeTimesheetApiError(
      400,
      "STORE_REQUIRED",
      "Доступно несколько точек — укажите storeUuid или storeName.",
      { stores: stores.map((s) => ({ uuid: s.uuid, name: s.name })) },
    );
  }

  async timesheet(params: CoffeeTimesheetQuery): Promise<unknown> {
    return this.request("GET", "/timesheet", {
      query: {
        storeUuid: params.storeUuid,
        month: params.month ?? this.defaultMonth,
        day: params.day,
        staffId: params.staffId,
      },
    });
  }

  async periods(storeUuid: string, year?: number): Promise<unknown> {
    return this.request("GET", "/timesheet/periods", { query: { storeUuid, year } });
  }

  async rates(storeUuid: string): Promise<unknown> {
    return this.request("GET", "/timesheet/rates", { query: { storeUuid } });
  }

  async sellerSales(params: { storeUuid: string; month?: string }): Promise<unknown> {
    return this.request("GET", "/sales/sellers", {
      query: {
        storeUuid: params.storeUuid,
        month: params.month ?? this.defaultMonth,
      },
    });
  }

  async exportTimesheet(params: {
    storeUuid: string;
    month?: string;
    format?: "json" | "csv";
  }): Promise<unknown> {
    const format = params.format ?? "json";
    return this.request("GET", "/timesheet/export", {
      query: {
        storeUuid: params.storeUuid,
        month: params.month ?? this.defaultMonth,
        format,
      },
      rawText: format === "csv",
    });
  }

  async listProposals(params: {
    status?: string;
    storeUuid?: string;
    month?: string;
  } = {}): Promise<unknown> {
    return this.request("GET", "/timesheet/proposals", {
      query: { status: params.status, storeUuid: params.storeUuid, month: params.month },
    });
  }

  async getProposal(id: number): Promise<unknown> {
    return this.request("GET", `/timesheet/proposals/${encodeURIComponent(String(id))}`);
  }

  async createProposal(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/timesheet/proposals", { body });
  }

  async withdrawProposal(id: number): Promise<unknown> {
    return this.request("POST", `/timesheet/proposals/${encodeURIComponent(String(id))}/withdraw`, {
      body: {},
    });
  }
}
