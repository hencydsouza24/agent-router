import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { advise } from './agent-router.mjs';

const NOW = Date.now();
const ago = (mins) => new Date(NOW - mins * 60000).toISOString();
const reading = (used) => ({ usageLimits: { checkedAt: ago(0), windows: [{ id: 'primary', usedPercent: used, windowDurationMins: 300 }] } });
// The real advice text, so a wording change that breaks the parser fails here.
const hookLine = (uuid, mins) => ({ uuid, timestamp: ago(mins), attachment: { type: 'hook_success',
  command: 'node agent-router.mjs', stdout: advise(reading(40), reading(50), NOW) } });
const call = (id, mins, name, input) => ({ timestamp: ago(mins), type: 'assistant',
  message: { content: [{ type: 'tool_use', id, name, input }] } });
const luna = { target: { providerInstanceId: 'codex', model: 'gpt-6-luna' } };

test('report summarises the delegation log when there is one', () => {
  const home = mkdtempSync(join(tmpdir(), 'ar-'));
  mkdirSync(join(home, '.cache/agent-router'), { recursive: true });
  const rows = [
    { at: ago(60), advised: { small: 'a', smallest: 'b' }, matched: true },
    { at: ago(50), advised: { small: 'a', smallest: 'b' }, matched: false },
    { at: ago(40), advised: null, matched: null },
  ];
  writeFileSync(join(home, '.cache/agent-router/delegations.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n'));
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./report.mjs', import.meta.url))],
    { env: { HOME: home }, encoding: 'utf8' });
  assert.match(r.stdout, /Logged delegations: 3 \(followed 1 of 2 with advice, 1 with no advice\)/);
});

test('report counts lines, advice and whether delegations followed', () => {
  const home = mkdtempSync(join(tmpdir(), 'ar-'));
  const dir = join(home, '.claude/projects/p');
  mkdirSync(dir, { recursive: true });
  const entries = [
    hookLine('a', 90),
    call('1', 89, 'Agent', { model: 'sonnet' }), // follows
    call('2', 88, 'mcp__t3-code__delegate_task', luna), // does not
    call('3', 10, 'mcp__t3-code__delegate_task', luna), // line too old to count
    hookLine('a', 90), // resumed sessions repeat entries
  ];
  writeFileSync(join(dir, 's.jsonl'), entries.map((e) => JSON.stringify(e)).join('\n') + '\n{broken "Usage headroom"');
  // Throwaway sessions under a scratchpad (test runs with fake usage) must not count.
  const scratch = join(home, '.claude/projects/-tmp-x-scratchpad-y');
  mkdirSync(scratch);
  writeFileSync(join(scratch, 's.jsonl'), JSON.stringify(hookLine('z', 5)));
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./report.mjs', import.meta.url))],
    { env: { HOME: home }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Lines delivered: 1 in 1 sessions/);
  assert.match(r.stdout, /claude-sonnet-5-5 1/);
  assert.match(r.stdout, /Followed: 1 of 2/);
  assert.match(r.stdout, /Delegations: claude 1, codex 2/);
  assert.match(r.stdout, /never changed/);
  assert.match(r.stdout, /Claude: no data/);
});
