// Is the hook doing anything? Usage: node scripts/report.mjs [days]
import { createReadStream, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { readUsage, score } from './agent-router.mjs';

const days = Number(process.argv[2]) || 7;
const since = Date.now() - days * 86400000;
// A delegation is only judged against advice that was recent when it was made.
const RECENT_MS = 30 * 60000;

const root = join(homedir(), '.claude/projects');
let files = [];
try {
  files = readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.jsonl') && !f.includes('scratchpad')).map((f) => join(root, f))
    .filter((f) => statSync(f).mtimeMs >= since);
} catch {
  // No Claude transcripts.
}

const seen = new Set();
const sessions = new Set();
const advised = {};
const delegations = { claude: 0, codex: 0, other: 0 };
let lines = 0;
let followed = 0;
let judged = 0;

for (const file of files) {
  let advice = null;
  for await (const text of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    if (!/Usage headroom|delegate_task"|"name":"Agent"/.test(text)) continue;
    let entry;
    try { entry = JSON.parse(text); } catch { continue; }
    const at = Date.parse(entry.timestamp);
    if (!(at >= since)) continue;

    const hook = entry.attachment;
    if (hook?.type === 'hook_success' && String(hook.command).includes('agent-router')) {
      const match = String(hook.stdout ?? hook.content).match(/small work to ([\w.-]+), smallest to ([\w-]+(?:\.\d+)*)/);
      if (!match) continue;
      advice = { at, models: match.slice(1) };
      if (seen.has(entry.uuid)) continue;
      seen.add(entry.uuid);
      sessions.add(file);
      lines += 1;
      advised[match[1]] = (advised[match[1]] ?? 0) + 1;
    }

    if (entry.type !== 'assistant') continue;
    for (const item of entry.message?.content ?? []) {
      if (item.type !== 'tool_use' || seen.has(item.id)) continue;
      let model;
      if (item.name.endsWith('delegate_task')) {
        let target = item.input?.target;
        if (typeof target === 'string') try { target = JSON.parse(target); } catch { target = null; }
        model = target?.model;
      } else if (item.name === 'Agent') model = item.input?.model;
      else continue;
      seen.add(item.id);
      model = String(model ?? '');
      delegations[/^(gpt|codex)/.test(model) ? 'codex' : /claude|sonnet|haiku|opus|fable/.test(model) ? 'claude' : 'other'] += 1;
      if (advice && at - advice.at <= RECENT_MS) {
        judged += 1;
        // The Agent tool takes short names such as "sonnet".
        if (model && advice.models.some((m) => m === model || m.startsWith(`claude-${model}-`))) followed += 1;
      }
    }
  }
}

const headroom = (name, file) => {
  try {
    const limits = readUsage(file).usageLimits;
    const value = score(limits, Date.now());
    const age = Math.round((Date.now() - Date.parse(limits.checkedAt)) / 60000);
    if (value !== null) return `${name}: ${value.toFixed(2)} (read ${age} min ago)`;
  } catch {
    // No T3 data.
  }
  return `${name}: no data`;
};

// The log is written by log-delegation.mjs and outlives the transcripts.
let logLine = [];
try {
  const rows = readFileSync(join(homedir(), '.cache/agent-router/delegations.jsonl'), 'utf8').split('\n')
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((r) => r && Date.parse(r.at) >= since);
  const withAdvice = rows.filter((r) => r.advised);
  logLine = [`Logged delegations: ${rows.length} (followed ${withAdvice.filter((r) => r.matched).length} of ${withAdvice.length} with advice, ${rows.length - withAdvice.length} with no advice)`];
} catch {
  // No log yet.
}

const picks = Object.entries(advised).map(([model, count]) => `${model} ${count}`).join(', ');
console.log([
  `agent-router, last ${days} days (Claude Code sessions only)`,
  `Lines delivered: ${lines} in ${sessions.size} sessions`,
  `Advice for small work: ${picks || 'none'}`,
  `Delegations: claude ${delegations.claude}, codex ${delegations.codex}, other or unset ${delegations.other}`,
  `Followed: ${followed} of ${judged} delegations made within 30 min of a line`,
  ...logLine,
  `Headroom now (1.00 = on pace): ${headroom('Claude', 'claudeAgent.json')}; ${headroom('Codex', 'codex.json')}`,
  ...(lines && Object.keys(advised).length === 1
    ? ['The advice never changed in this period: a fixed rule would have done the same.'] : []),
].join('\n'));
