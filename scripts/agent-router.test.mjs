import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { score, advise, plan } from './agent-router.mjs';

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
test('luna goes to a T3 child thread, codex exec only as fallback', () => {
  const line = advise(cache(50), cache(40), NOW);
  assert.match(line, /mcp__t3-code__delegate_task.*"providerInstanceId":"codex","model":"gpt-6-luna"/);
  assert.match(line, /codex exec -m gpt-6-luna -c model_reasoning_effort=medium -s workspace-write -C <dir> "<task>" <\/dev\/null/);
  assert.doesNotMatch(advise(cache(40), cache(50), NOW), /codex exec/);
});
test('codex host: luna is native unless Claude has more spare', () => {
  const own = advise(cache(50), cache(50), NOW, 'codex');
  assert.match(own, /small work to gpt-6-luna, smallest to gpt-6-luna/);
  assert.doesNotMatch(own, /claude -p/);
  const lead = advise(cache(40), cache(50), NOW, 'codex');
  assert.match(lead, /small work to claude-sonnet-5-5.*"providerInstanceId":"claudeAgent","model":"claude-sonnet-5-5"/);
  assert.match(lead, /claude -p --model claude-sonnet-5-5 --permission-mode acceptEdits "<task>" <\/dev\/null/);
});
test('codex host: codex out sends smallest to haiku', () => assert.match(advise(cache(40), cache(95), NOW, 'codex'), /smallest to claude-haiku-5-5/));
test('children are told not to re-delegate', () => {
  for (const host of ['claude', 'codex']) assert.match(advise(cache(40), cache(50), NOW, host), /delegated child, do the work yourself/);
});
test('in T3 every delegation is a child thread, same provider included', () => {
  for (const host of ['claude', 'codex']) {
    const line = advise(cache(40), cache(50), NOW, host);
    assert.match(line, /In T3, delegate with mcp__t3-code__delegate_task, whichever the provider/);
    assert.match(line, /specialised agent type/);
  }
  assert.match(advise(cache(40), cache(50), NOW), /small \{"providerInstanceId":"claudeAgent","model":"claude-sonnet-5-5"\}, smallest \{"providerInstanceId":"claudeAgent","model":"claude-haiku-5-5"\}/);
});
test('whoever has more spare takes both tiers, however small the lead', () => {
  for (const host of ['claude', 'codex']) {
    assert.match(advise(cache(50), cache(49), NOW, host), /small work to gpt-6-luna, smallest to gpt-6-luna/);
    assert.match(advise(cache(49), cache(50), NOW, host), /small work to claude-sonnet-5-5, smallest to claude-haiku-5-5/);
  }
  assert.match(advise(cache(50), cache(50), NOW), /small work to claude-sonnet-5-5, smallest to claude-haiku-5-5/);
});
test('claude out: smallest to luna', () => assert.match(advise(cache(95), cache(40), NOW), /smallest to gpt-6-luna/));
test('both out', () => assert.match(advise(cache(95), cache(95), NOW), /both under 10%/));
test('silent once data is over 5 hours old', () => assert.equal(advise(cache(50), cache(40), NOW + 301 * 60000), null));
test('data over 30 min old still advises, with its age', () => {
  assert.doesNotMatch(advise(cache(50), cache(40), NOW + 30 * 60000), /min old/);
  const old = { usageLimits: { ...cache(50).usageLimits, checkedAt: new Date(NOW - 85 * 60000).toISOString() } };
  const line = advise(old, cache(40), NOW);
  assert.match(line, /\(Claude data 85 min old\)/);
  assert.doesNotMatch(line, /Codex data/);
});
test('an old reading does not improve as the clock moves', () => {
  const old = limits(win('five_hour', 50, 150));
  near(score(old, NOW + 120 * 60000), score(old, NOW));
  near(score(old, NOW + 150 * 60000), 1); // reset since the reading
});
test('line carries tier definitions, precedence and codex effort', () => {
  const line = advise(cache(50), cache(40), NOW);
  assert.match(line, /Small: review of a real diff, multi-step live check/);
  assert.match(line, /Smallest: one-file mechanical fix, narrow lookup, short review/);
  assert.match(line, /user names, or a task-specific rule.*wins over this line; this line wins over general defaults/);
  assert.match(line, /"model":"gpt-6-luna","options":\{"reasoningEffort":"medium"\}/);
  assert.match(line, /codex exec -m gpt-6-luna -c model_reasoning_effort=medium/);
});
test('the line says why: who has more spare and each tightest window', () => {
  const lead = advise(cache(50), cache(40), NOW);
  assert.match(lead, /Why gpt-6-luna: Codex has more spare\. Tightest windows: Claude 5-hour 50% left, 50% of it to go; Codex 5-hour 60% left, 50% of it to go\./);
  assert.match(advise(cache(50), cache(50), NOW), /Why claude-sonnet-5-5: Claude and Codex are level, so work stays on Claude\./);
  assert.match(advise(cache(50), cache(50), NOW, 'codex'), /Why gpt-6-luna: Claude and Codex are level, so work stays on Codex\./);
  const weekly = { usageLimits: limits(win('seven_day', 20, 5040, 10080)) };
  assert.match(advise(weekly, cache(95), NOW), /Claude weekly 80% left, 50% of it to go; Codex 5-hour under 10% left\./);
});
test('plan: full text first, then silence, a short update on change, full again every 20th', () => {
  const FULL = /Small: review of a real diff/;
  let seen;
  let r = plan(cache(50), cache(50), NOW, 'claude', seen);
  assert.match(r.text, FULL);
  seen = r.seen;
  for (let n = 1; n < 20; n++) {
    r = plan(cache(50), cache(50), NOW, 'claude', seen); // same pick: sonnet / haiku
    assert.equal(r.text, null, `prompt ${n}`);
    seen = r.seen;
  }
  r = plan(cache(50), cache(50), NOW, 'claude', seen);
  assert.match(r.text, FULL); // the 20th after the first
  seen = r.seen;
  r = plan(cache(50), cache(40), NOW, 'claude', seen); // Codex pulls ahead: luna
  assert.doesNotMatch(r.text, FULL);
  assert.match(r.text, /small work to gpt-6-luna.*Why gpt-6-luna.*Targets: small \{"providerInstanceId":"codex"/);
  assert.ok(r.text.length < advise(cache(50), cache(40), NOW).length / 2);
});
test('plan: missing data prints nothing and does not use up the first full line', () => {
  const r = plan(undefined, cache(40), NOW, 'claude', undefined);
  assert.equal(r.text, null);
  assert.equal(r.seen, undefined);
});
test('a session id on stdin means one full line, then silence', () => {
  const home = mkdtempSync(join(tmpdir(), 'ar-'));
  mkdirSync(join(home, '.t3/caches'), { recursive: true });
  const fresh = (used) => JSON.stringify({ usageLimits: { checkedAt: new Date().toISOString(),
    windows: [{ id: 'primary', usedPercent: used, windowDurationMins: 300, resetsAt: new Date(Date.now() + 150 * 60000).toISOString() }] } });
  writeFileSync(join(home, '.t3/caches/claudeAgent.json'), fresh(50));
  writeFileSync(join(home, '.t3/caches/codex.json'), fresh(46));
  const hook = (id) => spawnSync(process.execPath, [fileURLToPath(new URL('./agent-router.mjs', import.meta.url))],
    { env: { HOME: home }, input: JSON.stringify({ session_id: id }), encoding: 'utf8' }).stdout;
  assert.match(hook('s1'), /Small: review of a real diff/);
  assert.equal(hook('s1'), '');
  assert.match(hook('s2'), /Small: review of a real diff/); // another session starts fresh
});
test('missing files: exit 0, no output', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./agent-router.mjs', import.meta.url))],
    { env: { HOME: '/nonexistent' }, encoding: 'utf8' });
  assert.equal(r.status, 0); assert.equal(r.stdout, '');
});

test('a failed usage check falls back to the last good reading, with its age', () => {
  const home = mkdtempSync(join(tmpdir(), 'ar-'));
  mkdirSync(join(home, '.t3/caches'), { recursive: true });
  const put = (name, usageLimits) => writeFileSync(join(home, '.t3/caches', name), JSON.stringify({ usageLimits }));
  const ago = (mins) => new Date(Date.now() - mins * 60000).toISOString();
  const good = (mins) => ({ checkedAt: ago(mins), windows: [{ id: 'primary', usedPercent: 50, windowDurationMins: 300 }] });
  const failed = { checkedAt: ago(0), windows: [], unavailable: { reason: 'probeFailed' } };
  const hook = () => spawnSync(process.execPath, [fileURLToPath(new URL('./agent-router.mjs', import.meta.url))],
    { env: { HOME: home }, encoding: 'utf8' }).stdout;

  put('codex.json', good(0));
  put('claudeAgent.json', failed);
  assert.equal(hook(), ''); // nothing saved yet
  put('claudeAgent.json', good(60));
  assert.match(hook(), /Claude data 60 min old/);
  put('claudeAgent.json', failed);
  assert.match(hook(), /Claude 0\.50.*Claude data 60 min old/);
});

test('truncated cache: exit 0, no output', () => {
  const home = mkdtempSync(join(tmpdir(), 'ar-'));
  mkdirSync(join(home, '.t3/caches'), { recursive: true });
  for (const f of ['claudeAgent.json', 'codex.json']) writeFileSync(join(home, '.t3/caches', f), '{"usageLimits":');
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./agent-router.mjs', import.meta.url))],
    { env: { HOME: home }, encoding: 'utf8' });
  assert.equal(r.status, 0); assert.equal(r.stdout, '');
});
