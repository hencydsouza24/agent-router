# agent-router

Claude Code plugin (this repo is also its marketplace). On each prompt it advises whether Claude or
Codex should take small tasks, so neither subscription runs out early. **Advisory only.**

## Layout

| Path | What |
|---|---|
| `scripts/agent-router.mjs` | All logic: `score`, `advise`, hook entry point |
| `scripts/agent-router.test.mjs` | `node --test scripts/agent-router.test.mjs` |
| `hooks/hooks.json` | Registers the script on `UserPromptSubmit` (stdout goes into context) |
| `.claude-plugin/` | Plugin and marketplace manifests |
| `docs/knowledge.md` | Decisions, external facts, testing tricks, open items. Read before changing behavior |
| `docs/design.md` | Approved design |
| `docs/plan.md` | Original build plan. Historical; the code is ahead of it |

## Rules

- Never block a prompt: any error means exit 0 with no output.
- No dependencies, no network calls, no provider APIs.
- **Every shipped change bumps `version` in `.claude-plugin/plugin.json`**, or installed copies do not update.
- Run `claude plugin validate .` before pushing.
- This repo is public: no emails, account details or personal paths.
