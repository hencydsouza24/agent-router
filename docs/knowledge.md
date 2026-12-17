# Knowledge

State as of 2026-12-14.

## Goal and decisions

- Owner has a Claude plan and a Codex plan and wants usage balanced between them.
- Opus plans and orchestrates, Sonnet does small work, Haiku the smallest, `gpt-6-luna` competes for small work.
- Chosen: suggest only. Rejected: blocking the "wrong" provider in PreToolUse (wasted retries), and a
  CLAUDE.md rule with an on-demand script (easy to forget).
- Inside T3, Luna work goes to a child thread rather than a shell command.

## Math

Idea of "pace" (share of the window's time already passed) comes from
<https://github.com/vorssaint/vorssaint-utils> (`AgentLimitSupport.pace` in `AgentUsageSummary.swift`).
That app only draws a pace tick; it has no recommendation logic. The pick is ours.

`headroom = share of quota left / share of window time left`. 1.00 is on pace, below is burning fast.
The line also gives the reason ("Why ..."): who leads, and each provider's tightest window with % left and % of the window to go.
Provider score = its worse window (5-hour or weekly). Under 10% left = 0. Reset window = 1.
Pace is measured at `usageLimits.checkedAt`, not now: otherwise an unrefreshed reading climbs as the clock moves
(seen 1.23 → 1.66 over 4 hours). Only "has it reset" uses the current time.
Model-scoped weekly windows are ignored. The higher score takes both tiers (Sonnet/Haiku or Luna), however small the
lead; an exact tie stays with the asking provider. No bias on purpose: the goal is that neither plan runs out first.

## Data source

T3 Code writes `~/.t3/caches/claudeAgent.json` and `codex.json`:
`usageLimits.checkedAt` and `usageLimits.windows[]` with `id` (`five_hour`, `seven_day`,
`seven_day_<model>`, `primary`, `secondary`), `usedPercent`, `resetsAt`, `windowDurationMins`.
This is an internal T3 format and may change. Data older than 5 hours produces no output; past 30 minutes the line says how old.
The file `checkedAt` can be fresh while `usageLimits.checkedAt` is not (Claude seen 85 minutes behind).
Only the default provider instances are read.
A failed usage check leaves `windows: []` with `unavailable.reason: "probeFailed"` (seen for Claude for hours), so the
hook saves the last reading that had windows to `~/.cache/agent-router/` and falls back to it. It can only save
readings present when a prompt is submitted.

## T3 delegation

The line tells the model to use `delegate_task` for every model, its own provider included. Without that it
hesitated between its built-in subagent tool and a child thread. This matches how T3 threads already
delegate: mostly `delegate_task` with `title` and `role`, mode unset; built-in subagents mainly for
specialised types (reviewer, web fetch).

`mcp__t3-code__delegate_task`: `{ task, target: { providerInstanceId, model }, mode }`. Default mode is
`async`; completion wakes the parent. Only agents running inside T3 have it, and a hook cannot see which
tools exist, so the line names the tool and the fallback.
Source: `packages/contracts/src/orchestratorMcp.ts` in <https://github.com/pingdotgg/t3code>.

Codex targets carry `options: {"reasoningEffort":"medium"}` (Claude's option id is `effort`).

Fallback: `codex exec -m gpt-6-luna -c model_reasoning_effort=medium -s workspace-write -C <dir> "<task>" </dev/null`.

## Codex host

`--host=codex` uses the same pick (only an exact tie differs: it stays on Luna), Claude work goes
through `delegate_task` (`claudeAgent`) or `claude -p`. Every line tells delegated children not to re-delegate,
to avoid the two providers bouncing work.

Codex reads `.claude-plugin/marketplace.json` and prefers `.codex-plugin/plugin.json`, whose `hooks` field
replaces `hooks/hooks.json`. Plugin hooks are untrusted until approved in `/hooks`. To inspect what Codex
loaded without credentials: throwaway `CODEX_HOME`, then the `hooks/list` method of `codex app-server`.
Not verified: the line reaching a Codex model, and `claude -p` working inside the Codex sandbox.

## Delegation log

`PreToolUse` on `mcp__t3-code__delegate_task|Agent` runs `scripts/log-delegation.mjs`, which appends to
`~/.cache/agent-router/delegations.jsonl`: time, session (8 chars), tool, provider, model, agent type, the advice at that
moment (both scores, small, smallest; `null` when there was no data) and `matched`. Written to survive Claude Code's
30-day transcript cleanup. The task text is deliberately not stored. Claude host only: not known whether Codex fires
PreToolUse for MCP tools. Not verified: the hook firing in a real session (only unit-tested with piped input).

## Once per session

`UserPromptSubmit` gets `session_id` on stdin. The first prompt of a session prints the full line, later prompts print
nothing while the pick is unchanged, a short update (numbers, why, targets) when it changes, and the full text again every
20th prompt in case compaction removed it. State is `~/.cache/agent-router/sessions.json` (entries expire after a day).
No session id, or an unwritable state file: the full line every time, as before. Consequence: `report.mjs` "Lines
delivered" counts printed lines, so it dropped sharply from 0.8.0; compare the delegation log instead.

Codex: the same logger is registered as `PreToolUse` with matcher `.*delegate_task` and `--host=codex`. Codex's binary
knows the `PreToolUse` event, but whether it fires for MCP tools (and what the tool name looks like) is NOT verified.
Check: after trusting the hook, have a Codex thread delegate once, then `grep '"host":"codex"' ~/.cache/agent-router/delegations.jsonl`.

## Testing behavior without spending much

- Script alone: point `HOME` at a folder holding fake `.t3/caches/*.json`.
- Real Claude session, fake usage: copy the plugin, prefix the hook command with `HOME=<fake>`, run
  `claude -p --plugin-dir <copy>`. A real `HOME` is still needed by Claude itself.
- Outside T3: give the session a stub stdio MCP server named `t3-code` exposing `delegate_task`
  (`--mcp-config`), and record the arguments.
- Install check without touching real settings: `CLAUDE_CONFIG_DIR=<tmp> claude plugin marketplace add ...`.

These sessions use real quota.

## Observed

- 14–15 Dec: 248 lines, all advising Sonnet for small work. Judge the hook with `scripts/report.mjs`; if the advice
  still never changes, remove it.

- Claude followed the advice in single trial runs; that is not proof it always will.

## Open

- Old data no longer drifts, but still misses usage spent since it was read. Fetching usage directly was left out
  (no network calls).
- A window with missing or zero `windowDurationMins` is skipped, so the score can look too good.
- When both scores are under 1.00 there is no "over pace" warning (offered, not requested).
- It only steers delegated work; orchestration spend on Claude is not moved.

## Blocking (0.10.0)

- Why: with advice alone, 30 of 50 delegations made while Luna was advised still went to Sonnet, and Claude hit 90% used.
- `log-delegation.mjs` denies when `other - target >= 0.25`. Fails open on any error or missing data.
- `t3_thread_send` carries only a thread id; the model is read from `~/.t3/userdata/statev2.sqlite`
  (`orchestration_v2_projection_threads.payload_json.modelSelection`), read-only via `node:sqlite`. Only Sonnet, Haiku and Luna
  threads are blocked, so child-to-orchestrator reports to Opus keep working.
- Not covered: a thread's own turns (an Opus orchestrator), scheduled tasks, `codex exec` run through Bash.
