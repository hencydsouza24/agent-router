// PreToolUse hook: appends one line per delegation to ~/.cache/agent-router/delegations.jsonl, so the router
// can be judged later without depending on transcripts. The task text is never logged.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { STATE_DIR, delegationOf, followsAdvice, pick, readUsage, scores } from './agent-router.mjs';

const host = process.argv.includes('--host=codex') ? 'codex' : 'claude';
try {
  const event = JSON.parse(readFileSync(0, 'utf8'));
  const input = event.tool_input ?? {};
  const delegation = delegationOf(event.tool_name, input);
  if (!delegation) process.exit(0);
  const { model, provider } = delegation;

  let advised = null;
  try {
    const [claude, codex] = scores(readUsage('claudeAgent.json'), readUsage('codex.json'), Date.now());
    if (claude !== null && codex !== null) {
      advised = { claude: Math.round(claude * 100) / 100, codex: Math.round(codex * 100) / 100, ...pick(claude, codex, host) };
    }
  } catch {
    // No T3 data: still log the delegation.
  }
  const matched = advised && model ? followsAdvice(model, [advised.small, advised.smallest]) : null;

  mkdirSync(STATE_DIR, { recursive: true });
  appendFileSync(join(STATE_DIR, 'delegations.jsonl'), JSON.stringify({
    at: new Date().toISOString(), host, session: String(event.session_id ?? '').slice(0, 8),
    tool: event.tool_name.split('__').pop(), provider, model,
    agentType: input.subagent_type ?? null, advised, matched,
  }) + '\n');
} catch {
  // A hook must never break the tool call.
}
