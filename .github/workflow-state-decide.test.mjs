/**
 * Tests for the automation check's decision logic.
 *
 * These run with no network and no gh CLI, which is why the rules were split
 * out of workflow-state-check.mjs. The cases that matter most are the two the
 * check exists to stop repeating:
 *
 *   "a state this check has never heard of is reported, not passed"  (#95)
 *   "a repository whose listing failed is reported as unread"        (#95)
 *
 * and the real reading that started it, in "the November 2026 state of the
 * org is reported as two switched off workflows" (#110).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  reviewWorkflowStates, countFindings, isRunning, describeState, acceptedEntries,
  CATEGORIES, NOTE_CATEGORIES, HEADINGS, GUIDANCE, RUNNING_STATE,
} from './workflow-state-decide.mjs';

const wf = (over = {}) => ({
  name: 'CI', state: 'active', path: '.github/workflows/ci.yml', ...over,
});

test('an active workflow is not a finding', () => {
  const groups = reviewWorkflowStates([
    { repo: 'org/a', workflows: [wf()] },
  ]);
  assert.equal(countFindings(groups), 0);
});

test('disabled_inactivity is reported, in the API\'s own words', () => {
  const groups = reviewWorkflowStates([
    { repo: 'org/a', workflows: [wf({ state: 'disabled_inactivity' })] },
  ]);
  const off = groups.get('off');
  assert.equal(off.length, 1);
  assert.equal(off[0].state, 'disabled_inactivity');
  assert.equal(off[0].repo, 'org/a');
  assert.equal(off[0].name, 'CI');
});

test('disabled_manually and disabled_fork are reported too', () => {
  const groups = reviewWorkflowStates([
    { repo: 'org/a', workflows: [wf({ name: 'M', state: 'disabled_manually' })] },
    { repo: 'org/b', workflows: [wf({ name: 'F', state: 'disabled_fork' })] },
  ]);
  assert.deepEqual(groups.get('off').map((o) => o.state),
    ['disabled_manually', 'disabled_fork']);
});

// The #95 lesson, inverted rule. A new state must not read as healthy.
test('a state this check has never heard of is reported, not passed', () => {
  const groups = reviewWorkflowStates([
    { repo: 'org/a', workflows: [wf({ state: 'disabled_by_some_future_rule' })] },
  ]);
  assert.equal(groups.get('off').length, 1);
  assert.equal(groups.get('off')[0].state, 'disabled_by_some_future_rule');
});

test('a missing or blank state is reported as unknown rather than guessed at', () => {
  const groups = reviewWorkflowStates([
    { repo: 'org/a', workflows: [{ name: 'X' }] },
    { repo: 'org/b', workflows: [wf({ name: 'Y', state: '   ' })] },
  ]);
  assert.deepEqual(groups.get('off').map((o) => o.state), ['unknown', 'unknown']);
});

// The other #95 lesson. A failed read is a finding, never a clean bill.
test('a repository whose listing failed is reported as unread', () => {
  const groups = reviewWorkflowStates([
    { repo: 'org/a', error: 'HTTP 429 rate limited' },
    { repo: 'org/b', workflows: [wf()] },
  ]);
  assert.equal(groups.get('unreadable').length, 1);
  assert.equal(groups.get('unreadable')[0].repo, 'org/a');
  assert.match(groups.get('unreadable')[0].reason, /429/);
  assert.equal(countFindings(groups), 1);
});

test('an unreadable repository is not also counted as bare', () => {
  const groups = reviewWorkflowStates([{ repo: 'org/a', error: 'boom' }]);
  assert.equal(groups.get('bare').length, 0);
  assert.equal(groups.get('unreadable').length, 1);
});

test('a repository with no workflows is reported separately from a disabled one', () => {
  const groups = reviewWorkflowStates([
    { repo: 'org/a', workflows: [] },
    { repo: 'org/b', workflows: [wf({ state: 'disabled_inactivity' })] },
  ]);
  assert.deepEqual(groups.get('bare').map((b) => b.repo), ['org/a']);
  assert.deepEqual(groups.get('off').map((o) => o.repo), ['org/b']);
  assert.equal(countFindings(groups), 2);
});

test('a repository reporting neither workflows nor an error counts as bare', () => {
  const groups = reviewWorkflowStates([{ repo: 'org/a' }]);
  assert.deepEqual(groups.get('bare').map((b) => b.repo), ['org/a']);
});

test('one repository can contribute more than one switched off workflow', () => {
  const groups = reviewWorkflowStates([
    {
      repo: 'org/a',
      workflows: [
        wf({ name: 'CI', state: 'disabled_inactivity' }),
        wf({ name: 'Nightly', state: 'disabled_manually' }),
        wf({ name: 'Release', state: 'active' }),
      ],
    },
  ]);
  assert.deepEqual(groups.get('off').map((o) => o.name), ['CI', 'Nightly']);
});

test('output is sorted by repository then workflow name, so two runs match', () => {
  const readings = [
    { repo: 'org/z', workflows: [wf({ name: 'B', state: 'off_a' })] },
    { repo: 'org/a', workflows: [wf({ name: 'Z', state: 'off_b' }), wf({ name: 'A', state: 'off_c' })] },
  ];
  const first = reviewWorkflowStates(readings).get('off').map((o) => `${o.repo}:${o.name}`);
  const second = reviewWorkflowStates([...readings].reverse()).get('off').map((o) => `${o.repo}:${o.name}`);
  assert.deepEqual(first, ['org/a:A', 'org/a:Z', 'org/z:B']);
  assert.deepEqual(first, second);
});

test('an empty reading list is no findings rather than an error', () => {
  const groups = reviewWorkflowStates([]);
  assert.equal(countFindings(groups), 0);
  // The groups now carry the note categories alongside the counted ones, and
  // the order still matters: both halves of the report walk these keys.
  assert.deepEqual([...groups.keys()], [...CATEGORIES, ...NOTE_CATEGORIES]);
});

test('a missing reading list is no findings rather than a crash', () => {
  assert.equal(countFindings(reviewWorkflowStates()), 0);
});

test('every category carries a heading and a line of guidance', () => {
  for (const c of CATEGORIES) {
    assert.ok(HEADINGS[c], `no heading for ${c}`);
    assert.ok(GUIDANCE[c], `no guidance for ${c}`);
  }
});

test('isRunning and describeState agree on the one running state', () => {
  assert.equal(RUNNING_STATE, 'active');
  assert.ok(isRunning({ state: 'active' }));
  assert.ok(!isRunning({ state: 'disabled_inactivity' }));
  assert.ok(!isRunning({}));
  assert.ok(!isRunning(undefined));
  assert.equal(describeState('  active  '), 'active');
  assert.equal(describeState(null), 'unknown');
  assert.equal(describeState(7), 'unknown');
});

// The reading that started this, from #110, as a regression guard.
test('the November 2026 state of the org is reported as two switched off workflows', () => {
  const groups = reviewWorkflowStates([
    { repo: 'contextpassport/spec', workflows: [wf({ name: 'Spec CI' }), wf({ name: 'Steward' })] },
    { repo: 'contextpassport/python', workflows: [wf()] },
    { repo: 'contextpassport/typescript', workflows: [wf()] },
    { repo: 'contextpassport/conformance-tests', workflows: [wf({ name: 'Conformance', state: 'disabled_inactivity' })] },
    { repo: 'contextpassport/verifiable-agent-template', workflows: [wf({ state: 'disabled_inactivity' })] },
    { repo: 'contextpassport/tinker-provenance', workflows: [wf()] },
  ]);
  assert.equal(countFindings(groups), 2);
  assert.deepEqual(groups.get('off').map((o) => `${o.repo} ${o.name}`), [
    'contextpassport/conformance-tests Conformance',
    'contextpassport/verifiable-agent-template CI',
  ]);
});

// #131. The path cases. A workflow the Actions API calls active, whose file is
// not on the default branch, runs on nothing.

test('a reading that supplies no listing draws no path judgement', () => {
  const groups = reviewWorkflowStates([
    { repo: 'org/a', workflows: [wf({ path: '.github/workflows/gone.yml' })] },
  ]);
  assert.equal(countFindings(groups), 0);
});

test('an active workflow whose file is on the default branch is not a finding', () => {
  const groups = reviewWorkflowStates([
    { repo: 'org/a', workflows: [wf()], paths: ['.github/workflows/ci.yml'] },
  ]);
  assert.equal(countFindings(groups), 0);
});

test('an active workflow with no file on the default branch is reported as orphaned', () => {
  const groups = reviewWorkflowStates([
    {
      repo: 'org/a',
      workflows: [wf(), wf({ name: 'Probe', path: '.github/workflows/probe.yml' })],
      paths: ['.github/workflows/ci.yml'],
    },
  ]);
  assert.equal(countFindings(groups), 1);
  const orphaned = groups.get('orphaned');
  assert.equal(orphaned.length, 1);
  assert.equal(orphaned[0].name, 'Probe');
  assert.equal(orphaned[0].path, '.github/workflows/probe.yml');
  assert.equal(orphaned[0].state, 'active');
  assert.equal(groups.get('off').length, 0);
});

// An empty listing is an answer, not a missing one: the directory is absent on
// the default branch, so every file it would have held is gone.
test('an empty default branch listing orphans every active workflow', () => {
  const groups = reviewWorkflowStates([
    { repo: 'org/a', workflows: [wf()], paths: [] },
  ]);
  assert.equal(groups.get('orphaned').length, 1);
});

// A switched off workflow is already reported as off. Saying it twice would
// make one broken workflow read as two findings.
test('a switched off workflow with no file is reported once, as off', () => {
  const groups = reviewWorkflowStates([
    {
      repo: 'org/a',
      workflows: [wf({ state: 'disabled_inactivity', path: '.github/workflows/gone.yml' })],
      paths: [],
    },
  ]);
  assert.equal(countFindings(groups), 1);
  assert.equal(groups.get('off').length, 1);
  assert.equal(groups.get('orphaned').length, 0);
});

// The #95 lesson, applied to the field this check added in order to stop
// trusting the state alone. A listing that could not be read is not a listing
// in which every path was found.
test('a default branch listing that failed is reported, not assumed away', () => {
  const groups = reviewWorkflowStates([
    { repo: 'org/a', workflows: [wf()], pathsError: 'HTTP 429' },
  ]);
  assert.equal(countFindings(groups), 1);
  assert.equal(groups.get('unverified_paths').length, 1);
  assert.equal(groups.get('unverified_paths')[0].repo, 'org/a');
  assert.equal(groups.get('unverified_paths')[0].reason, 'HTTP 429');
  assert.equal(groups.get('orphaned').length, 0);
});

// A reading with no path says nothing either way, so it is not evidence that
// the file is missing.
test('an active workflow carrying no path is not orphaned on that account', () => {
  const groups = reviewWorkflowStates([
    { repo: 'org/a', workflows: [wf({ path: '' })], paths: ['.github/workflows/ci.yml'] },
  ]);
  assert.equal(groups.get('orphaned').length, 0);
});

// The reading that started #131, as a regression guard.
test('the December 2026 state of spec is reported as one orphaned workflow', () => {
  const groups = reviewWorkflowStates([
    {
      repo: 'contextpassport/spec',
      workflows: [
        wf({ name: 'Spec CI' }),
        wf({ name: 'Published schema', path: '.github/workflows/published-schema.yml' }),
        wf({ name: 'Steward token probe', path: '.github/workflows/steward-token-probe.yml' }),
        wf({ name: 'Steward', path: '.github/workflows/steward.yml' }),
      ],
      paths: [
        '.github/workflows/ci.yml',
        '.github/workflows/published-schema.yml',
        '.github/workflows/steward.yml',
      ],
    },
  ]);
  assert.equal(countFindings(groups), 1);
  assert.deepEqual(groups.get('orphaned').map((o) => o.name), ['Steward token probe']);
});

test('every new category carries a heading and a line of guidance', () => {
  for (const category of ['orphaned', 'unverified_paths']) {
    assert.ok(CATEGORIES.includes(category));
    assert.ok(HEADINGS[category]);
    assert.ok(GUIDANCE[category]);
  }
});

// --- Acknowledged orphan entries -------------------------------------------
//
// The case these exist for: an orphan nobody can act on failed the run every
// week, through the same channel that carries the adoption alarm. Accepting it
// has to stop the failure without weakening it for anything unaccepted.

const PROBE = {
  repo: 'contextpassport/spec',
  name: 'Steward token probe',
  path: '.github/workflows/steward-token-probe.yml',
  reason: 'Never merged, cannot be deleted.',
};

const specReading = (extra = []) => ({
  repo: 'contextpassport/spec',
  workflows: [
    wf({ name: 'Spec CI', path: '.github/workflows/ci.yml' }),
    wf({ name: 'Steward token probe', path: '.github/workflows/steward-token-probe.yml' }),
    ...extra,
  ],
  paths: ['.github/workflows/ci.yml'],
});

test('an accepted orphan is a note and not a finding', () => {
  const groups = reviewWorkflowStates([specReading()], { accepted: [PROBE] });
  assert.equal(countFindings(groups), 0);
  assert.equal(groups.get('orphaned').length, 0);
  assert.deepEqual(groups.get('accepted').map((a) => a.name), ['Steward token probe']);
  assert.equal(groups.get('accepted')[0].reason, 'Never merged, cannot be deleted.');
});

test('the same reading without the acknowledgement still fails', () => {
  const groups = reviewWorkflowStates([specReading()]);
  assert.equal(countFindings(groups), 1);
  assert.deepEqual(groups.get('orphaned').map((o) => o.name), ['Steward token probe']);
});

// The alarm has to survive the change, or accepting one entry has quietly
// bought silence for every entry after it.
test('an orphan that was not acknowledged is still a finding alongside one that was', () => {
  const groups = reviewWorkflowStates([
    specReading([wf({ name: 'Gone', path: '.github/workflows/gone.yml' })]),
  ], { accepted: [PROBE] });
  assert.equal(countFindings(groups), 1);
  assert.deepEqual(groups.get('orphaned').map((o) => o.name), ['Gone']);
  assert.deepEqual(groups.get('accepted').map((a) => a.name), ['Steward token probe']);
});

test('an acknowledgement is matched on repository as well as path', () => {
  const groups = reviewWorkflowStates([
    { ...specReading(), repo: 'contextpassport/python' },
  ], { accepted: [PROBE] });
  assert.equal(groups.get('orphaned').length, 1);
  assert.equal(groups.get('orphaned')[0].repo, 'contextpassport/python');
  assert.equal(groups.get('accepted').length, 0);
});

test('acknowledging an orphan does not acknowledge a switched off workflow', () => {
  const groups = reviewWorkflowStates([{
    repo: 'contextpassport/spec',
    workflows: [wf({
      name: 'Steward token probe',
      state: 'disabled_inactivity',
      path: '.github/workflows/steward-token-probe.yml',
    })],
    paths: [],
  }], { accepted: [PROBE] });
  assert.equal(countFindings(groups), 1);
  assert.equal(groups.get('off').length, 1);
  assert.equal(groups.get('accepted').length, 0);
});

test('an acknowledgement that matches nothing is a note, not a finding', () => {
  const groups = reviewWorkflowStates([{
    repo: 'contextpassport/spec',
    workflows: [wf({ name: 'Spec CI', path: '.github/workflows/ci.yml' })],
    paths: ['.github/workflows/ci.yml'],
  }], { accepted: [PROBE] });
  assert.equal(countFindings(groups), 0);
  assert.deepEqual(groups.get('stale_acceptances').map((e) => e.name), ['Steward token probe']);
});

// The #95 lesson, applied to the field this change adds. A rate limit must not
// turn a live acknowledgement into a stale one.
test('an unread repository does not make its acknowledgement stale', () => {
  const groups = reviewWorkflowStates([
    { repo: 'contextpassport/spec', error: 'HTTP 429' },
  ], { accepted: [PROBE] });
  assert.equal(groups.get('stale_acceptances').length, 0);
});

test('an unread default branch listing does not make its acknowledgement stale', () => {
  const groups = reviewWorkflowStates([{
    repo: 'contextpassport/spec',
    workflows: [wf({ name: 'Spec CI', path: '.github/workflows/ci.yml' })],
    pathsError: 'HTTP 429',
  }], { accepted: [PROBE] });
  assert.equal(groups.get('stale_acceptances').length, 0);
});

test('a repository named by no reading at all is not judged stale', () => {
  const groups = reviewWorkflowStates([{
    repo: 'contextpassport/python',
    workflows: [wf({ path: '.github/workflows/ci.yml' })],
    paths: ['.github/workflows/ci.yml'],
  }], { accepted: [PROBE] });
  assert.equal(groups.get('stale_acceptances').length, 0);
});

// An acknowledgement with a field missing would match on nothing, and a blank
// key would match every orphan that also carried a blank. Dropped instead.
test('acknowledgements missing a repo or a path are ignored', () => {
  assert.deepEqual(acceptedEntries({ accepted: [
    { repo: 'org/a' },
    { path: '.github/workflows/x.yml' },
    { repo: '  ', path: '  ' },
    PROBE,
  ] }).map((e) => e.name), ['Steward token probe']);
});

test('an empty or absent acknowledgement list accepts nothing', () => {
  for (const source of [undefined, [], {}, { accepted: [] }, null]) {
    assert.equal(acceptedEntries(source).length, 0);
    assert.equal(countFindings(reviewWorkflowStates([specReading()], source)), 1);
  }
});

test('a bare array of acknowledgements is read as well as the wrapped form', () => {
  const groups = reviewWorkflowStates([specReading()], [PROBE]);
  assert.equal(countFindings(groups), 0);
  assert.equal(groups.get('accepted').length, 1);
});

test('every note category carries a heading and a line of guidance', () => {
  for (const category of NOTE_CATEGORIES) {
    assert.equal(typeof HEADINGS[category], 'string');
    assert.ok(HEADINGS[category].length > 0);
    assert.equal(typeof GUIDANCE[category], 'string');
    assert.ok(GUIDANCE[category].length > 0);
  }
});

// countFindings walks CATEGORIES, so a note category added to that list would
// fail the run over the very thing it was added to stop failing over.
test('note categories are kept out of the counted categories', () => {
  for (const category of NOTE_CATEGORIES) {
    assert.ok(!CATEGORIES.includes(category));
  }
});

test('the December 2026 state of spec, once accepted, is a clean run', () => {
  const groups = reviewWorkflowStates([{
    repo: 'contextpassport/spec',
    workflows: [
      wf({ name: 'Spec CI', path: '.github/workflows/ci.yml' }),
      wf({ name: 'Published schema', path: '.github/workflows/published-schema.yml' }),
      wf({ name: 'Steward token probe', path: '.github/workflows/steward-token-probe.yml' }),
      wf({ name: 'Steward', path: '.github/workflows/steward.yml' }),
    ],
    paths: [
      '.github/workflows/ci.yml',
      '.github/workflows/published-schema.yml',
      '.github/workflows/steward.yml',
    ],
  }], { accepted: [PROBE] });
  assert.equal(countFindings(groups), 0);
  assert.equal(groups.get('accepted').length, 1);
  assert.equal(groups.get('stale_acceptances').length, 0);
});
