/**
 * Tests for the adoption check's decision logic.
 *
 * No network and no gh CLI, which is why these rules were split out of
 * adoption-check.mjs. The case that matters most is "a skipped signal is
 * reported, not omitted", because that is the exact situation the previous
 * version reported as a complete run with nothing to see (#89).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseBackoffSeconds,
  reportLines,
  noChangeLines,
  planSecondPass,
  allowRetryWait,
  remainingSkipped,
} from './adoption-decide.mjs';

const NAMES = ['records', 'python', 'typescript', 'tinker', 'forks_spec', 'stars_spec'];

test('parseBackoffSeconds reads the wait out of a real gh 429', () => {
  assert.equal(parseBackoffSeconds('gh: try again in 583.022129304s (HTTP 429)'), 584);
});

test('parseBackoffSeconds rounds up, so the retry never wakes into the same closed window', () => {
  assert.equal(parseBackoffSeconds('try again in 0.4s'), 1);
  assert.equal(parseBackoffSeconds('try again in 89s'), 89);
});

test('parseBackoffSeconds finds the wait among the other lines gh prints', () => {
  const text = 'some preamble\ngh: try again in 111.336910316s (HTTP 429)\nexit status 1';
  assert.equal(parseBackoffSeconds(text), 112);
});

test('parseBackoffSeconds reads a sub-second window printed in milliseconds', () => {
  // The real line from the run of 30 November 2026, which cost `records` its
  // reading twice over. Read as seconds this is 788s, longer than any single
  // wait is allowed; read correctly it is one second of waiting (#119).
  assert.equal(parseBackoffSeconds('gh: try again in 788.497194ms (HTTP 429)'), 1);
  assert.equal(parseBackoffSeconds('gh: try again in 135.550343ms (HTTP 429)'), 1);
  assert.equal(parseBackoffSeconds('gh: try again in 732.988582ms (HTTP 429)'), 1);
  assert.equal(parseBackoffSeconds('gh: try again in 468.087948ms (HTTP 429)'), 1);
});

test('a millisecond window is never mistaken for the same number of seconds', () => {
  // The failure this guards against is not a missed wait but a 788s one, which
  // allowRetryWait would refuse as longer than this run will wait.
  const ms = parseBackoffSeconds('try again in 788.497194ms');
  assert.equal(typeof ms, 'number', 'a named window must not read as no window');
  assert.ok(ms <= 1, `expected at most 1s, got ${ms}s`);
  assert.equal(parseBackoffSeconds('try again in 788.497194s'), 789);
});

test('a millisecond window still rounds up to a real wait', () => {
  // Rounding down would hand the caller a 0s wait and retry into the same
  // closed window, which is the thing the rounding exists to prevent.
  assert.equal(parseBackoffSeconds('try again in 1ms'), 1);
  assert.equal(parseBackoffSeconds('try again in 1999ms'), 2);
  assert.equal(parseBackoffSeconds('try again in 2000ms'), 2);
});

test('a parsed millisecond window is one allowRetryWait will actually honour', () => {
  // parseBackoffSeconds is only useful here if what it returns survives the
  // caps, so the two are checked together rather than separately.
  const wait = parseBackoffSeconds('gh: try again in 788.497194ms (HTTP 429)');
  const decision = allowRetryWait({
    wait,
    attemptsUsed: 1,
    maxAttempts: 4,
    maxBackoffSeconds: 660,
    maxTotalBackoffSeconds: 900,
  });
  assert.equal(decision.wait, 1);
  assert.match(decision.reason, /waiting the 1s GitHub asked for/);
});

test('parseBackoffSeconds returns null when there is no wait to honour', () => {
  assert.equal(parseBackoffSeconds('gh: HTTP 403 Forbidden'), null);
  assert.equal(parseBackoffSeconds(''), null);
  assert.equal(parseBackoffSeconds(null), null);
  assert.equal(parseBackoffSeconds(undefined), null);
});

test('a measured signal prints its count, and its movement against the baseline', () => {
  const lines = reportLines({
    names: ['records', 'forks_spec'],
    current: { records: 1, forks_spec: 5 },
    before: { records: 0, forks_spec: 5 },
  });
  assert.match(lines[0], /records\s+1\s+\(up from 0\)/);
  assert.match(lines[1], /forks_spec\s+5$/);
});

test('a falling count is shown as falling', () => {
  const [line] = reportLines({
    names: ['forks_spec'],
    current: { forks_spec: 4 },
    before: { forks_spec: 5 },
  });
  assert.match(line, /\(down from 5\)/);
});

// The regression. Before #89 a skipped signal was left out of the report
// entirely, so this list would have been two lines long and looked whole.
test('a skipped signal is reported as unknown, not omitted', () => {
  const lines = reportLines({
    names: NAMES,
    current: { forks_spec: 5, stars_spec: 2 },
    before: { records: 0, python: 0, typescript: 0, tinker: 0, forks_spec: 5, stars_spec: 2 },
    skipped: ['records', 'python', 'typescript', 'tinker'],
  });
  assert.equal(lines.length, NAMES.length, 'every signal gets a line');
  const text = lines.join('\n');
  for (const name of ['records', 'python', 'typescript', 'tinker']) {
    assert.match(text, new RegExp(`${name}\\s+unknown\\s+search failed`));
  }
});

test('a skipped signal shows its last known value, so the baseline is not mistaken for gone', () => {
  const [line] = reportLines({
    names: ['records'],
    current: {},
    before: { records: 3 },
    skipped: ['records'],
  });
  assert.match(line, /unknown\s+search failed\s+\(last known 3\)/);
});

test('a skipped signal with no baseline says nothing it cannot support', () => {
  const [line] = reportLines({ names: ['records'], current: {}, before: {}, skipped: ['records'] });
  assert.match(line, /unknown\s+search failed$/);
});

test('a run that measured everything and found nothing says so plainly', () => {
  const { lines, complete } = noChangeLines([]);
  assert.equal(complete, true);
  assert.equal(lines.join('\n').trim(), 'No change.');
});

// The other half of #89: the run printed "No change." about signals it had not
// looked at. It must not be able to claim that again.
test('a run with a gap in it does not claim nothing changed', () => {
  const { lines, complete } = noChangeLines(['records', 'python']);
  assert.equal(complete, false);
  const text = lines.join('\n');
  assert.doesNotMatch(text, /^No change\.$/m);
  assert.match(text, /2 were not measured/);
  assert.match(text, /records, python/);
});

test('one skipped signal reads as one, not as 1 were', () => {
  const text = noChangeLines(['records']).lines.join('\n');
  assert.match(text, /1 was not measured/);
});

// The second pass (#95). The first pass already retries in place, but only
// within a cap the observed back offs exceed, so on a real rate limit it
// declines and the signal goes unknown. These cover when coming back a second
// time is worth it, and the bookkeeping that keeps a recovered signal from
// still being reported as a gap.

test('a run with unmeasured signals comes back for exactly those', () => {
  const plan = planSecondPass({ skipped: ['records', 'tinker'], settleSeconds: 60 });
  assert.deepEqual(plan.retry, ['records', 'tinker']);
  assert.equal(plan.waitSeconds, 60);
});

test('a run that measured everything does not wait around', () => {
  const plan = planSecondPass({ skipped: [], settleSeconds: 60 });
  assert.deepEqual(plan.retry, []);
  assert.equal(plan.waitSeconds, 0);
});

// Waiting must not pile onto waiting. A run that already sat through its
// whole back off allowance is in a window a further minute will not reopen.
test('a run that already spent its waiting budget does not add more', () => {
  const plan = planSecondPass({
    skipped: ['records'],
    backoffSpent: 900,
    maxTotalBackoffSeconds: 900,
  });
  assert.deepEqual(plan.retry, []);
  assert.equal(plan.waitSeconds, 0);
  assert.match(plan.reason, /already spent/);
});

test('waiting some of the budget still leaves a second pass available', () => {
  const plan = planSecondPass({
    skipped: ['records'],
    backoffSpent: 120,
    maxTotalBackoffSeconds: 900,
    settleSeconds: 60,
  });
  assert.deepEqual(plan.retry, ['records']);
  assert.equal(plan.waitSeconds, 60);
});

test('the plan does not alias the caller\'s skip list', () => {
  const skipped = ['records'];
  const plan = planSecondPass({ skipped });
  plan.retry.push('typescript');
  assert.deepEqual(skipped, ['records']);
});

// #89 inverted. Recovering a signal and leaving it on the skip list would
// print `unknown` over a count the run is holding, which is just as untrue as
// omitting it was.
test('a signal measured on the second pass stops being reported as a gap', () => {
  assert.deepEqual(remainingSkipped(['records', 'python', 'tinker'], ['records', 'tinker']), [
    'python',
  ]);
});

test('a signal the second pass could not read stays a gap', () => {
  assert.deepEqual(remainingSkipped(['records'], []), ['records']);
});

test('closing every gap leaves nothing for the summary to name', () => {
  const left = remainingSkipped(['records', 'python'], ['python', 'records']);
  assert.deepEqual(left, []);
  assert.equal(noChangeLines(left).complete, true);
});

// The two halves have to agree: whatever remainingSkipped returns is what the
// report prints, so a recovered signal must read as its count, not as unknown.
test('the report shows a recovered signal as measured, and a surviving gap as unknown', () => {
  const skipped = remainingSkipped(['records', 'python'], ['records']);
  const lines = reportLines({
    names: ['records', 'python'],
    current: { records: 3 },
    before: { records: 0, python: 0 },
    skipped,
  });
  assert.match(lines[0], /records\s+3\s+\(up from 0\)/);
  assert.match(lines[1], /python\s+unknown\s+search failed/);
});

// The second pass declining a window it could afford is what made the run of
// 12 October 2026 report every code signal as unknown. These pin the
// arithmetic from that run, so the pass cannot quietly go back to throwing
// away a figure GitHub handed it.

test('a window the run can afford is waited for', () => {
  const allowed = allowRetryWait({
    wait: 74,
    backoffSpent: 131,
    maxBackoffSeconds: 660,
    maxTotalBackoffSeconds: 900,
  });
  assert.equal(allowed.wait, 74);
});

test('the four windows of the 12 October run were all affordable', () => {
  // records 74s, python 67s, typescript 60s, tinker 53s, against the 131s the
  // first pass had already spent of its 900s. The run declined all four.
  let spent = 131;
  for (const wait of [74, 67, 60, 53]) {
    const allowed = allowRetryWait({
      wait,
      backoffSpent: spent,
      maxBackoffSeconds: 660,
      maxTotalBackoffSeconds: 900,
    });
    assert.equal(allowed.wait, wait, `${wait}s should have been affordable`);
    spent += allowed.wait;
  }
  assert.equal(spent, 385);
  assert.ok(spent < 900, 'all four fit inside the run total allowance');
});

test('a window longer than the run will ever sit through is declined', () => {
  // 735s was advertised twice on that same run.
  const allowed = allowRetryWait({
    wait: 735,
    backoffSpent: 0,
    maxBackoffSeconds: 660,
    maxTotalBackoffSeconds: 900,
  });
  assert.equal(allowed.wait, null);
  assert.match(allowed.reason, /longer than this run will wait/);
});

test('a window that would take the run past its total allowance is declined', () => {
  const allowed = allowRetryWait({
    wait: 100,
    backoffSpent: 850,
    maxBackoffSeconds: 660,
    maxTotalBackoffSeconds: 900,
  });
  assert.equal(allowed.wait, null);
  assert.match(allowed.reason, /waited enough already/);
});

test('a failure that names no window leaves nothing to wait for', () => {
  for (const wait of [null, undefined, NaN, -1]) {
    const allowed = allowRetryWait({ wait, maxTotalBackoffSeconds: 900 });
    assert.equal(allowed.wait, null, `${String(wait)} is not a window`);
  }
  assert.match(allowRetryWait({ wait: null }).reason, /named no retry delay/);
});

test('a wait is allowed to land exactly on the total allowance', () => {
  const allowed = allowRetryWait({
    wait: 50,
    backoffSpent: 850,
    maxBackoffSeconds: 660,
    maxTotalBackoffSeconds: 900,
  });
  assert.equal(allowed.wait, 50);
});

// ---------------------------------------------------------- allowRetryWait
//
// The run of 2 November 2026 lost all four code signals while holding both the
// budget and the figures it needed. These pin the rule that would have kept
// them, and the caps that stop it running away.

test('a second affordable window is followed, not discarded', () => {
  // 2 November 2026, first pass: the retry was told 33s with 52s spent. The
  // old rule permitted one wait per call site and so never asked.
  const allowed = allowRetryWait({
    wait: 33,
    backoffSpent: 52,
    attemptsUsed: 2,
    maxAttempts: 4,
    maxBackoffSeconds: 660,
    maxTotalBackoffSeconds: 900,
  });
  assert.equal(allowed.wait, 33);
});

test('the windows that lost 2 November 2026 are all affordable', () => {
  // The final attempt for each signal, and the total spent by then.
  const finals = [
    ['records', 23, 103],
    ['python', 13, 119],
    ['typescript', 13, 125],
    ['tinker', 14, 132],
  ];
  let extra = 0;
  for (const [name, wait, spent] of finals) {
    const allowed = allowRetryWait({
      wait,
      backoffSpent: spent,
      attemptsUsed: 2,
      maxAttempts: 4,
      maxBackoffSeconds: 660,
      maxTotalBackoffSeconds: 900,
    });
    assert.equal(allowed.wait, wait, `${name} should have been waited for`);
    extra += wait;
  }
  // The whole tripwire was reported unknown for want of this much waiting.
  assert.equal(extra, 63);
  assert.ok(extra < 900 - 132, 'and the run could afford all of it');
});

test('the attempt cap stops a window that keeps renewing', () => {
  const allowed = allowRetryWait({
    wait: 5,
    backoffSpent: 0,
    attemptsUsed: 4,
    maxAttempts: 4,
    maxBackoffSeconds: 660,
    maxTotalBackoffSeconds: 900,
  });
  assert.equal(allowed.wait, null, 'an affordable window is still refused once attempts are spent');
  assert.match(allowed.reason, /all this run makes/);
});

test('the attempt cap is checked before the window, so a cheap window cannot buy an extra attempt', () => {
  const spent = allowRetryWait({ wait: 1, attemptsUsed: 9, maxAttempts: 4 });
  assert.equal(spent.wait, null);
  assert.match(spent.reason, /all this run makes/);
});

test('allowRetryWait keeps the per-wait and total caps', () => {
  const tooLong = allowRetryWait({
    wait: 735,
    attemptsUsed: 1,
    maxAttempts: 4,
    maxBackoffSeconds: 660,
    maxTotalBackoffSeconds: 900,
  });
  assert.equal(tooLong.wait, null);
  assert.match(tooLong.reason, /longer than this run will wait/);

  const broke = allowRetryWait({
    wait: 100,
    backoffSpent: 850,
    attemptsUsed: 1,
    maxAttempts: 4,
    maxBackoffSeconds: 660,
    maxTotalBackoffSeconds: 900,
  });
  assert.equal(broke.wait, null);
  assert.match(broke.reason, /waited enough already/);
});

test('allowRetryWait still declines when GitHub named no window', () => {
  for (const wait of [null, undefined, NaN, -1, Infinity]) {
    const allowed = allowRetryWait({ wait, attemptsUsed: 1, maxAttempts: 4 });
    assert.equal(allowed.wait, null, `${String(wait)} is not a window`);
  }
});

test('a caller that tracks no attempts gets no cap, only the wait and budget rules', () => {
  // The defaults must not read as "zero attempts left", or a caller that does
  // not count attempts would be refused every window.
  const allowed = allowRetryWait({
    wait: 60,
    backoffSpent: 0,
    maxBackoffSeconds: 660,
    maxTotalBackoffSeconds: 900,
  });
  assert.equal(allowed.wait, 60);
});
