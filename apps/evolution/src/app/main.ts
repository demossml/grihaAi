#!/usr/bin/env node
import { resolve, isAbsolute } from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { getSettings, ensureDirs, CONFIG_DIR, ROOT, type Settings, DATA_DIR } from "./config.js";
import { EvolutionLifecycle, SystemState } from "./lifecycle.js";
import { logger } from "./logger.js";
import { EventCollector } from "../collector/eventCollector.js";
import { EventBus } from "../bus/eventBus.js";
import { Database } from "../storage/database.js";
import {
  EventRepository,
  ErrorRepository,
  AnalysisRepository,
  TaskRepository,
  CooldownRepository,
} from "../storage/repositories.js";
import { StorageManager } from "../storage/storageManager.js";
import { LogQueryService } from "../query/logQueryService.js";
import { OpenAiCompatibleClient } from "../llm/openAiCompatibleClient.js";
import { InvestigationRepository } from "../investigation/investigationRepository.js";
import { InvestigationWorker } from "../investigation/investigationWorker.js";
import { InvestigationTrigger } from "../investigation/investigationTrigger.js";
import { Observer } from "../observers/observer.js";
import { CapabilityMonitor } from "../monitors/capabilityMonitor.js";
import { PerformanceMonitor } from "../monitors/performanceMonitor.js";
import { RuleEngine } from "../rules/ruleEngine.js";
import { ContextBuilder } from "../analysis/contextBuilder.js";
import { LLMAnalyst, StubLLMProvider } from "../analysis/analyst.js";
import { ManualAnalyzer } from "../analysis/manualAnalyzer.js";
import { ReportGenerator } from "../reports/reportGenerator.js";
import { PromptGenerator } from "../reports/promptGenerator.js";
import { GitHubPublisher } from "../github/publisher.js";
import { AuditLog } from "../security/audit.js";
import { EvolutionApiServer } from "../api/server.js";
import { assertHttpConfig, getHttpConfig } from "../api/config.js";
import { EvolutionV2Service } from "../v2/service.js";
import { PluginRegistry } from "../core/registry.js";
import { SkillRegistry } from "../core/skills.js";
import { loadTrustedDirs } from "../core/trust.js";
import { SessionStore } from "../core/sessions.js";
import { PatchPlanner } from "../codegen/patchPlanner.js";
import { SandboxRunner } from "../codegen/sandbox.js";
import { CodegenWorker, type CodegenInput, type CodegenOutcome } from "../codegen/codegenWorker.js";
import { AgentCodegen } from "../codegen/agentCodegen.js";
import { WorktreeSandbox } from "../codegen/worktreeSandbox.js";
import { SelfUpdater } from "../github/selfUpdate.js";
import { Outbox } from "../github/outbox.js";
import { GitHubClient } from "../github/client.js";
import { GitHubReader } from "../github/reader.js";
import { StateArchive } from "../github/stateArchive.js";
import { EvolutionOrchestrator } from "../github/orchestrator.js";
import { AutoMerger } from "../github/autoMerger.js";
import { AutoDeployer } from "../github/autoDeployer.js";
import { JobStore } from "../core/jobs.js";
import { ScheduleStore } from "../core/schedules.js";
import { backupDatabase, pruneBackups } from "../storage/backup.js";
import { SelfPatchTrigger } from "../codegen/selfPatchTrigger.js";
import type { AutonomyConfig } from "../security/autonomyPolicy.js";

function execFileSyncSafe(cmd: string, args: string[], cwd: string): string {
  return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export class EvolutionApp {
  settings: Settings;
  lifecycle = new EvolutionLifecycle();
  db: Database;
  bus = new EventBus();
  private stopFlag = false;
  private analysisTimer: ReturnType<typeof setTimeout> | null = null;
  private retentionTimer: ReturnType<typeof setInterval> | null = null;
  private storageTimer: ReturnType<typeof setInterval> | null = null;

  eventRepo!: EventRepository;
  errorRepo!: ErrorRepository;
  analysisRepo!: AnalysisRepository;
  taskRepo!: TaskRepository;
  cooldownRepo!: CooldownRepository;
  audit!: AuditLog;
  rules!: RuleEngine;
  observer!: Observer;
  capability!: CapabilityMonitor;
  performance!: PerformanceMonitor;
  analyst!: LLMAnalyst;
  manual!: ManualAnalyzer;
  publisher!: GitHubPublisher;
  collector!: EventCollector;
  storageManager!: StorageManager;
  logQuery!: LogQueryService;
  llmClient!: OpenAiCompatibleClient;
  investigationRepo!: InvestigationRepository;
  investigationWorker!: InvestigationWorker;
  investigationTrigger!: InvestigationTrigger;
  v2!: EvolutionV2Service;
  plugins!: PluginRegistry;
  skills!: SkillRegistry;
  codegen: CodegenWorker | null = null;
  agentCodegen: AgentCodegen | null = null;
  selfUpdater: SelfUpdater | null = null;
  outbox: Outbox | null = null;
  githubClient: GitHubClient | null = null;
  orchestrator: EvolutionOrchestrator | null = null;
  jobs!: JobStore;
  schedules!: ScheduleStore;
  autoMerger: AutoMerger | null = null;
  autoDeployer: AutoDeployer | null = null;
  selfPatchTrigger: SelfPatchTrigger | null = null;
  private autonomyPaused = false;
  private autonomyCfg: AutonomyConfig | null = null;
  sessionsStore!: SessionStore;
  private githubTimers: Array<ReturnType<typeof setInterval>> = [];
  private githubPollMinutes = 0;
  private selfUpdateMinutes = 0;
  patchStore = new Map<string, Record<string, unknown>>();

  constructor(configPath?: string) {
    this.settings = getSettings(configPath);
    ensureDirs();
    const storagePath = process.env.EVOLUTION_DB_PATH ?? this.settings.evolution.storage.path;
    const dbPath = isAbsolute(storagePath) ? storagePath : resolve(ROOT, storagePath);
    this.db = new Database(dbPath, this.settings.evolution.storage.wal);
  }

  async start(): Promise<void> {
    this.lifecycle.transition(SystemState.STARTING);
    this.db.connect();

    const recovered = this.db.recoverStaleJobs();
    if (recovered) logger.warn({ msg: "evolution.recovered_stale_jobs", count: recovered });

    this.eventRepo = new EventRepository(this.db);
    this.errorRepo = new ErrorRepository(this.db);
    this.analysisRepo = new AnalysisRepository(this.db);
    this.taskRepo = new TaskRepository(this.db);
    this.cooldownRepo = new CooldownRepository(this.db);
    this.audit = new AuditLog(this.db);
    this.jobs = new JobStore(this.db);
    this.schedules = new ScheduleStore(this.db);
    this.rules = new RuleEngine(resolve(CONFIG_DIR, "rules.yaml"));
    const evo = this.settings.evolution;
    this.autonomyCfg = evo.autonomy;
    this.autonomyPaused = this.loadPaused(evo.autonomy.paused);
    const resumedJobs = this.jobs.resumeOnStart();
    if (resumedJobs.requeued || resumedJobs.failed) {
      logger.warn({ msg: "evolution.jobs_resumed", requeued: resumedJobs.requeued, failed: resumedJobs.failed });
    }
    const storageCfg = evo.storage;
    const maxBytes = Number(process.env.EVOLUTION_MAX_DB_BYTES ?? storageCfg.max_db_bytes);
    const usable = Math.max(1024, maxBytes - storageCfg.reserve_bytes);
    this.storageManager = new StorageManager(this.db, {
      maxBytes,
      softBytes: Number(
        process.env.EVOLUTION_SOFT_DB_BYTES ??
          storageCfg.soft_db_bytes ??
          Math.floor(maxBytes * 0.8),
      ),
      hardBytes: Number(
        process.env.EVOLUTION_HARD_DB_BYTES ??
          storageCfg.hard_db_bytes ??
          Math.floor(usable),
      ),
      reserveBytes: storageCfg.reserve_bytes,
      ordinaryRetentionDays: storageCfg.ordinary_events_retention_days,
      checkIntervalMs: storageCfg.check_interval_seconds * 1000,
      maintenanceIntervalMs: storageCfg.maintenance_interval_seconds * 1000,
    });
    this.logQuery = new LogQueryService(this.db, this.eventRepo);
    // Один ключ на весь Griha: берём DEEPSEEK_API_KEY из общего .env (тот же, что у API),
    // EVOLUTION_LLM_API_KEY — только устаревший алиас для старых конфигов.
    const llmApiKey = evo.llm.enabled ? (process.env.DEEPSEEK_API_KEY ?? process.env.EVOLUTION_LLM_API_KEY ?? "") : "";
    const llmBaseUrl = process.env.EVOLUTION_LLM_BASE_URL ?? evo.llm.base_url;
    const llmModel = process.env.EVOLUTION_LLM_MODEL ?? evo.llm.model;
    const llmTimeoutSeconds = Number(
      process.env.EVOLUTION_LLM_TIMEOUT_SECONDS ?? evo.llm.timeout_seconds,
    );
    this.llmClient = new OpenAiCompatibleClient({
      baseUrl: llmBaseUrl,
      apiKey: llmApiKey,
      model: llmModel,
      timeoutMs: Number.isFinite(llmTimeoutSeconds) ? llmTimeoutSeconds * 1000 : 120_000,
      providerKind: evo.llm.provider,
    });
    this.observer = new Observer(
      this.eventRepo,
      this.errorRepo,
      this.analysisRepo,
      this.cooldownRepo,
      {
        cooldownMinutes: evo.observer.cooldown_minutes,
        autoAnalysisEnabled: evo.llm.automatic_analysis && evo.observer.enabled,
        redactSecrets: evo.security.redact_secrets,
      },
    );
    this.capability = new CapabilityMonitor(
      this.eventRepo,
      this.taskRepo,
      this.analysisRepo,
      this.cooldownRepo,
      this.db,
      { autoAnalysis: evo.capability_monitor.enabled && evo.llm.automatic_analysis },
    );
    this.performance = new PerformanceMonitor(
      this.db,
      this.analysisRepo,
      this.cooldownRepo,
      {
        anomalyFactor: evo.performance_monitor.anomaly_threshold_factor,
        autoAnalysis: evo.performance_monitor.enabled && evo.llm.automatic_analysis,
      },
    );

    this.skills = new SkillRegistry();
    this.sessionsStore = new SessionStore(resolve(DATA_DIR, "sessions"));
    const contextBuilder = new ContextBuilder(this.eventRepo, this.errorRepo);
    const reportGen = new ReportGenerator();
    const promptGen = new PromptGenerator();
    this.analyst = new LLMAnalyst(
      this.eventRepo,
      this.errorRepo,
      this.analysisRepo,
      contextBuilder,
      reportGen,
      promptGen,
      this.audit,
      this.llmClient.configured ? this.llmClient : new StubLLMProvider(),
      this.scanSkills(),
    );
    this.manual = new ManualAnalyzer(this.db, this.analysisRepo, this.audit);
    this.investigationRepo = new InvestigationRepository(this.db);
    this.investigationTrigger = new InvestigationTrigger(this.investigationRepo, this.audit, {
      autoInvestigate: evo.triggers.auto_investigate && evo.llm.investigation_enabled && this.llmClient.configured,
      cooldownMinutes: evo.triggers.cooldown_minutes,
      maxConcurrent: evo.triggers.max_concurrent,
      maxTokens: evo.llm.token_budget.per_analysis,
      timeoutSeconds: evo.llm.timeout_seconds,
    });
    this.investigationWorker = new InvestigationWorker({
      db: this.db,
      logQuery: this.logQuery,
      eventRepo: this.eventRepo,
      analysisRepo: this.analysisRepo,
      investigationRepo: this.investigationRepo,
      audit: this.audit,
      llm: this.llmClient,
      maxIterations: evo.llm.max_iterations,
      defaultMaxTokens: evo.llm.token_budget.per_analysis,
      defaultTimeoutSeconds: evo.llm.timeout_seconds,
      pollIntervalMs: 1000,
      sessions: this.sessionsStore,
    });
    const ghToken = process.env[evo.github.token_env] ?? "";
    this.githubClient =
      evo.github.enabled && evo.github.repository && ghToken
        ? new GitHubClient({ repo: evo.github.repository, token: ghToken, apiBase: evo.github.api_base })
        : null;
    const outboxPath = isAbsolute(evo.github.outbox_path)
      ? evo.github.outbox_path
      : resolve(DATA_DIR, evo.github.outbox_path.replace(/^data\//, ""));
    this.outbox = new Outbox(outboxPath);
    this.publisher = new GitHubPublisher(this.db, this.audit, {
      enabled: evo.github.enabled,
      branchPrefix: evo.github.branch_prefix,
      repository: evo.github.repository,
      localMirror: resolve(DATA_DIR, "github_mirror"),
      client: this.githubClient ?? undefined,
      outbox: this.outbox,
      baseBranch: evo.github.base_branch,
    });
    this.v2 = new EvolutionV2Service({
      db: this.db,
      audit: this.audit,
      storageManager: this.storageManager,
      ...(this.llmClient.configured ? { llm: this.llmClient } : {}),
      repoRoot: resolve(ROOT, "../.."),
      artifactsRoot: resolve(DATA_DIR, "artifacts"),
      worktreeRoot: resolve(DATA_DIR, "worktrees"),
      autonomyLevel: (() => {
        const raw = (process.env.EVOLUTION_AUTONOMY_LEVEL ?? "").toUpperCase();
        return raw === "A0" || raw === "A1" || raw === "A2" || raw === "A3" || raw === "A4" || raw === "A5" || raw === "A6"
          ? raw
          : evo.autonomy.max_level;
      })(),
      allowMainActions: evo.autonomy.allow_main_merge || evo.autonomy.allow_deploy,
      allowSelfPatch: evo.autonomy.allow_self_patch,
      modelProfile: evo.llm.model,
    });
    this.v2.modules.seedDefaults(this.v2.codeTools.snapshot().data?.base_commit ?? "unknown");

    if (evo.development.code_generation) {
      this.agentCodegen = new AgentCodegen({
        llm: this.llmClient.configured ? this.llmClient : new StubLLMProvider(),
        worktree: new WorktreeSandbox({
          repoRoot: resolve(ROOT, "../.."),
          worktreesDir: resolve(DATA_DIR, "worktrees"),
          testCmd: ["npm", ["test", "-w", "@griha/evolution"]],
          linkNodeModules: resolve(ROOT, "../../node_modules"),
        }),
        publisher: this.publisher,
        sessions: this.sessionsStore,
        skills: this.skills,
        remotePublish: this.githubClient !== null,
        promptPath: resolve(ROOT, "prompts/codegen.md"),
        llmConfigured: () => this.llmClient.configured,
      });
      this.codegen = new CodegenWorker({
        llm: this.llmClient.configured ? this.llmClient : new StubLLMProvider(),
        planner: new PatchPlanner(),
        sandbox: new SandboxRunner({ workdir: resolve(DATA_DIR, "sandbox") }),
        publisher: this.publisher,
        promptPath: resolve(ROOT, "prompts/codegen.md"),
        llmConfigured: () => this.llmClient.configured,
      });
    }
    const su = evo.github.self_update;
    this.selfUpdater = su.enabled
      ? new SelfUpdater({
          repoRoot: resolve(ROOT, "../.."),
          baseBranch: evo.github.base_branch,
          worktreesDir: resolve(DATA_DIR, "self-update"),
          install: su.install ? ["npm", ["ci", "--no-audit", "--no-fund"]] : undefined,
          test: ["npm", ["test", "-w", "@griha/evolution"]],
          restart: async () => {
            await new Promise<void>((resolveRestart, rejectRestart) => {
              execFile("systemctl", ["--user", "restart", "grisha-evolution"], (err) => {
                if (err) {
                  logger.warn({ msg: "self_update.restart_failed", error: String(err).slice(0, 200) });
                  rejectRestart(new Error(`systemctl_restart_failed: ${String(err).slice(0, 160)}`));
                } else {
                  resolveRestart();
                }
              });
            });
          },
          audit: this.audit,
        })
      : null;

    this.autoMerger = this.githubClient
      ? new AutoMerger({
          client: this.githubClient,
          policy: this.v2.policy,
          autonomy: evo.autonomy,
          audit: this.audit,
          jobs: this.jobs,
          isPaused: () => this.autonomyPaused,
        })
      : null;
    this.autoDeployer = this.githubClient && this.selfUpdater && this.autoMerger
      ? new AutoDeployer({
          updater: this.selfUpdater,
          merger: this.autoMerger,
          client: this.githubClient,
          autonomy: evo.autonomy,
          audit: this.audit,
          archiveState: async (sinceSha) => {
            const res = this.orchestrator ? await this.orchestrator.archiveState({ sinceSha, label: "auto-deploy" }) : { branch: "", pushed: false };
            return { prUrl: res.prUrl };
          },
          isPaused: () => this.autonomyPaused,
        })
      : null;
    this.selfPatchTrigger = this.agentCodegen
      ? new SelfPatchTrigger({
          findings: this.v2.findings.findings,
          propose: async (input) => {
            const rec = await this.proposePatchAgent({ ...input, context: "self_patch" });
            return { request: { id: String(rec.id), status: String(rec.status) } };
          },
          jobs: this.jobs,
          audit: this.audit,
          autonomy: evo.autonomy,
          isPaused: () => this.autonomyPaused,
          policy: this.v2.policy,
          targetPaths: evo.autonomy.auto_merge_paths,
        })
      : null;
    this.orchestrator = new EvolutionOrchestrator({
      reader: this.githubClient
        ? new GitHubReader(this.githubClient, {
            label: evo.github.issues_label,
            seenFile: resolve(DATA_DIR, "github_seen_issues.json"),
          })
        : undefined,
      propose: this.agentCodegen
        ? async (input) => {
            const rec = await this.proposePatchAgent({
              findingId: input.findingId,
              title: input.title,
              spec: input.spec,
              targetPaths: input.targetPaths,
              acceptanceTest: input.acceptanceTest,
              context: input.url,
            });
            return {
              request: { id: String(rec.id), status: String(rec.status), branch: rec.branch as string | undefined },
              ok: Boolean(rec.ok),
              reason: rec.reason as string | undefined,
            };
          }
        : undefined,
      archive: this.githubClient
        ? new StateArchive({
            repoRoot: resolve(ROOT, "../.."),
            sessionsDir: resolve(DATA_DIR, "sessions"),
            reportsDir: resolve(DATA_DIR, "reports"),
          })
        : undefined,
      client: this.githubClient ?? undefined,
      baseBranch: evo.github.base_branch,
      audit: this.audit,
      ...(this.autoMerger && this.autoDeployer ? { autonomy: { merger: this.autoMerger, deployer: this.autoDeployer } } : {}),
    });
    this.githubPollMinutes = evo.github.poll_interval_minutes;
    this.selfUpdateMinutes = su.enabled ? su.check_interval_minutes : 0;

    this.bus.subscribe((e) => this.observer.handle(e));
    this.bus.subscribe((e) => this.investigationTrigger.handle(e));
    this.bus.subscribe((e) => this.capability.handle(e));
    this.bus.subscribe((e) => this.performance.handle(e));

    // Plugin layer (core API v1): config/plugins.yaml, failures isolated from core.
    this.plugins = new PluginRegistry({
      root: ROOT,
      emit: (event) => void this.ingest(event),
      audit: (action, details) => this.audit.record(action, { details: details ?? {} }),
      // W5: core ports for plugins
      ports: {
        findings: { list: (filter) => this.v2.findings.findings.list(filter) as unknown as Array<Record<string, unknown>> },
        sessions: {
          create: (title) => ({ session_id: this.sessionsStore.create({ label: title }).id }),
          append: (sessionId, entry) => this.sessionsStore.append(sessionId, entry as never),
        },
        skills: { catalog: () => this.skills.catalog(), loadSkill: (name) => this.skills.loadSkill(name) },
        llm: {
          complete: async (prompt) => {
            const res = await this.llmClient.chat({ messages: [{ role: "user", content: prompt }] } as never);
            return { text: res.text, tokensUsed: res.tokensIn + res.tokensOut };
          },
        },
        pr: {
          propose: async (input) => {
            const rec = await this.proposePatchAgent(input as unknown as CodegenInput);
            return { patchId: String(rec.id) };
          },
        },
      },
    });
    await this.plugins.loadFromConfig(resolve(CONFIG_DIR, "plugins.yaml"));
    this.bus.subscribe((e) => this.plugins.dispatch(e));

    this.collector = new EventCollector({
      onEvent: (e) => this.bus.publish(e),
      maxQueueSize: evo.queue.max_size,
    });
    await this.collector.start();
    this.v2.start();

    this.stopFlag = false;
    this.scheduleAnalysisLoop();
    if (evo.llm.enabled && evo.llm.investigation_enabled) {
      if (this.llmClient.configured) this.investigationWorker.start();
      else logger.warn({ msg: "investigation.worker_disabled", reason: "llm_not_configured" });
    }
    this.startGithubTimers();
    this.startScheduleTimer();
    void this.drainQueued().catch((err) => logger.warn({ msg: "jobs.drain_failed", error: String(err).slice(0, 200) }));
    try {
      this.storageManager.maintain();
    } catch (err) {
      logger.error({ msg: "storage.startup_maintenance_error", error: String(err) });
    }
    this.storageTimer = setInterval(() => {
      try {
        this.storageManager.maintain();
      } catch (err) {
        logger.error({ msg: "storage.maintenance_error", error: String(err) });
      }
    }, storageCfg.check_interval_seconds * 1000);
    this.retentionTimer = setInterval(() => {
      try {
        this.storageManager.applyAgeRetention((days) => this.eventRepo.deleteOlderThan(days));
        this.storageManager.maintain();
      } catch (err) {
        logger.error({ msg: "retention.error", error: String(err) });
      }
    }, Math.max(3600_000, storageCfg.maintenance_interval_seconds * 1000));

    this.lifecycle.transition(SystemState.RUNNING);
    this.lifecycle.transition(SystemState.OBSERVING);
    this.audit.record("system_started", { details: { mode: evo.mode } });
    logger.info({ msg: "evolution.started", version: "1.0.0" });
  }

  async stop(): Promise<void> {
    this.lifecycle.transition(SystemState.STOPPED);
    this.stopFlag = true;
    clearTimeout(this.analysisTimer ?? undefined);
    clearInterval(this.retentionTimer ?? undefined);
    clearInterval(this.storageTimer ?? undefined);
    this.v2?.stop();
    for (const t of this.githubTimers) clearInterval(t);
    this.githubTimers = [];
    await this.investigationWorker?.stop();
    await this.collector.stop();
    this.audit.record("system_stopped");
    this.db.close();
    logger.info({ msg: "evolution.stopped" });
  }

  private scheduleAnalysisLoop(): void {
    const tick = async () => {
      if (this.stopFlag) return;
      try {
        if (this.lifecycle.state === SystemState.PAUSED) {
          this.analysisTimer = setTimeout(tick, 2000);
          return;
        }
        const used = this.analysisRepo.getDailyTokenUsage();
        const daily = this.settings.evolution.llm.token_budget.daily;
        if (!this.rules.withinTokenBudget(used, daily)) {
          logger.warn({ msg: "analysis.budget_exhausted", used, daily });
          this.analysisTimer = setTimeout(tick, 30_000);
          return;
        }
        const job = this.analysisRepo.claimNext();
        if (!job) {
          this.analysisTimer = setTimeout(tick, 1500);
          return;
        }
        this.lifecycle.transition(SystemState.ANALYZING);
        const result = await this.analyst.runJob(job);
        if (result?.report_id) {
          const report = this.analysisRepo.getReport(String(result.report_id));
          if (report) {
            this.lifecycle.transition(SystemState.PUBLISHING);
            this.publisher.publishReport({
              reportId: String(result.report_id),
              title: String(report.title || result.title || "report"),
              fullReport: String(report.full_report || ""),
              prompt: String(report.prompt || ""),
              commitSha: (report.commit_sha as string) ?? null,
              issueSlug: String(result.report_id),
            });
          }
        }
        this.lifecycle.transition(SystemState.OBSERVING);
      } catch (err) {
        logger.error({ msg: "analysis_loop.error", error: String(err) });
        this.lifecycle.transition(SystemState.DEGRADED);
      }
      if (!this.stopFlag) this.analysisTimer = setTimeout(tick, 500);
    };
    this.analysisTimer = setTimeout(tick, 500);
  }

  async status(): Promise<Record<string, unknown>> {
    const summary = this.manual.summary(24);
    const used = this.analysisRepo.getDailyTokenUsage();
    return {
      state: this.lifecycle.state,
      collector: this.collector.stats,
      observer: this.observer.stats,
      capability: this.capability.stats,
      performance: this.performance.stats,
      github_publisher: this.publisher.stats,
      plugins: this.plugins?.stats() ?? [],
      skills: this.skills?.list().map((sk) => sk.name) ?? [],
      codegen: { enabled: this.codegen !== null, agent: this.agentCodegen !== null },
      github: {
        client: this.githubClient !== null,
        outbox: this.outbox?.list().length ?? 0,
        self_update: this.selfUpdater !== null,
        issue_poll: this.githubPollMinutes > 0 && this.githubClient !== null,
      },
      last_24h: summary,
      events_total: this.eventRepo.count(),
      storage: this.storageManager.getStatus(),
      investigation_worker: {
        llm_configured: this.llmClient.configured,
        model: process.env.EVOLUTION_LLM_MODEL ?? this.settings.evolution.llm.model,
      },
      token_budget: {
        used_today: used,
        daily_limit: this.settings.evolution.llm.token_budget.daily,
      },
      v2: this.v2 ? { health: this.v2.health(), metrics: this.v2.metrics() } : null,
    };
  }

  /** Phase 4 entry point: propose → build → test → PR (never merge). */
  async proposePatch(input: CodegenInput): Promise<CodegenOutcome> {
    if (!this.codegen) {
      throw new Error("codegen_disabled: set development.code_generation=true");
    }
    const out = await this.codegen.propose(input);
    this.patchStore.set(out.request.id, { ...out.request, reason: out.reason ?? null });
    return out;
  }

  /** Phase C — agent loop codegen in a git worktree (used by /api/v1/patches/agent). */
  async proposePatchAgent(input: CodegenInput): Promise<Record<string, unknown>> {
    if (!this.agentCodegen) throw new Error("codegen_disabled: set development.code_generation=true");
    const job = this.jobs ? this.jobs.enqueue("patch", { findingId: input.findingId, title: input.title }) : null;
    let out;
    try {
      out = await this.agentCodegen.propose(input);
    } catch (err) {
      if (job) this.jobs.fail(job.job_id, err instanceof Error ? err.message : String(err), true);
      throw err;
    }
    if (job) {
      this.jobs.setPayload(job.job_id, { tokensUsed: typeof out.tokens === "number" ? out.tokens : 0 });
      this.jobs.complete(job.job_id);
    }
    const rec = {
      ...out.request,
      ok: out.ok,
      files: out.files,
      reason: out.reason ?? null,
      steps: out.steps.length,
      tokens: out.tokens,
      session_id: out.sessionId ?? null,
      pr_number: out.pr?.number ?? null,
    };
    this.patchStore.set(out.request.id, rec);
    // W3-6: autonomy gate runs in the background — never blocks the API response
    if (out.ok && out.request.status === "ready_for_review" && out.pr?.number) {
      void this.finalizePatchAgent(rec, input).catch((err) => logger.warn({ msg: "autopilot.finalize_failed", error: String(err).slice(0, 200) }));
    }
    return rec;
  }

  /** W3-6: merge + deploy after a patch reached ready_for_review. */
  private async finalizePatchAgent(rec: Record<string, unknown>, input: CodegenInput): Promise<void> {
    if (!this.orchestrator || !this.autoMerger || !this.autoDeployer) return;
    const prNumber = typeof rec.pr_number === "number" ? rec.pr_number : null;
    const branch = typeof rec.branch === "string" ? rec.branch : "";
    if (!prNumber || !branch) return;
    const files = Array.isArray(rec.files) ? (rec.files as string[]) : [];
    const revertBase: Record<string, string | null> = {};
    for (const f of files) {
      try {
        revertBase[f] = execFileSyncSafe("git", ["show", `${this.settings.evolution.github.base_branch}:${f}`], resolve(ROOT, "../.."));
      } catch {
        revertBase[f] = null;
      }
    }
    const result = await this.orchestrator.finalizePatch({
      patchId: String(rec.id),
      prNumber,
      branch,
      title: String(rec.title ?? input.title),
      files,
      linesChanged: typeof rec.linesChanged === "number" ? rec.linesChanged : 0,
      testsPassed: Boolean(rec.ok),
      tokensUsed: typeof rec.tokens === "number" ? rec.tokens : 0,
      findingId: input.findingId ?? null,
      revertBase,
    });
    if (result.merge.merged) {
      this.patchStore.set(String(rec.id), { ...rec, status: "merged", merge_sha: result.merge.mergeSha ?? null, deploy: result.deploy ?? null });
    }
  }

  /** W3-7: kill-switch + live autonomy status. */
  autonomyStatus(): Record<string, unknown> {
    const cfg = this.autonomyCfg;
    return {
      ok: true,
      paused: this.autonomyPaused,
      max_level: cfg?.max_level ?? "A1",
      allow_main_merge: cfg?.allow_main_merge ?? false,
      allow_deploy: cfg?.allow_deploy ?? false,
      merges_today: this.jobs ? this.jobs.todayCount("auto_merge") : 0,
      max_merges_per_day: cfg?.max_merges_per_day ?? 0,
      max_tokens_per_day: cfg?.max_tokens_per_day ?? 0,
    };
  }

  /** Kill-switch survives restarts: the DB value wins over the config default. */
  private loadPaused(fallback: boolean): boolean {
    try {
      const row = this.db.get<{ value: string }>("SELECT value FROM evolution_state WHERE key = 'autonomy_paused'");
      if (row) return row.value === "1";
    } catch {
      // table may be absent on a fresh/old DB — fall back to config
    }
    return fallback;
  }

  setAutonomyPaused(paused: boolean): void {
    this.autonomyPaused = paused;
    try {
      this.db.execute(
        "INSERT INTO evolution_state (key, value) VALUES ('autonomy_paused', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [paused ? "1" : "0"],
      );
    } catch (err) {
      logger.warn({ msg: "autonomy.pause_persist_failed", error: String(err).slice(0, 200) });
    }
    this.audit.record("autonomy.paused", { actor: "owner", success: true, details: { paused } });
  }

  listPatches(): Record<string, unknown>[] {
    return [...this.patchStore.values()];
  }

  getPatch(id: string): Record<string, unknown> | null {
    return this.patchStore.get(id) ?? null;
  }

  /** Phase G — apply the merged remote commit if tests are green; then archive state. */
  async selfUpdateNow(): Promise<{ ok: boolean; reason?: string; toSha?: string; state_pr?: string | null }> {
    if (!this.selfUpdater) return { ok: false, reason: "self_update_not_configured" };
    try {
      const r = await this.selfUpdater.apply();
      let statePr: string | null = null;
      if (r.ok && r.reason !== "noop" && this.orchestrator) {
        const res = await this.orchestrator.archiveState({ sinceSha: r.fromSha, label: "self-update" });
        statePr = res.prUrl ?? null;
      }
      return { ok: r.ok, reason: r.reason, toSha: r.toSha, state_pr: statePr };
    } catch (err) {
      return { ok: false, reason: String(err).slice(0, 200) };
    }
  }

  /** Phase E — drain outbox of failed GitHub pushes (branch → commit → PR). */
  async githubSync(): Promise<{ ok: boolean; sent: number; failed: number }> {
    if (!this.outbox || !this.orchestrator) return { ok: false, sent: 0, failed: 0 };
    const res = await this.orchestrator.drainOutbox(this.outbox);
    return { ok: res.failed === 0, sent: res.sent, failed: res.failed };
  }

  /** Wave K — poll GitHub issues and start patches. */
  async pollGithubIssues(): Promise<{ started: Array<{ issue: number; patchId: string; status: string }>; failed: Array<{ issue: number; error: string }> }> {
    if (!this.orchestrator) return { started: [], failed: [] };
    return this.orchestrator.pollIssues();
  }

  /** Wave K — build + push the state archive now. */
  async archiveStateNow(opts: { sinceSha?: string; label?: string } = {}): Promise<{ branch: string; pushed: boolean; prUrl?: string }> {
    if (!this.orchestrator) return { branch: "", pushed: false };
    return this.orchestrator.archiveState(opts);
  }

  /** W4-2: re-drive queued jobs left over from the previous run. */
  async drainQueued(): Promise<{ autoPatch: number; outbox: number; autoMerge: number }> {
    const queuedPatches = this.jobs.listByStatus("auto_patch", "queued");
    for (const job of queuedPatches) this.jobs.fail(job.job_id, "requeued_after_restart", false);
    if (queuedPatches.length && this.selfPatchTrigger) {
      void this.selfPatchTrigger.runOnce().catch((err) =>
        logger.warn({ msg: "jobs.drain_auto_patch_failed", error: String(err).slice(0, 200) }),
      );
    }
    // an interrupted merge is never replayed automatically — leaves a trace for a human
    const queuedMerges = this.jobs.listByStatus("auto_merge", "queued");
    for (const job of queuedMerges) this.jobs.fail(job.job_id, "interrupted_merge_requires_review", false);
    // codegen runs cannot be resumed — their findings are re-proposed by the trigger above
    for (const job of this.jobs.listByStatus("patch", "queued")) this.jobs.fail(job.job_id, "interrupted_by_restart", false);
    let outbox = 0;
    if (this.outbox && this.orchestrator && this.githubClient) {
      try {
        outbox = (await this.githubSync()).sent;
      } catch (err) {
        logger.warn({ msg: "jobs.drain_outbox_failed", error: String(err).slice(0, 200) });
      }
    }
    return { autoPatch: queuedPatches.length, outbox, autoMerge: queuedMerges.length };
  }

  /** W9-2/W9-3: runs due schedules (daily backup + job kinds) every 30s. */
  private startScheduleTimer(): void {
    for (const [name, minutes] of [
      ["backup", 24 * 60],
      ["poll", this.githubPollMinutes || 30],
      ["self_update", this.selfUpdateMinutes || 30],
      ["self_patch", this.autonomyCfg?.self_patch_interval_minutes || 60],
    ] as Array<[string, number]>) {
      this.schedules.upsert(name, minutes);
    }
    this.githubTimers.push(
      setInterval(() => {
        void this.runDueSchedules().catch((err) => logger.warn({ msg: "schedules.failed", error: String(err).slice(0, 200) }));
      }, 30_000),
    );
  }

  private async runDueSchedules(): Promise<void> {
    for (const due of this.schedules.due()) {
      const job = this.jobs.enqueue("state_archive", { schedule: due.name });
      try {
        if (due.name === "backup") {
          const out = resolve(DATA_DIR, "backups");
          backupDatabase(this.db, out);
          pruneBackups(out, 7);
        } else if (due.name === "poll") {
          await this.pollGithubIssues();
        } else if (due.name === "self_update") {
          await this.selfUpdateNow();
        } else if (due.name === "self_patch") {
          await this.selfPatchTrigger?.runOnce();
        }
        this.jobs.complete(job.job_id);
      } catch (err) {
        this.jobs.fail(job.job_id, err instanceof Error ? err.message : String(err), false);
      }
      this.schedules.markRun(due.name);
    }
  }

  private startGithubTimers(): void {
    if (this.githubPollMinutes > 0 && this.githubClient && this.agentCodegen) {
      const ms = Math.max(1, this.githubPollMinutes) * 60_000;
      this.githubTimers.push(
        setInterval(() => {
          void this.pollGithubIssues().catch((err) => logger.warn({ msg: "github.poll_failed", error: String(err).slice(0, 200) }));
        }, ms),
      );
    }
    if (this.selfPatchTrigger && this.autonomyCfg && this.autonomyCfg.self_patch_interval_minutes > 0) {
      const ms = Math.max(1, this.autonomyCfg.self_patch_interval_minutes) * 60_000;
      this.githubTimers.push(
        setInterval(() => {
          void this.selfPatchTrigger?.runOnce().catch((err) => logger.warn({ msg: "autopilot.self_patch_failed", error: String(err).slice(0, 200) }));
        }, ms),
      );
    }
    if (this.selfUpdateMinutes > 0 && this.selfUpdater) {
      const ms = Math.max(1, this.selfUpdateMinutes) * 60_000;
      this.githubTimers.push(
        setInterval(() => {
          void this.selfUpdateNow().catch((err) => logger.warn({ msg: "self_update.failed", error: String(err).slice(0, 200) }));
        }, ms),
      );
    }
  }

  /** W6-1/W8-3: scan skills from the repo + apply config/trust.yaml. */
  private scanSkills(): ReturnType<SkillRegistry["scan"]> {
    const result = this.skills.scan([resolve(ROOT, "skills"), resolve(ROOT, "../../packages/skills/skills")]);
    const trusted = loadTrustedDirs(resolve(CONFIG_DIR, "trust.yaml"), resolve(ROOT, "../.."));
    if (trusted.length) this.skills.applyTrust(trusted);
    return result;
  }

  canAcceptIngest(): boolean {
    return this.storageManager?.canAccept() ?? true;
  }

  ingest(raw: Record<string, unknown>): boolean {
    if (!this.lifecycle.isActive && this.lifecycle.state !== SystemState.PAUSED) return false;
    if (!this.canAcceptIngest()) return false;
    return this.collector.ingest(raw);
  }
}

async function runDemo(app: EvolutionApp): Promise<void> {
  const samples: Record<string, unknown>[] = [
    {
      event_type: "operation_error",
      severity: "ERROR",
      source: "grisha_core",
      module: "report_generator",
      operation: "create_report",
      task_id: "task_demo_001",
      trace_id: "trace_demo_001",
      main_commit: "abc123def",
      error_type: "FileGenerationError",
      error_message: "Failed to generate report: PermissionDenied api_key=sk-secret123456789012345",
      duration_ms: 2400,
    },
    {
      event_type: "task_unfulfilled",
      severity: "WARNING",
      source: "grisha_core",
      module: "task_executor",
      task_id: "task_demo_002",
      trace_id: "trace_demo_002",
      main_commit: "abc123def",
      metadata: {
        status: "failed",
        reason_category: "missing_capability",
        user_request: "Сделай PDF-отчёт",
        grisha_explanation: "Отсутствует функция генерации PDF",
        missing_capability: "pdf_generation",
      },
    },
    {
      event_type: "task_unfulfilled",
      severity: "WARNING",
      source: "grisha_core",
      module: "task_executor",
      task_id: "task_demo_002b",
      metadata: {
        status: "failed",
        reason_category: "missing_capability",
        missing_capability: "pdf_generation",
      },
    },
    {
      event_type: "performance_metric",
      severity: "INFO",
      source: "grisha_core",
      module: "model_router",
      operation: "complete",
      task_id: "task_demo_003",
      metadata: { metric_name: "model_router.complete.duration_ms", metric_value: 1200 },
    },
    {
      event_type: "task_unfulfilled",
      severity: "INFO",
      source: "grisha_core",
      module: "task_executor",
      task_id: "task_demo_policy",
      metadata: {
        status: "blocked",
        reason_category: "policy_restriction",
        user_request: "do something restricted",
      },
    },
  ];

  for (const s of samples) {
    const ok = app.ingest(s);
    logger.info({ msg: "demo.ingested", ok, type: s.event_type });
  }
  await sleep(4000);
  const st = await app.status();
  console.log("\n=== Evolution status ===");
  console.log(JSON.stringify(st, null, 2));
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const demo = args.includes("--demo");
  const statusOnly = args.includes("--status");

  const app = new EvolutionApp();
  await app.start();

  if (demo) {
    await runDemo(app);
    await app.stop();
    return;
  }

  if (statusOnly) {
    console.log(JSON.stringify(await app.status(), null, 2));
    await app.stop();
    return;
  }

  const httpConfig = getHttpConfig();
  assertHttpConfig(httpConfig);
  const apiServer = new EvolutionApiServer(app, httpConfig);
  await apiServer.start();

  const shutdown = async () => {
    await apiServer.stop();
    await app.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  logger.info({
    msg: "evolution.ready",
    host: httpConfig.host,
    port: httpConfig.port,
    hint: "HTTP API started. Ctrl+C to stop.",
  });
  // keep process alive
  await new Promise(() => {});
}

const isDirect =
  process.argv[1] &&
  (process.argv[1].endsWith("main.ts") || process.argv[1].endsWith("main.js"));

if (isDirect) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
