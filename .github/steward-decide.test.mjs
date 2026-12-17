/**
 * Tests for the contribution check's decision logic.
 *
 * These run with no network and no gh CLI, which is the reason the rules were
 * split out of steward-check.mjs. The case that matters most is
 * "approved_unmerged catches a thread its own reviewer keeps bumping", because
 * that is the situation the previous version of this check reported as healthy.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  classify, triage, isBot, approversFromReviews, normalizeActivity, shouldFail,
  CATEGORIES, OUTSIDE_CATEGORIES,
} from './steward-decide.mjs';

const NOW = new Date('2026-09-12T12:00:00Z');
const OPTS = { maintainers: ['bengunvl'], graceDays: 7, now: NOW };

const daysAgo = (n) => new Date(NOW.getTime() - n * 86400000).toISOString();

const pr = (over = {}) => ({
  kind: 'pull request',
  number: 1,
  title: 'a contribution',
  url: 'https://example.invalid/1',
  repo: 'contextpassport/spec',
  author: { login: 'outsider' },
  createdAt: daysAgo(10),
  updatedAt: daysAgo(10),
  reviewDecision: '',
  ...over,
});

const issue = (over = {}) => {
  const { reviewDecision, ...rest } = pr(over);
  return { ...rest, kind: 'issue' };
};

test('an outside item nobody answered is unanswered once past the grace period', () => {
  const v = classify(pr(), [], OPTS);
  assert.equal(v.category, 'unanswered');
});

test('inside the grace period nothing is reported, however quiet', () => {
  const v = classify(pr({ createdAt: daysAgo(3), updatedAt: daysAgo(3) }), [], OPTS);
  assert.equal(v, null);
});

// This case used to assert null for both, which is the bug in #97: with one
// name on the maintainer list and that name on every open pull request, the
// check had nothing in scope and reported all clear over a 40 day stall.
test("a maintainer's own pull request is reported once past the grace period", () => {
  const v = classify(pr({ author: { login: 'bengunvl' } }), [], OPTS);
  assert.equal(v.category, 'maintainer_unmerged');
  assert.equal(
    classify(pr({ author: { login: 'BenGunvl' } }), [], OPTS).category,
    'maintainer_unmerged',
    'the maintainer list is matched case-insensitively',
  );
});

test("a maintainer's own pull request is quiet inside the grace period", () => {
  const fresh = pr({ author: { login: 'bengunvl' }, createdAt: daysAgo(3), updatedAt: daysAgo(3) });
  assert.equal(classify(fresh, [], OPTS), null);
});

// The exclusion that keeps the new rule from reporting the whole backlog every
// Monday. See WHY_MAINTAINER_PULL_REQUESTS.
test("a maintainer's own issue is still never reported, however old", () => {
  const old = issue({ author: { login: 'bengunvl' }, createdAt: daysAgo(400), updatedAt: daysAgo(400) });
  assert.equal(classify(old, [], OPTS), null);
});

test('a maintainer commenting on his own pull request does not silence it', () => {
  // The mirror of WHY_NOT_JUST_ACTIVITY: his own comment resets updatedAt, and
  // the rule is open-and-old, so it reports anyway.
  const v = classify(
    pr({ author: { login: 'bengunvl' }, createdAt: daysAgo(49), updatedAt: daysAgo(1) }),
    ['bengunvl'],
    OPTS,
  );
  assert.equal(v.category, 'maintainer_unmerged');
  assert.ok(v.age >= 49);
  assert.ok(v.idle < OPTS.graceDays, 'idle time alone would have called this healthy');
});

test('an outside pull request is unaffected by the maintainer rule', () => {
  // Approval still wins for an outside contribution; the new category must not
  // swallow the three rules that were already here.
  const v = classify(
    pr({ createdAt: daysAgo(12), updatedAt: daysAgo(2), reviewDecision: 'APPROVED' }),
    ['bengunvl'],
    OPTS,
  );
  assert.equal(v.category, 'approved_unmerged');
});

test('maintainer_unmerged is not counted as an outside contribution', () => {
  assert.ok(CATEGORIES.includes('maintainer_unmerged'));
  assert.ok(!OUTSIDE_CATEGORIES.includes('maintainer_unmerged'));
  for (const c of OUTSIDE_CATEGORIES) assert.ok(CATEGORIES.includes(c));
});

test('bots are not contributors', () => {
  assert.equal(classify(pr({ author: { login: 'dependabot[bot]' } }), [], OPTS), null);
  assert.equal(classify(pr({ author: { login: 'renovate' } }), [], OPTS), null);
  assert.ok(isBot('some-bot'));
  assert.ok(!isBot('bengunvl'));
});

test('a reply from a non-maintainer does not count as an answer', () => {
  const v = classify(pr(), ['another-outsider'], OPTS);
  assert.equal(v.category, 'unanswered');
});

// The regression this change exists for.
test('approved and unmerged is reported even when a reviewer just commented', () => {
  // spec#70 on 12 September 2026: open twelve days, five approving reviews,
  // updatedAt two days old because the most recent review had just landed.
  const v = classify(
    pr({ createdAt: daysAgo(12), updatedAt: daysAgo(2), reviewDecision: 'APPROVED' }),
    ['bengunvl'],
    OPTS,
  );
  assert.equal(v.category, 'approved_unmerged');
  assert.ok(v.age >= 12);
  assert.ok(v.idle < OPTS.graceDays, 'the point is that idle time alone would have missed this');
});

test('an idle-time rule alone would have missed that case', () => {
  // Same item, asking only the question the old check could ask.
  const item = pr({ createdAt: daysAgo(12), updatedAt: daysAgo(2), reviewDecision: 'APPROVED' });
  const idle = (NOW - new Date(item.updatedAt)) / 86400000;
  assert.ok(idle < OPTS.graceDays);
});

test('changes requested is the contributor\'s turn, not a neglected merge', () => {
  const v = classify(
    pr({ createdAt: daysAgo(12), updatedAt: daysAgo(2), reviewDecision: 'CHANGES_REQUESTED' }),
    ['bengunvl'],
    OPTS,
  );
  assert.equal(v, null);
});

test('changes requested that then goes silent is still caught as stalled', () => {
  const v = classify(
    pr({ createdAt: daysAgo(40), updatedAt: daysAgo(30), reviewDecision: 'CHANGES_REQUESTED' }),
    ['bengunvl'],
    OPTS,
  );
  assert.equal(v.category, 'stalled');
});

test('an answered thread that goes still is stalled', () => {
  const v = classify(issue({ createdAt: daysAgo(30), updatedAt: daysAgo(20) }), ['bengunvl'], OPTS);
  assert.equal(v.category, 'stalled');
});

test('an answered thread still in active back and forth is quiet', () => {
  const v = classify(issue({ createdAt: daysAgo(30), updatedAt: daysAgo(1) }), ['bengunvl'], OPTS);
  assert.equal(v, null);
});

test('issues are never reported as approved_unmerged', () => {
  const v = classify(
    issue({ createdAt: daysAgo(12), updatedAt: daysAgo(1), reviewDecision: 'APPROVED' }),
    ['bengunvl'],
    OPTS,
  );
  assert.equal(v, null);
});

test('unanswered wins over the other two when nobody has replied at all', () => {
  const v = classify(
    pr({ createdAt: daysAgo(40), updatedAt: daysAgo(40), reviewDecision: 'APPROVED' }),
    [],
    OPTS,
  );
  assert.equal(v.category, 'unanswered');
});

test('a missing updatedAt falls back to age rather than throwing', () => {
  const v = classify(issue({ createdAt: daysAgo(30), updatedAt: undefined }), ['bengunvl'], OPTS);
  assert.equal(v.category, 'stalled');
});

test('triage groups by category and sorts each group oldest first', () => {
  const items = [
    pr({ number: 1, createdAt: daysAgo(9), updatedAt: daysAgo(9) }),
    pr({ number: 2, createdAt: daysAgo(30), updatedAt: daysAgo(30) }),
    pr({ number: 3, createdAt: daysAgo(12), updatedAt: daysAgo(2), reviewDecision: 'APPROVED' }),
    pr({ number: 4, author: { login: 'bengunvl' } }),
  ];
  const replied = new Set([3]);
  const groups = triage(items, (i) => (replied.has(i.number) ? ['bengunvl'] : []), OPTS);

  assert.deepEqual(groups.get('unanswered').map((i) => i.number), [2, 1]);
  assert.deepEqual(groups.get('approved_unmerged').map((i) => i.number), [3]);
  assert.deepEqual(groups.get('stalled').map((i) => i.number), []);
  assert.deepEqual([...groups.keys()], CATEGORIES);
});

test('a healthy set produces no findings at all', () => {
  const items = [
    pr({ number: 1, createdAt: daysAgo(2), updatedAt: daysAgo(1) }),
    // His own, but not yet past the grace period. The 90 day version this
    // fixture used to carry is a finding now, which is the point of #97.
    pr({ number: 2, author: { login: 'bengunvl' }, createdAt: daysAgo(2), updatedAt: daysAgo(2) }),
    issue({ number: 3, createdAt: daysAgo(30), updatedAt: daysAgo(1) }),
    issue({ number: 4, author: { login: 'bengunvl' }, createdAt: daysAgo(90), updatedAt: daysAgo(90) }),
  ];
  const groups = triage(items, () => ['bengunvl'], OPTS);
  assert.equal(CATEGORIES.reduce((n, c) => n + groups.get(c).length, 0), 0);
});


// ---------------------------------------------------------------------------
// Approval derived from reviews.
//
// reviewDecision is null wherever the base branch does not require review,
// which is the case in every repository this check scans. These cover the rule
// working off the reviews instead, which is the only reason it fires at all
// here. See WHY_NOT_REVIEW_DECISION_ALONE in steward-decide.mjs.

test('approversFromReviews takes the latest state per reviewer', () => {
  assert.deepEqual(approversFromReviews([{ login: 'a', state: 'APPROVED' }]), ['a']);
  // Approved, then withdrawn.
  assert.deepEqual(
    approversFromReviews([
      { login: 'a', state: 'APPROVED' },
      { login: 'a', state: 'CHANGES_REQUESTED' },
    ]),
    [],
  );
  // Withdrawn, then approved again. This is spec#70's real sequence.
  assert.deepEqual(
    approversFromReviews([
      { login: 'a', state: 'APPROVED' },
      { login: 'a', state: 'CHANGES_REQUESTED' },
      { login: 'a', state: 'APPROVED' },
    ]),
    ['a'],
  );
});

test('a COMMENTED review does not withdraw a standing approval', () => {
  // The reviewer posting a status update is exactly what kept resetting
  // updatedAt on spec#70, so it must not also clear the approval.
  assert.deepEqual(
    approversFromReviews([
      { login: 'a', state: 'APPROVED' },
      { login: 'a', state: 'COMMENTED' },
      { login: 'a', state: 'COMMENTED' },
    ]),
    ['a'],
  );
});

test('normalizeActivity accepts a bare login array', () => {
  assert.deepEqual(normalizeActivity(['a']), { logins: ['a'], approvedBy: [] });
  assert.deepEqual(normalizeActivity({ logins: ['a'], approvedBy: ['a'] }), {
    logins: ['a'],
    approvedBy: ['a'],
  });
  assert.deepEqual(normalizeActivity(undefined), { logins: [], approvedBy: [] });
});

// The regression that this second pass exists for.
test('approved_unmerged fires on a standing approval when reviewDecision is null', () => {
  // spec#70 as it actually stood on 19 September 2026: 19 days open, approval
  // standing, updatedAt 4 days old because a maintainer comment reset it, and
  // reviewDecision null because main requires 0 approving reviews.
  const v = classify(
    pr({ createdAt: daysAgo(19), updatedAt: daysAgo(4), reviewDecision: null }),
    { logins: ['bengunvl'], approvedBy: ['bengunvl'] },
    OPTS,
  );
  assert.equal(v.category, 'approved_unmerged');
  assert.ok(v.idle < OPTS.graceDays, 'stalled would not have reached it either');
});

test('a reviewDecision-only rule would have missed that case', () => {
  const item = pr({ createdAt: daysAgo(19), updatedAt: daysAgo(4), reviewDecision: null });
  assert.notEqual(item.reviewDecision, 'APPROVED');
});

test('an approval from a non-maintainer does not count', () => {
  const v = classify(
    pr({ createdAt: daysAgo(19), updatedAt: daysAgo(4), reviewDecision: null }),
    { logins: ['bengunvl'], approvedBy: ['some-passerby'] },
    OPTS,
  );
  assert.equal(v, null, 'only a maintainer approval means the merge is ours to make');
});

test('an approval withdrawn by a later change request is not approved_unmerged', () => {
  const reviews = [
    { login: 'bengunvl', state: 'APPROVED' },
    { login: 'bengunvl', state: 'CHANGES_REQUESTED' },
  ];
  const v = classify(
    pr({ createdAt: daysAgo(19), updatedAt: daysAgo(4), reviewDecision: null }),
    { logins: ['bengunvl'], approvedBy: approversFromReviews(reviews) },
    OPTS,
  );
  assert.equal(v, null);
});

test('triage still works when the lookup returns the richer activity shape', () => {
  const items = [
    pr({ number: 70, createdAt: daysAgo(19), updatedAt: daysAgo(4), reviewDecision: null }),
    pr({ number: 74, createdAt: daysAgo(15), updatedAt: daysAgo(4), reviewDecision: null }),
  ];
  const groups = triage(
    items,
    () => ({ logins: ['bengunvl'], approvedBy: ['bengunvl'] }),
    OPTS,
  );
  assert.deepEqual(groups.get('approved_unmerged').map((i) => i.number), [70, 74]);
  assert.deepEqual(groups.get('unanswered'), []);
  assert.deepEqual(groups.get('stalled'), []);
});

/**
 * shouldFail is the exit code, and the exit code is the alert. The case that
 * matters is the third one: for six weeks every Monday mail was the
 * maintainer's own backlog, which meant a genuine adoption rise would have
 * arrived looking exactly like the mail nobody had needed to open since
 * November.
 */

const emptyGroups = () => new Map(CATEGORIES.map((c) => [c, []]));

const groupsWith = (category, n = 1) => {
  const g = emptyGroups();
  g.set(category, Array.from({ length: n }, (_, i) => ({ number: i + 1 })));
  return g;
};

test('no findings at all does not fail the run', () => {
  assert.equal(shouldFail(emptyGroups()), false);
});

test('a backlog of the maintainer own pull requests does not fail the run', () => {
  assert.equal(
    shouldFail(groupsWith('maintainer_unmerged', 8)),
    false,
    'his own unmerged work is permanent by nature, so it cannot own the alert channel',
  );
});

test('every outside category fails the run on its own', () => {
  for (const category of OUTSIDE_CATEGORIES) {
    assert.equal(shouldFail(groupsWith(category)), true, `${category} should alarm`);
  }
});

test('one outside contribution alarms even beside a large own backlog', () => {
  const g = groupsWith('maintainer_unmerged', 8);
  g.set('unanswered', [{ number: 99 }]);
  assert.equal(shouldFail(g), true);
});

test('shouldFail tolerates a map missing a category rather than throwing', () => {
  assert.equal(shouldFail(new Map()), false);
});
