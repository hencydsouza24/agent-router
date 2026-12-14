# agent-router

Suggests whether Claude or Codex should take small tasks, based on T3 usage. Advisory only, never blocks.

Each prompt gets one line with both headroom scores and which model to delegate to. Silent if T3 data is missing or over 30 minutes old.

Luna work runs as a T3 child thread (`delegate_task`); outside T3 it falls back to `codex exec`.

Test: `node --test scripts/agent-router.test.mjs`

- [Design](docs/design.md)
- [Implementation plan](docs/plan.md)

## Install

```sh
claude plugin marketplace add hencydsouza24/agent-router
claude plugin install agent-router@agent-router
```

## Needs

T3 Code with Claude and Codex signed in, Node 22+, Codex CLI.
