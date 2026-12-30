import BetterSqlite3 from "better-sqlite3";
import { mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { logger } from "../app/logger.js";

type SqlValue = string | number | bigint | Buffer | null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
    event_id        TEXT PRIMARY KEY,
    event_type      TEXT NOT NULL,
    timestamp       TEXT NOT NULL,
    severity        TEXT NOT NULL,
    source          TEXT NOT NULL,
    schema_version  TEXT DEFAULT '1',
    service         TEXT,
    channel         TEXT,
    module          TEXT,
    operation       TEXT,
    task_id         TEXT,
    trace_id        TEXT,
    conversation_id TEXT,
    turn_id         TEXT,
    message_id      TEXT,
    agent_mode      TEXT,
    provider        TEXT,
    model           TEXT,
    tool_name       TEXT,
    tokens_in       INTEGER,
    tokens_out      INTEGER,
    redacted        INTEGER DEFAULT 0,
    truncated       INTEGER DEFAULT 0,
    message_role    TEXT,
    message_text    TEXT,
    error_message   TEXT,
    fingerprint     TEXT,
    payload         TEXT NOT NULL,
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_events_type ON events(event_type);
CREATE INDEX IF NOT EXISTS idx_events_severity ON events(severity);
CREATE INDEX IF NOT EXISTS idx_events_provider ON events(provider);
CREATE INDEX IF NOT EXISTS idx_events_tool ON events(tool_name);
CREATE INDEX IF NOT EXISTS idx_events_module ON events(module);
CREATE INDEX IF NOT EXISTS idx_events_fingerprint ON events(fingerprint);
CREATE INDEX IF NOT EXISTS idx_events_task ON events(task_id);
CREATE INDEX IF NOT EXISTS idx_events_trace ON events(trace_id);
CREATE INDEX IF NOT EXISTS idx_events_timestamp ON events(timestamp);
CREATE INDEX IF NOT EXISTS idx_events_conversation ON events(conversation_id);
CREATE INDEX IF NOT EXISTS idx_events_turn ON events(turn_id);
CREATE INDEX IF NOT EXISTS idx_events_message ON events(message_id);

CREATE TABLE IF NOT EXISTS log_messages (
    message_id      TEXT PRIMARY KEY,
    event_id        TEXT,
    conversation_id TEXT,
    turn_id         TEXT,
    role            TEXT NOT NULL,
    channel         TEXT,
    text            TEXT NOT NULL,
    timestamp       TEXT NOT NULL,
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON log_messages(conversation_id, timestamp);
CREATE INDEX IF NOT EXISTS idx_messages_turn ON log_messages(turn_id);
CREATE INDEX IF NOT EXISTS idx_messages_timestamp ON log_messages(timestamp);

CREATE TABLE IF NOT EXISTS storage_stats (
    id              INTEGER PRIMARY KEY CHECK (id = 1),
    updated_at      TEXT NOT NULL,
    db_bytes        INTEGER NOT NULL DEFAULT 0,
    max_bytes       INTEGER NOT NULL DEFAULT 0,
    soft_bytes      INTEGER NOT NULL DEFAULT 0,
    hard_bytes      INTEGER NOT NULL DEFAULT 0,
    events_count    INTEGER NOT NULL DEFAULT 0,
    oldest_event_at TEXT,
    last_prune_at   TEXT,
    pruned_events   INTEGER NOT NULL DEFAULT 0,
    alert           TEXT,
    full            INTEGER NOT NULL DEFAULT 0
);

CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(
    event_id UNINDEXED,
    error_message,
    message_text,
    tokenize = 'unicode61'
);

CREATE TABLE IF NOT EXISTS investigations (
    investigation_id TEXT PRIMARY KEY,
    trigger_type     TEXT NOT NULL,
    question         TEXT,
    scope_json       TEXT,
    context_json     TEXT,
    budget_json      TEXT,
    fingerprint      TEXT,
    status           TEXT NOT NULL DEFAULT 'queued',
    priority         TEXT NOT NULL DEFAULT 'P5',
    created_at       TEXT NOT NULL DEFAULT (datetime('now')),
    started_at       TEXT,
    completed_at     TEXT,
    result_summary   TEXT,
    error_message    TEXT,
    report_id        TEXT,
    tokens_used      INTEGER NOT NULL DEFAULT 0,
    cancel_requested INTEGER NOT NULL DEFAULT 0
);
 CREATE INDEX IF NOT EXISTS idx_investigations_status ON investigations(status);

CREATE TABLE IF NOT EXISTS investigation_cooldowns (
    fingerprint             TEXT PRIMARY KEY,
    last_investigation_at   TEXT NOT NULL,
    day_key                 TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
    task_id                 TEXT PRIMARY KEY,
    user_request_reference  TEXT,
    status                  TEXT,
    reason_category         TEXT,
    started_at              TEXT,
    completed_at            TEXT,
    duration_ms             INTEGER,
    main_commit             TEXT,
    metadata                TEXT,
    created_at              TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS errors (
    error_id            TEXT PRIMARY KEY,
    fingerprint         TEXT NOT NULL UNIQUE,
    first_seen          TEXT NOT NULL,
    last_seen           TEXT NOT NULL,
    occurrences         INTEGER NOT NULL DEFAULT 1,
    severity            TEXT NOT NULL,
    status              TEXT NOT NULL DEFAULT 'open',
    last_analysis_id    TEXT,
    last_analysis_at    TEXT,
    last_context        TEXT,
    module              TEXT,
    error_type          TEXT,
    created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_errors_status ON errors(status);

CREATE TABLE IF NOT EXISTS analysis_jobs (
    analysis_id     TEXT PRIMARY KEY,
    event_id        TEXT,
    fingerprint     TEXT,
    trigger_type    TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'queued',
    priority        TEXT NOT NULL DEFAULT 'P3',
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    started_at      TEXT,
    completed_at    TEXT,
    token_usage     INTEGER DEFAULT 0,
    error_message   TEXT,
    result_summary  TEXT
);
CREATE INDEX IF NOT EXISTS idx_analysis_status ON analysis_jobs(status);
CREATE INDEX IF NOT EXISTS idx_analysis_fingerprint ON analysis_jobs(fingerprint);

CREATE TABLE IF NOT EXISTS analysis_reports (
    report_id       TEXT PRIMARY KEY,
    analysis_id     TEXT NOT NULL,
    title           TEXT NOT NULL,
    summary         TEXT,
    root_cause      TEXT,
    recommendation  TEXT,
    prompt          TEXT,
    risk_level      TEXT,
    report_type     TEXT,
    github_branch   TEXT,
    commit_sha      TEXT,
    full_report     TEXT,
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS capabilities (
    capability_id   TEXT PRIMARY KEY,
    name            TEXT NOT NULL UNIQUE,
    category        TEXT,
    status          TEXT NOT NULL DEFAULT 'detected',
    first_detected  TEXT NOT NULL,
    last_detected   TEXT NOT NULL,
    occurrences     INTEGER NOT NULL DEFAULT 1,
    last_analysis_id TEXT,
    last_analysis_at TEXT,
    metadata        TEXT
);

CREATE TABLE IF NOT EXISTS performance_metrics (
    metric_id       TEXT PRIMARY KEY,
    task_id         TEXT,
    metric_name     TEXT NOT NULL,
    metric_value    REAL NOT NULL,
    unit            TEXT,
    timestamp       TEXT NOT NULL,
    metadata        TEXT
);
CREATE INDEX IF NOT EXISTS idx_perf_name ON performance_metrics(metric_name);

CREATE TABLE IF NOT EXISTS performance_baselines (
    metric_name     TEXT PRIMARY KEY,
    sample_count    INTEGER NOT NULL DEFAULT 0,
    mean_value      REAL NOT NULL DEFAULT 0,
    m2              REAL NOT NULL DEFAULT 0,
    last_anomaly_at TEXT,
    updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS github_publications (
    publication_id      TEXT PRIMARY KEY,
    report_id           TEXT NOT NULL,
    repository          TEXT,
    branch              TEXT,
    commit_sha          TEXT,
    publication_status  TEXT NOT NULL DEFAULT 'pending',
    pr_url              TEXT,
    created_at          TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at          TEXT
);

CREATE TABLE IF NOT EXISTS audit_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp   TEXT NOT NULL DEFAULT (datetime('now')),
    action      TEXT NOT NULL,
    actor       TEXT DEFAULT 'evolution',
    details     TEXT,
    success     INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS token_budget (
    day         TEXT PRIMARY KEY,
    used_tokens INTEGER NOT NULL DEFAULT 0,
    used_cost   REAL NOT NULL DEFAULT 0.0
);

CREATE TABLE IF NOT EXISTS analysis_cooldowns (
    fingerprint     TEXT PRIMARY KEY,
    last_analysis_at TEXT NOT NULL,
    analysis_count_day INTEGER NOT NULL DEFAULT 0,
    day_key         TEXT NOT NULL
);
`;

const EVENT_EXTRA_COLUMNS: Array<[string, string]> = [
  ["schema_version", "TEXT DEFAULT '1'"],
  ["service", "TEXT"],
  ["channel", "TEXT"],
  ["conversation_id", "TEXT"],
  ["turn_id", "TEXT"],
  ["message_id", "TEXT"],
  ["agent_mode", "TEXT"],
  ["provider", "TEXT"],
  ["model", "TEXT"],
  ["tool_name", "TEXT"],
  ["tokens_in", "INTEGER"],
  ["tokens_out", "INTEGER"],
  ["redacted", "INTEGER DEFAULT 0"],
  ["truncated", "INTEGER DEFAULT 0"],
  ["message_role", "TEXT"],
  ["message_text", "TEXT"],
  ["error_message", "TEXT"],
  ["event_name", "TEXT"],
  ["observed_at", "TEXT"],
  ["span_id", "TEXT"],
  ["parent_span_id", "TEXT"],
  ["agent_run_id", "TEXT"],
  ["redaction_version", "TEXT"],
  ["stack_trace", "TEXT"],
  ["duration_ms", "INTEGER"],
  ["main_commit", "TEXT"],
  ["environment", "TEXT"],
  ["error_type", "TEXT"],
];

export class Database {
  private db: BetterSqlite3.Database | null = null;
  private fts = false;

  constructor(
    public path: string,
    private readonly wal = true,
  ) {}

  connect(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    this.db = new BetterSqlite3(this.path);
    if (this.wal) {
      this.db.pragma("journal_mode = WAL");
      this.db.pragma("synchronous = FULL");
    }
    try {
      const autoVacuum = Number(this.db.pragma("auto_vacuum", { simple: true }));
      if (autoVacuum !== 2) {
        this.db.pragma("auto_vacuum = INCREMENTAL");
        this.db.exec("VACUUM");
      }
    } catch (err) {
      logger.warn({ msg: "database.auto_vacuum_failed", error: String(err) });
    }
    this.db.exec(SCHEMA);
    this.migrate();
    this.migrateV2();
    this.fts = Boolean(
      this.get(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'events_fts'",
      ),
    );
    if (this.fts) this.backfillFts();
    logger.info({ msg: "database.connected", path: this.path, wal: this.wal, fts: this.fts });
  }

  get hasFts(): boolean {
    return this.fts;
  }

  private backfillFts(): void {
    try {
      const indexed = this.get<{ c: number }>("SELECT COUNT(*) AS c FROM events_fts")?.c ?? 0;
      const total = this.get<{ c: number }>("SELECT COUNT(*) AS c FROM events")?.c ?? 0;
      if (indexed !== 0 || total === 0) return;
      const rows = this.all<{ event_id: string; error_message: string | null; message_text: string | null }>(
        "SELECT event_id, error_message, message_text FROM events",
      );
      this.transaction(() => {
        for (const row of rows) {
          this.execute(
            "INSERT INTO events_fts (event_id, error_message, message_text) VALUES (?, ?, ?)",
            [row.event_id, row.error_message ?? "", row.message_text ?? ""],
          );
        }
      });
    } catch (err) {
      logger.warn({ msg: "database.fts_backfill_failed", error: String(err) });
      this.fts = false;
    }
  }

  private migrate(): void {
    this.ensureColumn("errors", "last_analysis_at", "TEXT");
    this.ensureColumn("capabilities", "last_analysis_at", "TEXT");
    this.ensureColumn("capabilities", "last_analysis_id", "TEXT");
    this.ensureColumn("investigations", "context_json", "TEXT");
    this.ensureColumn("investigations", "budget_json", "TEXT");
    this.ensureColumn("investigations", "tokens_used", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("investigations", "cancel_requested", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("investigations", "fingerprint", "TEXT");
    this.raw().exec("CREATE INDEX IF NOT EXISTS idx_investigations_fingerprint ON investigations(fingerprint)");
    for (const [name, def] of EVENT_EXTRA_COLUMNS) {
      this.ensureColumn("events", name, def);
    }
    // W4-1: durable job queue for evolution background work
    this.raw().exec(`
      CREATE TABLE IF NOT EXISTS evolution_jobs (
        job_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_evolution_jobs_status ON evolution_jobs(status, kind);
      CREATE TABLE IF NOT EXISTS evolution_schedules (
        name TEXT PRIMARY KEY,
        interval_minutes INTEGER NOT NULL,
        last_run_at TEXT,
        next_run_at TEXT
      );
      CREATE TABLE IF NOT EXISTS evolution_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  }


  private migrateV2(): void {
    this.raw().exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS event_dispatch (
        dispatch_id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        consumer TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempt INTEGER NOT NULL DEFAULT 0,
        lease_until TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        processed_at TEXT,
        UNIQUE(event_id, consumer)
      );
      CREATE INDEX IF NOT EXISTS idx_event_dispatch_claim ON event_dispatch(status, consumer, lease_until);
      CREATE TABLE IF NOT EXISTS work_items (
        work_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        priority INTEGER NOT NULL DEFAULT 2,
        status TEXT NOT NULL DEFAULT 'queued',
        dedupe_key TEXT,
        payload_json TEXT NOT NULL DEFAULT '{}',
        lease_owner TEXT,
        lease_until TEXT,
        heartbeat_at TEXT,
        attempt INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        not_before TEXT,
        checkpoint_json TEXT NOT NULL DEFAULT '{}',
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_work_items_claim ON work_items(status, priority, not_before, created_at);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_work_items_active_dedupe
        ON work_items(kind, dedupe_key)
        WHERE dedupe_key IS NOT NULL AND status IN ('queued','claimed','running','retry_wait','waiting_human');
      CREATE TABLE IF NOT EXISTS incidents (
        incident_id TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        first_seen TEXT NOT NULL,
        last_seen TEXT NOT NULL,
        occurrences INTEGER NOT NULL DEFAULT 1,
        severity TEXT NOT NULL,
        environment TEXT,
        commit_sha TEXT,
        finding_id TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_incidents_fingerprint ON incidents(fingerprint, last_seen);
      CREATE TABLE IF NOT EXISTS findings (
        finding_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        summary TEXT,
        category TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'medium',
        status TEXT NOT NULL DEFAULT 'candidate',
        confidence REAL NOT NULL DEFAULT 0,
        dedupe_key TEXT NOT NULL,
        root_cause_status TEXT NOT NULL DEFAULT 'unknown',
        first_detected TEXT NOT NULL,
        last_seen TEXT NOT NULL,
        owner_module TEXT,
        fixed_by_commit TEXT,
        priority_score REAL NOT NULL DEFAULT 0,
        priority TEXT NOT NULL DEFAULT 'P2',
        false_positive_reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_findings_status ON findings(status, severity, last_seen);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_findings_active_dedupe
        ON findings(dedupe_key)
        WHERE status NOT NULL AND status NOT IN ('resolved','false_positive','duplicate');
      CREATE TABLE IF NOT EXISTS finding_evidence (
        evidence_id TEXT PRIMARY KEY,
        finding_id TEXT NOT NULL,
        evidence_type TEXT NOT NULL,
        event_id TEXT,
        file_path TEXT,
        line_start INTEGER,
        line_end INTEGER,
        commit_sha TEXT,
        artifact_id TEXT,
        claim TEXT NOT NULL,
        verification_status TEXT NOT NULL DEFAULT 'unverified',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_finding_evidence_finding ON finding_evidence(finding_id, evidence_type);
      CREATE TABLE IF NOT EXISTS investigation_runs (
        run_id TEXT PRIMARY KEY,
        finding_id TEXT NOT NULL,
        trigger TEXT NOT NULL,
        base_commit TEXT,
        status TEXT NOT NULL DEFAULT 'queued',
        started_at TEXT,
        completed_at TEXT,
        budget_json TEXT,
        tokens_used INTEGER NOT NULL DEFAULT 0,
        model_profile TEXT,
        result_artifact_id TEXT,
        evidence_manifest_json TEXT,
        verdict TEXT,
        summary TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_investigation_runs_finding ON investigation_runs(finding_id, created_at);
      CREATE TABLE IF NOT EXISTS proposals (
        proposal_id TEXT PRIMARY KEY,
        finding_id TEXT NOT NULL,
        title TEXT NOT NULL,
        design_json TEXT NOT NULL,
        risk_level TEXT NOT NULL,
        affected_paths_json TEXT NOT NULL,
        acceptance_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_proposals_finding ON proposals(finding_id, created_at);
      CREATE TABLE IF NOT EXISTS patch_attempts (
        patch_id TEXT PRIMARY KEY,
        proposal_id TEXT NOT NULL,
        base_commit TEXT,
        branch TEXT,
        worktree_path TEXT,
        diff_hash TEXT,
        diff_text TEXT,
        changed_paths_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'created',
        agent_profile TEXT,
        policy_decision_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_patch_attempts_proposal ON patch_attempts(proposal_id, created_at);
      CREATE TABLE IF NOT EXISTS validation_runs (
        validation_id TEXT PRIMARY KEY,
        patch_id TEXT NOT NULL,
        suite TEXT NOT NULL,
        status TEXT NOT NULL,
        exit_code INTEGER,
        report_artifact_id TEXT,
        details_json TEXT,
        started_at TEXT NOT NULL,
        completed_at TEXT
      );
      CREATE TABLE IF NOT EXISTS artifacts (
        artifact_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        uri_or_path TEXT,
        sha256 TEXT,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        retention_class TEXT NOT NULL DEFAULT 'standard',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS inspection_scopes (
        scope_id TEXT PRIMARY KEY,
        path_glob TEXT NOT NULL,
        purpose TEXT,
        criticality TEXT NOT NULL DEFAULT 'medium',
        last_scanned_commit TEXT,
        last_scanned_at TEXT,
        scanner_version TEXT,
        ruleset_version TEXT,
        next_scan_reason TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS inspection_runs (
        inspection_id TEXT PRIMARY KEY,
        scope_id TEXT,
        base_commit TEXT,
        scope TEXT NOT NULL,
        strategy TEXT NOT NULL,
        status TEXT NOT NULL,
        findings_count INTEGER NOT NULL DEFAULT 0,
        details_json TEXT,
        started_at TEXT NOT NULL,
        completed_at TEXT
      );
      CREATE TABLE IF NOT EXISTS module_registry (
        module_id TEXT PRIMARY KEY,
        path_glob TEXT NOT NULL,
        purpose TEXT,
        owner TEXT,
        criticality TEXT NOT NULL DEFAULT 'medium',
        business_rules_json TEXT NOT NULL DEFAULT '[]',
        test_map_json TEXT NOT NULL DEFAULT '[]',
        security_boundary INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        indexed_commit TEXT
      );
      CREATE TABLE IF NOT EXISTS autonomy_policies (
        policy_id TEXT PRIMARY KEY,
        version TEXT NOT NULL,
        action TEXT NOT NULL,
        risk TEXT NOT NULL,
        path_glob TEXT,
        decision TEXT NOT NULL,
        required_gates_json TEXT NOT NULL DEFAULT '[]',
        active_from TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS knowledge_records (
        record_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        commit_sha TEXT,
        provenance_json TEXT NOT NULL DEFAULT '{}',
        artifact_id TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_task_name ON events(task_id, event_name);
      CREATE INDEX IF NOT EXISTS idx_events_trace_time ON events(trace_id, timestamp);
      CREATE INDEX IF NOT EXISTS idx_events_turn_time ON events(turn_id, timestamp);
      CREATE INDEX IF NOT EXISTS idx_events_type_time ON events(event_type, timestamp);
    `);
    const ensureV2Cols: Array<[string, string]> = [
      ["target_type", "TEXT"],
      ["target_id", "TEXT"],
      ["policy_version", "TEXT"],
      ["decision", "TEXT"],
      ["input_hash", "TEXT"],
      ["output_hash", "TEXT"],
      ["prev_hash", "TEXT"],
      ["entry_hash", "TEXT"],
    ];
    for (const [name, def] of ensureV2Cols) this.ensureColumn("audit_log", name, def);
    this.ensureColumn("patch_attempts", "commit_sha", "TEXT");
    this.execute(
      "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)",
      ["v2.0.0", new Date().toISOString()],
    );
  }

  applyMigration(version: string, fn: () => void): boolean {
    const exists = this.get("SELECT version FROM schema_migrations WHERE version = ?", [version]);
    if (exists) return false;
    this.transaction(() => {
      fn();
      this.execute("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)", [version, new Date().toISOString()]);
    });
    return true;
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const cols = this.all<{ name: string }>(`PRAGMA table_info(${table})`);
    if (!cols.some((c) => c.name === column)) {
      this.raw().exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
      logger.info({ msg: "database.closed" });
    }
  }

  raw(): BetterSqlite3.Database {
    if (!this.db) throw new Error("Database not connected");
    return this.db;
  }

  sizeBytes(): number {
    let total = 0;
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        total += statSync(`${this.path}${suffix}`).size;
      } catch {
        // file may not exist yet
      }
    }
    return total;
  }

  execute(sql: string, params: unknown[] = []): { changes: number } {
    const info = this.raw().prepare(sql).run(...(params as SqlValue[]));
    return { changes: info.changes };
  }

  get<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): T | undefined {
    return this.raw().prepare(sql).get(...(params as SqlValue[])) as T | undefined;
  }

  all<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): T[] {
    return this.raw().prepare(sql).all(...(params as SqlValue[])) as T[];
  }

  transaction<T>(fn: () => T): T {
    return this.raw().transaction(fn)();
  }

  recoverStaleJobs(): number {
    const now = new Date().toISOString();
    return this.transaction(() => {
      let changes = 0;
      changes += this.execute(
        "UPDATE analysis_jobs SET status = 'queued', started_at = NULL WHERE status = 'analyzing'",
      ).changes;
      changes += this.execute(
        "UPDATE investigations SET status = 'queued', started_at = NULL WHERE status = 'running' AND cancel_requested = 0",
      ).changes;
      changes += this.execute(
        "UPDATE work_items SET status = CASE WHEN attempt >= max_attempts THEN 'dead_letter' ELSE 'retry_wait' END, lease_owner = NULL, lease_until = NULL, not_before = COALESCE(not_before, ?) WHERE status IN ('claimed','running') AND lease_until IS NOT NULL AND lease_until < ?",
        [now, now],
      ).changes;
      changes += this.execute(
        "UPDATE event_dispatch SET status = 'pending', lease_until = NULL WHERE status = 'processing' AND lease_until IS NOT NULL AND lease_until < ?",
        [now],
      ).changes;
      return changes;
    });
  }
}
