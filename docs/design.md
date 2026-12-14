# Agent router: design

## Goal
Balance Claude Max and Codex usage in T3 so neither runs out early. Advisory, never blocks.
Non-goals: forecasting, enforcement, UI, calling provider APIs.

## Approaches
- A. UserPromptSubmit hook adds a suggestion line. Simple; can be ignored. **Chosen.**
- B. PreToolUse blocks the "wrong" provider. Obeyed, but wasted retries.
- C. CLAUDE.md rule, script run on demand. Fewest tokens; easy to forget.

## Design
Claude Code plugin (this repo is also its marketplace). scripts/agent-router.mjs, registered under
UserPromptSubmit in hooks/hooks.json.

Input: ~/.t3/caches/claudeAgent.json and codex.json -> usageLimits.windows[]
(usedPercent, resetsAt, windowDurationMins), usageLimits.checkedAt.

Per window: headroom = (100 - usedPercent)/100 / (time left / window length).
- resetsAt passed: treat as 0% used.
- under 10% left: provider unusable.
- model-scoped weekly windows (e.g. Fable) are ignored.
Provider score = lowest window headroom.

Output: one line, e.g. "Claude 0.93, Codex 0.82 -> small work: claude-sonnet-5-5".
Missing file or checkedAt older than 5 hours (age shown past 30 min; T3 can leave Claude usage unrefreshed for over an hour): print nothing. Any error: exit 0, print nothing.

## Routing
- Plan/orchestrate: Opus 5.5.
- Small: Sonnet 5.5 or gpt-6-luna, higher score; within 0.1 -> Sonnet.
- Smallest: Haiku 5.5; luna if Claude unusable.
- Codex work: in T3, a child thread via mcp__t3-code__delegate_task
  (target providerInstanceId "codex", model gpt-6-luna). Outside T3: codex exec -m gpt-6-luna -s workspace-write.

## Check
Self-check on fake data: reset window, under 10%, stale file, tie.

## Left to builder
Script language; exact line wording.

## Open before build
- Unverified: T3 refresh interval (one sample looked fresh); a real codex exec model call.
