/**
 * Bounded POSIX-ish shell lexer for policy evaluation.
 * Never executes a shell; ambiguous input is surfaced for fail-closed callers.
 */
export interface TokenizedCommand {
  tokens: string[];
  /** Operator following this command in the original line, if any. */
  operator?: "|" | "&&" | "||" | ";" | "&" | "redirect";
  raw: string;
}

export interface TokenizeResult {
  tokens: string[];
  commands: TokenizedCommand[];
  operators: Array<"|" | "&&" | "||" | ";" | "&" | "redirect">;
  ambiguous: boolean;
}

const OPERATORS = new Set(["|", "&&", "||", ";", "&"]);

export function tokenizeShell(input: string): TokenizeResult {
  const text = String(input ?? "");
  const commands: TokenizedCommand[] = [];
  const operators: Array<"|" | "&&" | "||" | ";" | "&" | "redirect"> = [];
  let tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  let ambiguous = false;
  let commandStart = 0;

  const pushToken = (): void => {
    if (current.length > 0) {
      tokens.push(current);
      current = "";
    }
  };

  const finishCommand = (operator?: TokenizedCommand["operator"]): void => {
    pushToken();
    if (tokens.length > 0) {
      commands.push({
        tokens: [...tokens],
        ...(operator ? { operator } : {}),
        raw: text.slice(commandStart),
      });
      if (operator && operator !== "redirect") operators.push(operator);
    }
    tokens = [];
    commandStart = 0;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (quote) {
      if (ch === "\\" && quote === '"') {
        escaped = true;
        continue;
      }
      if (ch === quote) {
        quote = null;
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      pushToken();
      continue;
    }
    const two = text.slice(i, i + 2);
    if (two === "&&" || two === "||") {
      finishCommand(two);
      i++;
      continue;
    }
    if (OPERATORS.has(ch)) {
      finishCommand(ch as TokenizedCommand["operator"]);
      continue;
    }
    if (ch === ">" || ch === "<") {
      pushToken();
      if (text[i + 1] === ">" || text[i + 1] === "&") i++;
      if (ch === ">" && text[i + 1] === "&") {
        // `>&2` style redirect
        i++;
        current = text[i] ?? "";
      }
      operators.push("redirect");
      finishCommand("redirect");
      continue;
    }
    current += ch;
  }
  pushToken();
  if (quote || escaped) ambiguous = true;
  if (tokens.length > 0) finishCommand();
  return { tokens: commands.flatMap((command) => command.tokens), commands, operators, ambiguous };
}
