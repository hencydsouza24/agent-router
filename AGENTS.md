# agent-router

Claude Code and Codex plugin (this repo is also the marketplace for both). On each prompt it advises whether Claude or
Codex should take small tasks, so neither subscription runs out early. The prompt line is advice; a `PreToolUse` hook
**denies** delegations to a provider that trails the other by 0.25+ headroom (escape: `router-override: <reason>`).

## Layout

| Path | What |
|---|---|
| `scripts/agent-router.mjs` | All logic: `score`, `advise`, hook entry point |
| `scripts/agent-router.test.mjs` | `node --test scripts/agent-router.test.mjs` |
| `scripts/log-delegation.mjs` | PreToolUse hook (`--host=codex` on Codex): appends each delegation to `~/.cache/agent-router/delegations.jsonl` (never the task text) |
| `scripts/report.mjs` | Manual report: lines delivered, advice given, whether delegations followed |
| `hooks/hooks.json` | Registers the script on `UserPromptSubmit` (stdout goes into context) |
| `.claude-plugin/` | Claude manifest, and the marketplace both CLIs read |
| `.codex-plugin/` | Codex manifest and hooks (`--host=codex`) |
| `docs/knowledge.md` | Decisions, external facts, testing tricks, open items. Read before changing behavior |
| `docs/design.md` | Approved design |
| `docs/plan.md` | Original build plan. Historical; the code is ahead of it |

## Rules

- Never block a prompt: any error means exit 0 with no output.
- No dependencies, no network calls, no provider APIs.
- **Every shipped change bumps `version` in both `plugin.json` files**, or installed copies do not update.
- Run `claude plugin validate .` before pushing.
- This repo is public: no emails, account details or personal paths.
