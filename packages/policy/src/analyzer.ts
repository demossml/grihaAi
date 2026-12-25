import { tokenizeShell, type TokenizeResult } from "./tokenize.js";
import { strictestDecision, type ExecDecision } from "./types.js";

export interface SecurityFinding {
  id: string;
  title: string;
  severity: "low" | "medium" | "high" | "critical";
  weight: number;
  decision: ExecDecision;
  reason: string;
}

export interface CommandAnalysis {
  risk: number;
  decision: ExecDecision;
  findings: SecurityFinding[];
  tokenized: TokenizeResult;
}

const DOWNLOADERS = new Set(["curl", "wget", "fetch", "http"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "powershell", "pwsh", "cmd"]);
const SYSTEM_ROOTS = new Set(["/", "/etc", "/usr", "/bin", "/sbin", "/var", "/System", "/Library", "C:\\Windows"]);

function basename(token: string): string {
  const normalized = token.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return (idx >= 0 ? normalized.slice(idx + 1) : normalized).toLowerCase();
}

function isDangerousTarget(token: string): boolean {
  if (!token) return false;
  if (token === "~" || token === "~/" || token === "$HOME" || token === "${HOME}") return true;
  if (token.startsWith("/") || /^[A-Za-z]:[\\/]/.test(token)) {
    const normalized = token.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
    if (normalized === "/" || normalized === "/home" || normalized === "/users" || normalized === "/etc" || normalized === "/usr" || normalized === "/var" || normalized === "/bin" || normalized === "/sbin") return true;
    if (SYSTEM_ROOTS.has(normalized)) return true;
    if (/^\/+(etc|usr|bin|sbin|var|boot|dev)\//.test(normalized)) return true;
  }
  return false;
}

function addFinding(findings: SecurityFinding[], finding: SecurityFinding): void {
  if (!findings.some((item) => item.id === finding.id)) findings.push(finding);
}

function analyzeSingleCommandTokens(tokens: string[]): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const command = tokens.map((token) => token.toLowerCase());
  const exe = command[0] ? basename(command[0]) : "";
  const hasFlag = (...flags: string[]): boolean => command.some((token) => flags.some((flag) => token === flag || token.startsWith(`${flag}=`) || token.startsWith(flag)));
  const hasDownloader = command.some((token) => DOWNLOADERS.has(basename(token)));
  const hasShell = command.some((token) => SHELLS.has(basename(token)));
  const hasPipe = false;

  if (exe === "rm") {
    const recursive = hasFlag("-r", "-R", "--recursive", "-rf", "-fr");
    const force = hasFlag("-f", "--force", "-rf", "-fr");
    const targets = command.slice(1).filter((token) => !token.startsWith("-"));
    if (recursive && targets.some(isDangerousTarget)) {
      addFinding(findings, {
        id: "destructive.rm",
        title: "Recursive rm against system/home root",
        severity: "critical",
        weight: 0.98,
        decision: "forbidden",
        reason: "destructive filesystem command targets a root or system path",
      });
    } else if (recursive && force) {
      addFinding(findings, {
        id: "destructive.rm_force",
        title: "Recursive force delete",
        severity: "high",
        weight: 0.7,
        decision: "prompt",
        reason: "recursive force deletion requires confirmation",
      });
    }
  }
  if (exe === "dd" && command.some((token) => /^of=\/dev\//.test(token))) {
    addFinding(findings, {
      id: "destructive.dd",
      title: "Raw write to block device",
      severity: "critical",
      weight: 0.98,
      decision: "forbidden",
      reason: "dd writes directly to a device",
    });
  }
  if (exe.startsWith("mkfs") || exe === "shred" || exe === "wipefs") {
    addFinding(findings, {
      id: "destructive.disk",
      title: "Disk destruction command",
      severity: "critical",
      weight: 0.95,
      decision: "forbidden",
      reason: `${exe} can destroy disk data`,
    });
  }
  if (exe === "sudo" || exe === "su" || exe === "doas") {
    addFinding(findings, {
      id: "privilege.escalation",
      title: "Privilege escalation",
      severity: "high",
      weight: 0.75,
      decision: "prompt",
      reason: "privilege escalation requires explicit confirmation",
    });
  }
  if (exe === "eval" || exe === "exec" || (hasShell && command.some((token) => token === "-c"))) {
    addFinding(findings, {
      id: "exec.dynamic",
      title: "Dynamic shell evaluation",
      severity: "high",
      weight: 0.65,
      decision: "prompt",
      reason: "dynamic shell execution is hard to audit",
    });
  }
  if (exe === "curl" || exe === "wget") {
    const output = command.some((token) => token === "-o" || token === "-O" || token === "--output");
    if (output) {
      addFinding(findings, {
        id: "network.download",
        title: "Network download to file",
        severity: "medium",
        weight: 0.35,
        decision: "allow",
        reason: "downloaded file must not be executed without review",
      });
    }
    if (command.some((token) => /^(-d|--data|--data-raw|--data-binary|--upload-file)$/.test(token))) {
      addFinding(findings, {
        id: "network.exfil_risk",
        title: "Outbound request with payload",
        severity: "medium",
        weight: 0.4,
        decision: "prompt",
        reason: "sending data to a remote endpoint may exfiltrate secrets",
      });
    }
  }
  if (hasDownloader && hasPipe && hasShell) {
    addFinding(findings, {
      id: "rails.fetch_to_exec",
      title: "Download piped directly into a shell",
      severity: "critical",
      weight: 0.97,
      decision: "forbidden",
      reason: "remote content is executed immediately without integrity review",
    });
  }
  if (exe === "chmod" && command.some((token) => token === "777" || token === "0777")) {
    addFinding(findings, {
      id: "permission.world_writable",
      title: "World-writable permissions",
      severity: "high",
      weight: 0.6,
      decision: "prompt",
      reason: "chmod 777 weakens filesystem permissions",
    });
  }
  if (exe === "git" && command[1] === "push" && command.some((token) => token === "--force" || token === "-f")) {
    addFinding(findings, {
      id: "git.force_push",
      title: "Force push",
      severity: "medium",
      weight: 0.4,
      decision: "prompt",
      reason: "force push can overwrite remote history",
    });
  }
  if (exe === "npm" || exe === "npx" || exe === "pip" || exe === "pip3" || exe === "uv") {
    const install = command.some((token) => ["install", "i", "add", "exec", "dlx", "run"].includes(token));
    if (install) {
      addFinding(findings, {
        id: "supply_chain.install",
        title: "Package execution/installation",
        severity: "medium",
        weight: 0.35,
        decision: "prompt",
        reason: "package installs should pass OSV/advisory checks and confirmation",
      });
    }
  }
  if (exe === "powershell" || exe === "pwsh") {
    if (command.some((token) => /-(enc|encodedcommand|e)$/.test(token))) {
      addFinding(findings, {
        id: "exec.encoded_powershell",
        title: "Encoded PowerShell command",
        severity: "high",
        weight: 0.7,
        decision: "prompt",
        reason: "encoded command obscures intent",
      });
    }
  }
  if (exe === "nc" || exe === "ncat" || exe === "socat" || exe === "telnet") {
    addFinding(findings, {
      id: "network.raw_socket",
      title: "Raw network socket utility",
      severity: "high",
      weight: 0.6,
      decision: "prompt",
      reason: "raw sockets can bypass normal network controls",
    });
  }
  return findings;
}

function unwrapSegment(segment: string[]): string[] {
  let effective = segment;
  while (effective.length > 0) {
    const head = basename(effective[0] ?? "");
    if (head === "env") {
      let index = 1;
      while (index < effective.length) {
        const token = effective[index] ?? "";
        if (token.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
          index += 1;
          continue;
        }
        break;
      }
      effective = effective.slice(index);
      continue;
    }
    if (head === "command" || head === "nohup" || head === "exec") {
      let index = 1;
      while (index < effective.length && (effective[index] ?? "").startsWith("-")) index += 1;
      effective = effective.slice(index);
      continue;
    }
    break;
  }
  return effective;
}

function analyzeCommandTokens(tokens: string[], commands: string[][], operators: string[]): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const segments = commands.length > 0 ? commands : (tokens.length > 0 ? [tokens] : []);
  for (const segment of segments) {
    const effective = unwrapSegment(segment);
    if (effective.length === 0) continue;
    for (const finding of analyzeSingleCommandTokens(effective)) addFinding(findings, finding);
    const shell = basename(effective[0] ?? "");
    if (SHELLS.has(shell)) {
      const flagIndex = effective.findIndex((token) => token === "-c" || token === "/c");
      const nested = flagIndex >= 0 ? effective[flagIndex + 1] : undefined;
      if (nested) for (const finding of analyzeShellCommand(nested).findings) addFinding(findings, finding);
    }
  }
  const hasPipe = operators.includes("|");
  const hasChain = operators.some((operator) => operator === ";" || operator === "&&" || operator === "||");
  const executableNames = segments.map((segment) => basename(unwrapSegment(segment)[0] ?? ""));
  const hasDownloader = executableNames.some((name) => DOWNLOADERS.has(name));
  const hasShell = executableNames.some((name) => SHELLS.has(name));
  if (hasDownloader && hasPipe && hasShell) {
    addFinding(findings, {
      id: "rails.fetch_to_exec",
      title: "Download piped directly into a shell",
      severity: "critical",
      weight: 0.97,
      decision: "forbidden",
      reason: "remote content is executed immediately without integrity review",
    });
  } else if (hasDownloader && hasChain && hasShell) {
    addFinding(findings, {
      id: "rails.fetch_to_exec_chain",
      title: "Download followed by shell execution in one command chain",
      severity: "critical",
      weight: 0.96,
      decision: "forbidden",
      reason: "downloaded content is executed in the same command chain",
    });
  }
  return findings;
}

export function analyzeArgvTokens(argv: string[]): CommandAnalysis {
  const effective = unwrapSegment(argv);
  const findings = analyzeSingleCommandTokens(effective);
  if (effective.length === 0) {
    findings.push({
      id: "parser.empty",
      title: "Empty command",
      severity: "low",
      weight: 0.05,
      decision: "allow",
      reason: "no executable command found",
    });
  }
  let survivable = 1;
  for (const finding of findings) survivable *= 1 - Math.max(0, Math.min(0.999, finding.weight));
  const risk = Math.min(1, Math.max(0, 1 - survivable));
  const decision = strictestDecision(...findings.map((finding) => finding.decision));
  return {
    risk: Math.round(risk * 1000) / 1000,
    decision,
    findings,
    tokenized: { tokens: [...argv], commands: [{ tokens: [...argv], raw: argv.join(" ") }], operators: [], ambiguous: false },
  };
}

export function analyzeShellCommand(input: string): CommandAnalysis {
  const tokenized = tokenizeShell(input);
  const findings = analyzeCommandTokens(
    tokenized.tokens,
    tokenized.commands.map((command) => command.tokens),
    tokenized.operators,
  );
  if (tokenized.ambiguous) {
    findings.push({
      id: "parser.ambiguous",
      title: "Ambiguous shell input",
      severity: "high",
      weight: 0.55,
      decision: "prompt",
      reason: "shell input could not be tokenized unambiguously; fail closed",
    });
  }
  if (tokenized.commands.length === 0) {
    findings.push({
      id: "parser.empty",
      title: "Empty command",
      severity: "low",
      weight: 0.05,
      decision: "allow",
      reason: "no executable command found",
    });
  }
  let survivable = 1;
  for (const finding of findings) survivable *= 1 - Math.max(0, Math.min(0.999, finding.weight));
  const risk = Math.min(1, Math.max(0, 1 - survivable));
  const decision = strictestDecision(...findings.map((finding) => finding.decision));
  return { risk: Math.round(risk * 1000) / 1000, decision, findings, tokenized };
}
