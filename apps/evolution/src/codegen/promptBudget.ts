/** W8-4: keep the codegen prompt inside a char budget (minimal prompt principle). */
export interface PromptBudgetParts {
  agentsMd?: string;
  skillsCatalog?: string;
  context?: string;
  task: string;
}

export interface PromptBudgetLimits {
  maxChars: number;
  agentsMd?: number;
  skills?: number;
}

export interface FittedPrompt {
  text: string;
  dropped: string[];
}

function clip(value: string, limit: number): string {
  return value.length <= limit ? value : value.slice(0, Math.max(0, limit));
}

export function fitPromptBudget(parts: PromptBudgetParts, limits: PromptBudgetLimits): FittedPrompt {
  const dropped: string[] = [];
  const agentsLimit = limits.agentsMd ?? Math.floor(limits.maxChars * 0.2);
  const skillsLimit = limits.skills ?? Math.floor(limits.maxChars * 0.2);

  let agents = parts.agentsMd ?? "";
  if (agents.length > agentsLimit) {
    agents = clip(agents, agentsLimit);
    dropped.push("agentsMd");
  }
  let skills = parts.skillsCatalog ?? "";
  if (skills.length > skillsLimit) {
    skills = clip(skills, skillsLimit);
    dropped.push("skillsCatalog");
  }
  let context = parts.context ?? "";
  const fixed = parts.task.length + agents.length + skills.length;
  const ctxLimit = Math.max(0, limits.maxChars - fixed);
  if (context.length > ctxLimit) {
    context = clip(context, ctxLimit);
    dropped.push("context");
  }
  const text = [agents, skills, context, parts.task].filter(Boolean).join("\n\n");
  return { text: text.length > limits.maxChars ? clip(text, limits.maxChars) : text, dropped };
}
