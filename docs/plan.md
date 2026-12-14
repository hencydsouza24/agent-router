# Agent Router Implementation Plan

> Historical: built, then extended. See `../AGENTS.md` and `knowledge.md` for current behavior.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Claude Code hook that advises whether Claude or Codex should take small tasks, based on T3's saved usage.

**Architecture:** One Node script reads two T3 cache files, computes a headroom score per provider, prints one line. Registered as a UserPromptSubmit hook, whose stdout Claude Code adds to context.

**Tech Stack:** Node 22+, `node:test`, no dependencies. Shipped as a Claude Code plugin.

**Spec:** docs/design.md

## Global Constraints
- Advisory only: never block; always exit 0.
- No network calls, no provider APIs, no dependencies.
- Inputs: `~/.t3/caches/claudeAgent.json` and `codex.json`, field `usageLimits`.
- Models: `claude-opus-5-5` (plan/orchestrate), `claude-sonnet-5-5`, `claude-haiku-5-5`, `gpt-6-luna`.
- Run tests from the repo root.
- Commit only when the user asks.

## Review Focus
- T3 mid-write (truncated JSON): silent, exit 0.
- `usageLimits` missing (signed out, API key): silent.
- `windows` empty, or only model-scoped ones: silent, never an infinite score.
- Window without `resetsAt` (idle): time left counts as the full window.
- Both providers under 10%: line says both are low, recommends neither.

---

### Task 1: Scoring script

**Files:**
- Create: `scripts/agent-router.mjs`
- Test: `scripts/agent-router.test.mjs`

**Interfaces:**
- Produces: `score(usageLimits, nowMs): number | null` and `advise(claudeCache, codexCache, nowMs): string | null` (exports). Run directly, the file reads `$HOME/.t3/caches/`, prints `advise(...)` if non-null.

**Rules:**
- Count only windows with id `five_hour`, `seven_day`, `primary`, `secondary`.
- headroom = ((100 - usedPercent) / 100) / timeLeft; timeLeft = (resetsAt - now) / windowDurationMins, capped at 1.
- `resetsAt` passed: headroom 1. Missing: timeLeft 1.
- Under 10% left (not yet reset): provider score 0.
- Score = lowest headroom; no counted windows: null.
- `checkedAt` older than 30 min, or either score null: return null.
- Small work: `gpt-6-luna` only if Codex - Claude > 0.1, else `claude-sonnet-5-5`.
- Smallest: `claude-haiku-5-5`; `gpt-6-luna` if Claude is 0 and Codex is not.

**Line format:**
`Usage headroom (higher = more spare): Claude 0.93, Codex 0.82. Delegate small work to claude-sonnet-5-5, smallest to claude-haiku-5-5. Advisory.`
When luna is picked, append: ` Run luna with: codex exec -m gpt-6-luna -C <dir> "<task>".`
Both 0: `Usage headroom: Claude and Codex both under 10%. Avoid delegating.`

- [ ] **Step 1: Write failing tests**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { score, advise } from './agent-router.mjs';

const NOW = Date.parse('2026-12-14T00:00:00Z');
const win = (id, used, minsLeft, len = 300) => ({ id, usedPercent: used, windowDurationMins: len,
  resetsAt: minsLeft === null ? null : new Date(NOW + minsLeft * 60000).toISOString() });
const limits = (...windows) => ({ checkedAt: new Date(NOW).toISOString(), windows });
const cache = (used) => ({ usageLimits: limits(win('five_hour', used, 150)) }); // score = (100-used)/50
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('lowest window wins', () => near(score(limits(win('five_hour', 50, 150), win('seven_day', 60, 5040, 10080)), NOW), 0.8));
test('reset window counts as 1', () => near(score(limits(win('primary', 99, -1)), NOW), 1));
test('no resetsAt uses full window', () => near(score(limits(win('primary', 30, null)), NOW), 0.7));
test('under 10% left is 0', () => {
  assert.equal(score(limits(win('primary', 91, 1)), NOW), 0);
  assert.ok(score(limits(win('primary', 90, 1)), NOW) > 0);
});
test('scoped windows ignored', () => assert.equal(score(limits(win('seven_day_fable', 99, 150)), NOW), null));
test('no data is null', () => { assert.equal(score(undefined, NOW), null); assert.equal(score(limits(), NOW), null); });
test('codex picked when clearly ahead', () => assert.match(advise(cache(50), cache(40), NOW), /small work to gpt-6-luna.*codex exec -m gpt-6-luna/));
test('near tie goes to sonnet', () => assert.match(advise(cache(50), cache(46), NOW), /small work to claude-sonnet-5-5/));
test('claude out: smallest to luna', () => assert.match(advise(cache(95), cache(40), NOW), /smallest to gpt-6-luna/));
test('both out', () => assert.match(advise(cache(95), cache(95), NOW), /both under 10%/));
test('stale is silent', () => assert.equal(advise(cache(50), cache(40), NOW + 31 * 60000), null));
test('missing files: exit 0, no output', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./agent-router.mjs', import.meta.url))],
    { env: { HOME: '/nonexistent' }, encoding: 'utf8' });
  assert.equal(r.status, 0); assert.equal(r.stdout, '');
});
```

Add one more: temp HOME holding truncated JSON (`{"usageLimits":`) in both cache paths gives exit 0, empty stdout.

- [ ] **Step 2: Run** `node --test scripts/agent-router.test.mjs`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** the two exports and the entry point (whole entry point inside one try/catch that does nothing).
- [ ] **Step 4: Run** same command. Expected: all pass.
- [ ] **Step 5: Live run** `node scripts/agent-router.mjs` with T3 open. Expected: one line; check both numbers by hand against the cache files.

### Task 2: Wire into the plugin and verify

**Files:**
- Create: `hooks/hooks.json`
- Modify: `.claude-plugin/plugin.json` (version `0.1.0`), `README.md` (drop "not built")

**Interfaces:**
- Consumes: the script from Task 1.

- [ ] **Step 1: Create** `hooks/hooks.json`:

```json
{"hooks":{"UserPromptSubmit":[{"hooks":[{"type":"command","command":"node \"${CLAUDE_PLUGIN_ROOT}/scripts/agent-router.mjs\"","timeout":5}]}]}}
```

- [ ] **Step 2: Validate** `claude plugin validate .`. Expected: passed.
- [ ] **Step 3: Probe luna once** `codex exec -m gpt-6-luna -s read-only --skip-git-repo-check "Reply with OK"`. Expected: OK. Spends a little Codex quota.
- [ ] **Step 4: Install** with the two commands in `README.md`.
- [ ] **Step 5: Live check** in a new T3 Claude thread ask: "what usage headroom line did you get?" Expected: it quotes the line. Undo: `claude plugin uninstall agent-router@agent-router`.
