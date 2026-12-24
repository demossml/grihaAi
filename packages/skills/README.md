# @griha/skills

Canonical store of Griha agent skills (agentskills.io layout) and the owner-gated skill importer.

## Content

- `skills/<name>/SKILL.md` — bundled skills shipped with the package.
- `<GRISH_AI_HOME>/.grish-ai/skills/workspace/` — local/auto-created skills.
- `<GRISH_AI_HOME>/.grish-ai/skills/imported/<owner>__<repo>/<name>/` — imported skills with `.source.json`.

`GRIHA_SKILLS_USER_ROOT` overrides the user skills root (tests / isolated installs).

## Metadata

`SKILL.md` frontmatter supports agentskills.io fields (`name`, `description`, `license`, `compatibility`, `allowed-tools`) plus Griha fields:

- `version`, `tags`, `autoCreated`, `commands`;
- `required_capabilities` / `requiredCapabilities` — Griha capabilities (`tools:read`, `tools:write`, `tools:exec`, `chat:send`, `mcp:call`, etc.; aliases like `file:read` are normalized with a warning);
- `allowed-tools` / `allowedTools` — optional tool allowlist applied when the skill is active.

## Trust tiers

- `bundled` — shipped package skills;
- `workspace` — locally authored/auto-created skills;
- `indexed` — signed + indexed skills; `.source.json` must set `source: "index"`, `inIndex: true` and an Ed25519 `signature` over `griha-skill-v1\n${source}\n${repo}\n${commit}\n${path}\n${sha256}` verified with `GRIHA_SKILLS_INDEX_PUBLIC_KEY` (PEM or base64 SPKI DER). Missing/invalid keys fail closed to `unreviewed`.
- `unreviewed` — imported from GitHub; disabled by default until the owner enables it.

Bundled skills win on a name collision. Imported scripts are copied only when the owner explicitly enables `allowScripts` in the approved import plan.

## API

- `getSkillsRoot()`, `getUserSkillsRoot()`, `getImportedSkillsRoot()`;
- `discoverSkills(rootDir?)` / `discoverSkillsSync(rootDir?)`;
- `filterSkillsForCapabilities(skills, granted)`;
- `formatSkillsForPrompt(skills)`;
- `previewGitHubSkill({ repo, path, ref? })` — resolves a pinned commit and returns a plan; writes nothing;
- `applySkillImportPlan({ plan, allowScripts, root? })` — writes an atomic install + `.source.json`;
- `removeImportedSkillDir(name)`;
- `extractTarGzSafe(buffer)` — rejects traversal, symlinks and oversize archives.

Agent runtime must use this package; do not keep a parallel `skills/` tree in `apps/agent`.
