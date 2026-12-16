// PreToolUse hook: appends one line per delegation to ~/.cache/agent-router/delegations.jsonl, so the router
// can be judged later without depending on transcripts. The task text is never logged.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pick, readUsage, scores } from './agent-router.mjs';

const host = process.argv.includes('--host=codex') ? 'codex' : 'claude';
try {
  const event = JSON.parse(readFileSync(0, 'utf8'));
  const input = event.tool_input ?? {};
  let model;
  let provider = null;
  if (event.tool_name?.endsWith('delegate_task')) {
    model = input.target?.model;
    provider = input.target?.providerInstanceId ?? null;
  } else if (event.tool_name === 'Agent') model = input.model;
  else process.exit(0);

  let advised = null;
  try {
    const [claude, codex] = scores(readUsage('claudeAgent.json'), readUsage('codex.json'), Date.now());
    if (claude !== null && codex !== null) {
      advised = { claude: Math.round(claude * 100) / 100, codex: Math.round(codex * 100) / 100, ...pick(claude, codex, host) };
    }
  } catch {
    // No T3 data: still log the delegation.
  }
  // The Agent tool takes short names such as "sonnet".
  const matched = advised && model
    ? [advised.small, advised.smallest].some((m) => m === model || m.startsWith(`claude-${model}-`))
    : null;

  const dir = join(homedir(), '.cache/agent-router');
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'delegations.jsonl'), JSON.stringify({
    at: new Date().toISOString(), host, session: String(event.session_id ?? '').slice(0, 8),
    tool: event.tool_name.split('__').pop(), provider, model: model ?? null,
    agentType: input.subagent_type ?? null, advised, matched,
  }) + '\n');
} catch {
  // A hook must never break the tool call.
}
