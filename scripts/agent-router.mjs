import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Model-scoped weekly windows are deliberately left out.
const COUNTED = ['five_hour', 'seven_day', 'primary', 'secondary'];
// T3 can leave Claude usage unrefreshed for hours, so older data is used and labelled.
const STALE_MS = 5 * 60 * 60000;
const OLD_MIN = 30;
export const STATE_DIR = join(homedir(), '.cache/agent-router');

// Model and provider of a delegation tool call, or null for any other tool.
export function delegationOf(toolName, input) {
  if (toolName?.endsWith('delegate_task')) {
    let target = input?.target;
    if (typeof target === 'string') try { target = JSON.parse(target); } catch { target = null; }
    return { model: target?.model ?? null, provider: target?.providerInstanceId ?? null };
  }
  return toolName === 'Agent' ? { model: input?.model ?? null, provider: null } : null;
}

// The Agent tool takes short model names such as "sonnet".
export const followsAdvice = (model, advisedModels) =>
  Boolean(model) && advisedModels.some((m) => m === model || m.startsWith(`claude-${model}-`));

// The window that limits a provider: lowest headroom, with the numbers behind it.
function tightest(usageLimits, nowMs) {
  // Pace is judged when usage was read: judging old usage against a later clock would inflate the score.
  const readMs = Date.parse(usageLimits?.checkedAt);
  const found = (usageLimits?.windows ?? [])
    .filter((w) => COUNTED.includes(w.id) && Number.isFinite(w.usedPercent))
    .map((w) => {
      const name = /day|secondary/.test(w.id) ? 'weekly' : '5-hour';
      const left = 100 - w.usedPercent;
      if (Date.parse(w.resetsAt) <= nowMs) return { headroom: 1, name, left: 100, timeLeft: 1 }; // already reset
      const timeLeft = w.resetsAt
        ? Math.min(1, (Date.parse(w.resetsAt) - readMs) / (w.windowDurationMins * 60000))
        : 1;
      return { headroom: left < 10 ? 0 : left / 100 / timeLeft, name, left, timeLeft };
    })
    .filter((w) => Number.isFinite(w.headroom));
  return found.length ? found.reduce((a, b) => (b.headroom < a.headroom ? b : a)) : null;
}

export const score = (usageLimits, nowMs) => tightest(usageLimits, nowMs)?.headroom ?? null;

// [claude, codex] scores; null where a reading is missing or too old.
export const scores = (claudeCache, codexCache, nowMs) => [claudeCache, codexCache].map((cache) => {
  const limits = cache?.usageLimits;
  return nowMs - Date.parse(limits?.checkedAt) <= STALE_MS ? score(limits, nowMs) : null;
});

// A tie keeps work with the provider that is asking.
export function pick(claude, codex, host = 'claude') {
  const inCodex = host === 'codex';
  return {
    small: (inCodex ? claude - codex <= 0.1 : codex - claude > 0.1) ? 'gpt-6-luna' : 'claude-sonnet-5-5',
    smallest: inCodex
      ? (codex === 0 ? 'claude-haiku-5-5' : 'gpt-6-luna')
      : (claude === 0 ? 'gpt-6-luna' : 'claude-haiku-5-5'),
  };
}

// `brief` leaves out the text that never changes, for later prompts in a session.
export function advise(claudeCache, codexCache, nowMs, host = 'claude', brief = false) {
  const [claude, codex] = scores(claudeCache, codexCache, nowMs);
  if (claude === null || codex === null) return null;
  const age = [['Claude', claudeCache], ['Codex', codexCache]]
    .map(([name, cache]) => [name, Math.round((nowMs - Date.parse(cache.usageLimits.checkedAt)) / 60000)])
    .filter(([, minutes]) => minutes > OLD_MIN)
    .map(([name, minutes]) => ` (${name} data ${minutes} min old)`)
    .join('');
  if (claude === 0 && codex === 0) {
    return `Usage headroom: Claude and Codex both under 10%${age}. Avoid delegating.`;
  }

  const inCodex = host === 'codex';
  const { small, smallest } = pick(claude, codex, host);
  const limit = (name, cache) => {
    const t = tightest(cache.usageLimits, nowMs);
    return `${name} ${t.name} ${t.left < 10 ? 'under 10% left' : `${Math.round(t.left)}% left, ${Math.round(t.timeLeft * 100)}% of it to go`}`;
  };
  const asker = inCodex ? 'Codex' : 'Claude';
  const lead = Math.abs(claude - codex) > 0.1
    ? `${claude > codex ? 'Claude' : 'Codex'} has more spare`
    : `Claude and Codex are within 0.1, so work stays on ${asker}`;
  const why = `Why ${small}: ${lead}. Tightest windows: ${limit('Claude', claudeCache)}; ${limit('Codex', codexCache)}. `;
  const head = `Usage headroom (higher = more spare): Claude ${claude.toFixed(2)}, Codex ${codex.toFixed(2)}${age}. `
    + `Delegate small work to ${small}, smallest to ${smallest}. ${why}`;
  const line = `${head}Advisory. `
    + 'Small: review of a real diff, multi-step live check. Smallest: one-file mechanical fix, narrow lookup, short review. '
    + 'A provider or model the user names, or a task-specific rule (e.g. security audits on Codex), wins over this line; '
    + 'this line wins over general defaults. '
    + 'If you are a delegated child, do the work yourself.';

  // T3 threads delegate through child threads, so the line says so for every model.
  const target = (model) => JSON.stringify(model.startsWith('gpt-')
    ? { providerInstanceId: 'codex', model, options: { reasoningEffort: 'medium' } }
    : { providerInstanceId: 'claudeAgent', model });
  if (brief) return `${head}Targets: small ${target(small)}, smallest ${target(smallest)}.`;
  const t3 = `${line} In T3, delegate with mcp__t3-code__delegate_task, whichever the provider `
    + '(pass title and role; isolation "worktree" for parallel code edits; leave mode unset). '
    + `Targets: small ${target(small)}, smallest ${target(smallest)}. `
    + 'Use your own subagent tool only for a specialised agent type or when delegate_task is unavailable.';

  // Without T3, only work that leaves the asking provider needs a command.
  const other = [small, smallest].find((model) => model.startsWith(inCodex ? 'claude-' : 'gpt-'));
  if (!other) return t3;
  const command = inCodex
    ? `claude -p --model ${other} --permission-mode acceptEdits "<task>" </dev/null`
    : `codex exec -m ${other} -c model_reasoning_effort=medium -s workspace-write -C <dir> "<task>" </dev/null`;
  return `${t3} Without delegate_task, run ${other} with: ${command}`;
}

const FULL_EVERY = 20;

// What to print for this prompt. `seen` is what was last printed in this session: { sig, n } (undefined at the first).
// Full text on the first prompt and every 20th (it may have been compacted away), a short update when the pick
// changes, nothing otherwise.
export function plan(claudeCache, codexCache, nowMs, host, seen) {
  const [claude, codex] = scores(claudeCache, codexCache, nowMs);
  if (claude === null || codex === null) return { text: null, seen };
  const sig = claude === 0 && codex === 0 ? 'avoid' : Object.values(pick(claude, codex, host)).join('|');
  const n = seen ? seen.n + 1 : 0;
  const text = n % FULL_EVERY === 0 ? advise(claudeCache, codexCache, nowMs, host)
    : sig !== seen.sig ? advise(claudeCache, codexCache, nowMs, host, true) : null;
  return { text, seen: { sig, n } };
}

// T3 replaces good numbers with none when its usage check fails, so keep the last reading that had some.
// Its own checkedAt is kept, so the age label and the 5 hour limit apply to it as usual.
export function readUsage(name) {
  const cache = JSON.parse(readFileSync(join(homedir(), '.t3/caches', name), 'utf8'));
  try {
    if (score(cache.usageLimits, Date.now()) === null) return JSON.parse(readFileSync(join(STATE_DIR, name), 'utf8'));
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileSync(join(STATE_DIR, name), JSON.stringify({ usageLimits: cache.usageLimits }));
  } catch {
    // Nothing saved, or not writable: use what T3 has.
  }
  return cache;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const host = process.argv.includes('--host=codex') ? 'codex' : 'claude';
    const caches = [readUsage('claudeAgent.json'), readUsage('codex.json')];
    let id = '';
    try { id = process.stdin.isTTY ? '' : JSON.parse(readFileSync(0, 'utf8')).session_id ?? ''; } catch { /* no input */ }
    if (!id) {
      const line = advise(...caches, Date.now(), host);
      if (line) console.log(line);
    } else {
      // State is per session, so a second session starts with the full text. Entries expire after a day.
      const file = join(STATE_DIR, 'sessions.json');
      let state = {};
      try { state = JSON.parse(readFileSync(file, 'utf8')); } catch { /* first run */ }
      const key = `${host}:${id}`;
      const { text, seen } = plan(...caches, Date.now(), host, state[key]);
      if (text) console.log(text);
      if (seen) {
        state[key] = { ...seen, at: Date.now() };
        for (const k of Object.keys(state)) if (Date.now() - state[k].at > 86400000) delete state[k];
        try {
          mkdirSync(STATE_DIR, { recursive: true });
          writeFileSync(file, JSON.stringify(state));
        } catch { /* not writable: the next prompt prints the full text again */ }
      }
    }
  } catch {
    // A hook must never break the prompt: no data means no advice.
  }
}
