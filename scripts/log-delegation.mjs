// PreToolUse hook. Logs each delegation to ~/.cache/agent-router/delegations.jsonl (never the task text), and denies
// handing work to a provider that is well behind the other: advice alone was overridden most of the time.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { STATE_DIR, delegationOf, followsAdvice, pick, readUsage, scores } from './agent-router.mjs';

const BLOCK_GAP = 0.25;
// Messages to other models (e.g. a report to an Opus orchestrator) are never blocked.
const WORKERS = /sonnet|haiku|luna/;
// Agent types that are just "some Claude"; specialised types have no equivalent on the other side.
const GENERIC = [undefined, '', 'general-purpose', 'claude'];

async function threadModel(id) {
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(homedir(), '.t3/userdata/statev2.sqlite'), { readOnly: true });
    try {
      const row = db.prepare('select payload_json from orchestration_v2_projection_threads where thread_id = ?').get(String(id));
      return row ? JSON.parse(row.payload_json).modelSelection?.model ?? null : null;
    } finally {
      db.close();
    }
  } catch {
    return null; // No T3 database, or a Node without node:sqlite: fail open.
  }
}

function denial(event, input, delegation, model, advised) {
  if (!advised || /router-override:/i.test([input.task, input.message, input.prompt].join(' '))) return null;
  let target;
  if (delegation) {
    if (delegation.provider === 'codex' || /^gpt-/.test(model)) target = 'codex';
    else if (delegation.provider === 'claudeAgent' || /claude|sonnet|haiku|opus/.test(model)) target = 'claude';
    else if (event.tool_name === 'Agent' && GENERIC.includes(input.subagent_type)) target = 'claude';
    else return null;
    if (event.tool_name === 'Agent' && !GENERIC.includes(input.subagent_type)) return null;
  } else {
    if (!WORKERS.test(model ?? '')) return null;
    target = /luna/.test(model) ? 'codex' : 'claude';
  }
  const other = target === 'claude' ? 'codex' : 'claude';
  if (advised[other] - advised[target] < BLOCK_GAP) return null;
  const use = other === 'codex'
    ? '{"providerInstanceId":"codex","model":"gpt-6-luna","options":{"reasoningEffort":"medium"}}'
    : '{"providerInstanceId":"claudeAgent","model":"claude-sonnet-5-5"}';
  return `agent-router blocked this: ${target} is running out relative to the other plan `
    + `(headroom Claude ${advised.claude.toFixed(2)}, Codex ${advised.codex.toFixed(2)}; 1.00 = on pace). `
    + (delegation
      ? `Send the same task with mcp__t3-code__delegate_task and target ${use}. `
      : `This thread runs ${model}. Switch it first with t3_thread_configure (modelSelection ${use.replace('providerInstanceId', 'instanceId')}), then resend. `)
    + 'Only if it cannot run there (local browser work, a model the user named, the other provider reported blocked), '
    + 'retry with "router-override: <reason>" in the task or message.';
}

const host = process.argv.includes('--host=codex') ? 'codex' : 'claude';
try {
  const event = JSON.parse(readFileSync(0, 'utf8'));
  const input = event.tool_input ?? {};
  const delegation = delegationOf(event.tool_name, input);
  const send = !delegation && event.tool_name?.endsWith('t3_thread_send');
  if (!delegation && !send) process.exit(0);
  const model = delegation ? delegation.model : await threadModel(input.threadId);

  let advised = null;
  try {
    const [claude, codex] = scores(readUsage('claudeAgent.json'), readUsage('codex.json'), Date.now());
    if (claude !== null && codex !== null) {
      advised = { claude: Math.round(claude * 100) / 100, codex: Math.round(codex * 100) / 100, ...pick(claude, codex, host) };
    }
  } catch {
    // No T3 data: still log the delegation, block nothing.
  }

  const reason = denial(event, input, delegation, model ?? '', advised);
  if (reason) {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
  }
  if (send && !reason) process.exit(0);
  const matched = advised && model ? followsAdvice(model, [advised.small, advised.smallest]) : null;

  mkdirSync(STATE_DIR, { recursive: true });
  appendFileSync(join(STATE_DIR, 'delegations.jsonl'), JSON.stringify({
    at: new Date().toISOString(), host, session: String(event.session_id ?? '').slice(0, 8),
    tool: event.tool_name.split('__').pop(), provider: delegation?.provider ?? null, model,
    agentType: input.subagent_type ?? null, advised, matched, blocked: Boolean(reason),
  }) + '\n');
} catch {
  // A hook must never break the tool call by failing.
}
