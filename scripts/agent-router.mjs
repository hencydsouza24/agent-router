import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Model-scoped weekly windows are deliberately left out.
const COUNTED = ['five_hour', 'seven_day', 'primary', 'secondary'];
const STALE_MS = 30 * 60000;

export function score(usageLimits, nowMs) {
  const headrooms = (usageLimits?.windows ?? [])
    .filter((w) => COUNTED.includes(w.id) && Number.isFinite(w.usedPercent))
    .map((w) => {
      const timeLeft = w.resetsAt
        ? Math.min(1, (Date.parse(w.resetsAt) - nowMs) / (w.windowDurationMins * 60000))
        : 1;
      if (timeLeft <= 0) return 1; // already reset
      if (100 - w.usedPercent < 10) return 0;
      return (100 - w.usedPercent) / 100 / timeLeft;
    })
    .filter(Number.isFinite);
  return headrooms.length ? Math.min(...headrooms) : null;
}

export function advise(claudeCache, codexCache, nowMs) {
  const [claude, codex] = [claudeCache, codexCache].map((cache) => {
    const limits = cache?.usageLimits;
    const fresh = nowMs - Date.parse(limits?.checkedAt) <= STALE_MS;
    return fresh ? score(limits, nowMs) : null;
  });
  if (claude === null || codex === null) return null;
  if (claude === 0 && codex === 0) return 'Usage headroom: Claude and Codex both under 10%. Avoid delegating.';

  const small = codex - claude > 0.1 ? 'gpt-6-luna' : 'claude-sonnet-5-5';
  const smallest = claude === 0 ? 'gpt-6-luna' : 'claude-haiku-5-5';
  const line = `Usage headroom (higher = more spare): Claude ${claude.toFixed(2)}, Codex ${codex.toFixed(2)}. `
    + `Delegate small work to ${small}, smallest to ${smallest}. Advisory.`;
  return [small, smallest].includes('gpt-6-luna')
    ? `${line} Run luna as a T3 child thread: mcp__t3-code__delegate_task with target `
      + `{"providerInstanceId":"codex","model":"gpt-6-luna"}. Only if that tool is unavailable: `
      + `codex exec -m gpt-6-luna -s workspace-write -C <dir> "<task>" </dev/null`
    : line;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const read = (name) => JSON.parse(readFileSync(join(homedir(), '.t3/caches', name), 'utf8'));
    const line = advise(read('claudeAgent.json'), read('codex.json'), Date.now());
    if (line) console.log(line);
  } catch {
    // A hook must never break the prompt: no data means no advice.
  }
}
