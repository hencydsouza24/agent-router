import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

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

// Claude 0.40, Codex 1.60: Claude is well behind. Swapped, Codex is.
const behind = (who) => {
  const home = setup(false);
  const [c, x] = who === 'claude' ? [80, 20] : [20, 80];
  writeFileSync(join(home, '.t3/caches/claudeAgent.json'), reading(c));
  writeFileSync(join(home, '.t3/caches/codex.json'), reading(x));
  mkdirSync(join(home, '.t3/userdata'));
  const db = new DatabaseSync(join(home, '.t3/userdata/statev2.sqlite'));
  db.exec('create table orchestration_v2_projection_threads (thread_id text primary key, payload_json text)');
  const add = db.prepare('insert into orchestration_v2_projection_threads values (?, ?)');
  for (const [id, instanceId, model] of [['sonnet', 'claudeAgent', 'claude-sonnet-5-5'], ['opus', 'claudeAgent', 'claude-opus-5-5'], ['luna', 'codex', 'gpt-6-luna']]) {
    add.run(id, JSON.stringify({ modelSelection: { instanceId, model } }));
  }
  db.close();
  return home;
};
const denied = (home, tool_name, tool_input) => {
  const r = run(home, { session_id: 's', tool_name, tool_input });
  assert.equal(r.status, 0);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
};
const DT = 'mcp__t3-code__delegate_task', SEND = 'mcp__t3-code__t3_thread_send';
const to = (model, task = 'x') => ({ task, target: { providerInstanceId: model.startsWith('gpt') ? 'codex' : 'claudeAgent', model } });

test('claude well behind: a sonnet delegation is denied, with what to use instead', () => {
  const home = behind('claude');
  const out = denied(home, DT, to('claude-sonnet-5-5'));
  assert.equal(out.permissionDecision, 'deny');
  assert.match(out.permissionDecisionReason, /Claude 0\.40, Codex 1\.60.*gpt-6-luna.*router-override:/);
  assert.equal(logged(home)[0].blocked, true);
  assert.equal(denied(home, DT, to('gpt-6-luna')), null);
});
test('codex well behind: the mirror image', () => {
  const home = behind('codex');
  assert.match(denied(home, DT, to('gpt-6-luna')).permissionDecisionReason, /claude-sonnet-5-5/);
  assert.equal(denied(home, DT, to('claude-sonnet-5-5')), null);
});
test('a small gap is advice only', () => assert.equal(denied(setup(true), DT, to('claude-sonnet-5-5')), null));
test('router-override lets it through', () => assert.equal(denied(behind('claude'), DT, to('claude-sonnet-5-5', 'router-override: browser run. check the page')), null));
test('generic subagents are denied, specialised ones are not', () => {
  const home = behind('claude');
  assert.ok(denied(home, 'Agent', { prompt: 'x', subagent_type: 'general-purpose' }));
  assert.ok(denied(home, 'Agent', { prompt: 'x' }));
  assert.equal(denied(home, 'Agent', { prompt: 'x', subagent_type: 'codex:codex-rescue' }), null);
  assert.equal(denied(home, 'Agent', { prompt: 'x', subagent_type: 'web-fetch' }), null);
});
test('messages: denied to a sonnet worker, allowed to opus, luna and unknown threads', () => {
  const home = behind('claude');
  assert.match(denied(home, SEND, { threadId: 'sonnet', message: 'next ticket' }).permissionDecisionReason, /t3_thread_configure/);
  for (const threadId of ['opus', 'luna', 'missing']) assert.equal(denied(home, SEND, { threadId, message: 'hi' }), null);
  assert.equal(logged(home).length, 1); // only the blocked message is logged
});
test('no usage data: nothing is denied', () => assert.equal(denied(setup(false), DT, to('claude-sonnet-5-5')), null));
