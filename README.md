# agent-router

Suggests whether Claude or Codex should take small tasks, based on T3 usage. Advice by default; when one plan trails the other by 0.25+ headroom, delegations to it are blocked.

Each prompt gets one line with both headroom scores and which model to delegate to. If T3's usage check fails, the last good reading is used (saved in `~/.cache/agent-router/`). Silent if there is no reading under 5 hours old (age is shown past 30 minutes).

Luna work runs as a T3 child thread (`delegate_task`); outside T3 it falls back to `codex exec`.

Blocked: `delegate_task`, generic `Agent` subagents, and `t3_thread_send` to Sonnet, Haiku or Luna threads. The agent is told what to use instead. Never blocked: messages to Opus threads, specialised agent types, anything containing `router-override: <reason>`, or anything while usage data is missing. It cannot stop a thread's own usage.

The full text is printed once per session; later prompts print nothing unless the pick changes.

Every delegation (`delegate_task` or `Agent`) is logged, without the task text, to `~/.cache/agent-router/delegations.jsonl`: target, the advice at that moment, followed or not. Claude Code, and Codex if its pre-tool hook fires for MCP tools (unverified).

See whether it is doing anything: `node scripts/report.mjs` (last 7 days; pass a number for more).

Test: `node --test scripts/*.test.mjs`

- [Design](docs/design.md)
- [Implementation plan](docs/plan.md)

## Install

```sh
claude plugin marketplace add hencydsouza24/agent-router
claude plugin install agent-router@agent-router
```

## Codex

```sh
codex plugin marketplace add hencydsouza24/agent-router
codex plugin add agent-router@agent-router
```

Then open `codex`, run `/hooks` and trust the agent-router hook; until then it does not run.
From Codex the advice is mirrored: Claude models run as T3 child threads when Claude has more spare.
Update with `codex plugin marketplace upgrade`, then `codex plugin add agent-router@agent-router`.

## Needs

T3 Code with Claude and Codex signed in, Node 22+, Codex CLI.
