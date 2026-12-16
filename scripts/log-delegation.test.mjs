import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const reading = (used) => JSON.stringify({ usageLimits: { checkedAt: new Date().toISOString(),
  windows: [{ id: 'primary', usedPercent: used, windowDurationMins: 300, resetsAt: new Date(Date.now() + 150 * 60000).toISOString() }] } });
const setup = (withData) => {
  const home = mkdtempSync(join(tmpdir(), 'ar-'));
  mkdirSync(join(home, '.t3/caches'), { recursive: true });
  if (withData) {
    writeFileSync(join(home, '.t3/caches/claudeAgent.json'), reading(50)); // headroom 1.0
    writeFileSync(join(home, '.t3/caches/codex.json'), reading(40)); // headroom 1.2: Luna leads
  }
  return home;
};
const run = (home, input, ...args) => spawnSync(process.execPath, [fileURLToPath(new URL('./log-delegation.mjs', import.meta.url)), ...args],
  { env: { HOME: home }, input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8' });
const logged = (home) => readFileSync(join(home, '.cache/agent-router/delegations.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const t3 = (model, extra = {}) => ({ session_id: 'abcdef123456', tool_name: 'mcp__t3-code__delegate_task',
  tool_input: { task: 'SECRET TASK TEXT', title: 'T', target: { providerInstanceId: model.startsWith('gpt') ? 'codex' : 'claudeAgent', model, ...extra } } });

test('logs the target, the advice at the time, and whether it followed', () => {
  const home = setup(true);
  assert.equal(run(home, t3('gpt-6-luna')).status, 0);
  assert.equal(run(home, t3('claude-haiku-5-5')).status, 0); // Codex leads, so both tiers are luna
  assert.equal(run(home, { session_id: 'x', tool_name: 'Agent', tool_input: { model: 'sonnet', subagent_type: 'general-purpose' } }).status, 0);
  const [a, b, c] = logged(home);
  assert.deepEqual([a.tool, a.provider, a.model, a.session], ['delegate_task', 'codex', 'gpt-6-luna', 'abcdef12']);
  assert.deepEqual(a.advised, { claude: 1, codex: 1.2, small: 'gpt-6-luna', smallest: 'gpt-6-luna' });
  assert.equal(a.matched, true);
  assert.equal(b.matched, false);
  assert.deepEqual([c.tool, c.model, c.matched], ['Agent', 'sonnet', false]); // sonnet is neither advised model
  assert.doesNotMatch(readFileSync(join(home, '.cache/agent-router/delegations.jsonl'), 'utf8'), /SECRET/);
});

test('codex host: logs host codex and judges against the codex pick', () => {
  const home = setup(true); // Claude 1.0, Codex 1.2
  run(home, t3('gpt-6-luna'), '--host=codex');
  run(home, t3('claude-haiku-5-5'), '--host=codex'); // on Codex the smallest stays on luna, so this is not advised
  const [a, b] = logged(home);
  assert.deepEqual([a.host, a.matched, a.advised.small, a.advised.smallest], ['codex', true, 'gpt-6-luna', 'gpt-6-luna']);
  assert.equal(b.matched, false);
});

test('no usage data: logs the delegation with advised null', () => {
  const home = setup(false);
  run(home, t3('gpt-6-luna'));
  const [a] = logged(home);
  assert.equal(a.advised, null);
  assert.equal(a.matched, null);
});

test('other tools and bad input: exit 0, nothing logged', () => {
  const home = setup(true);
  assert.equal(run(home, { tool_name: 'Bash', tool_input: {} }).status, 0);
  assert.equal(run(home, 'not json').status, 0);
  assert.equal(existsSync(join(home, '.cache/agent-router/delegations.jsonl')), false);
});
