#!/usr/bin/env node
/**
 * Watches for the first sign that somebody outside this project is actually
 * using Context Passport, and says so the moment it happens.
 *
 * The hard problem with a CC0 standard is that adoption is invisible by
 * design. Nobody signs up, nobody logs in, and there is no server to count.
 * Package download counts do not fill the gap: at low volume they are almost
 * entirely mirrors, CI and bots, so they look healthy while nothing is
 * happening. A package nobody uses still shows dozens of pulls a month.
 *
 * So this tracks signals that require a human to have done something:
 *
 *   records      someone committed a Context Passport record to a public repo.
 *                The strongest signal there is, because a record only exists if
 *                the format was used. Matched on the $schema URL AND
 *                integrity_hash together: the URL alone also appears in schema
 *                catalogues, and being listed in a catalogue is distribution,
 *                not usage. That false positive was live for one run, caused by
 *                our own SchemaStore entry being merged.
 *   python / ts  someone imported a reference SDK in a public repo.
 *   tinker       someone recorded a fine-tuning run. The namespaced event type
 *                is what makes this findable: a generic "commit" is
 *                indistinguishable from every other passport in the world,
 *                whereas "tinker.finetune_started" appears only where somebody
 *                actually recorded one. This is the argument for namespacing
 *                custom event types generally, not just here.
 *   forks_<repo>, stars_<repo>
 *                per repository. Weaker than a code hit, but a fork is a
 *                deliberate act and the repo prefix tells the owner which one moved.
 *
 * Every code query above matches text that exists only because somebody used
 * Context Passport: the schema URL, an SDK import path, a namespaced event
 * type. That is not a stylistic preference, it is the one rule this file has:
 *
 *   If a stranger can trip a signal without using this format, the signal is
 *   measuring something else.
 *
 * A fifth query, `mcp`, was removed on 2026-09-23 for breaking it four times
 * (#67, #76, #87). It searched for a third party package that emits passports,
 * first by tool name and then by package name, and so matched any repository
 * that indexes npm or the MCP registry. Every one of its hits was a registry
 * mirror or a security scanner; it produced four false positives and no true
 * ones, and the population able to trip it was growing while the population of
 * actual users stayed at zero. Narrowing the query never helped, because
 * precision was not the broken part: the signal was one step removed from the
 * thing being measured even when it was right. Somebody installing a server
 * that can emit passports is not somebody who used the format, and if they
 * then use it, `records` catches them directly, because the record carries the
 * schema URL.
 *
 * So: do not add a signal that matches somebody else's name. A tripwire whose
 * false positive rate rises over time will be ignored before it is ever right,
 * and the alert this file exists to deliver is one that must be read the first
 * time it fires.
 *
 * State lives in .github/adoption.json, which deliberately carries no
 * timestamp: it should change only when a signal changes, so its git history
 * reads as a log of adoption rather than a weekly no-op commit. When the run
 * last happened is in the Actions history.
 *
 * The run FAILS when a signal rises,
 * which makes GitHub email the repository owner. That is deliberate: the
 * first real user is the single most important event in this project's life,
 * and it should not arrive as a line in a log nobody reads.
 *
 * Falling counts are recorded but never alarm. A deleted repo is not news.
 *
 * A signal that could not be measured is not the same as a signal that is
 * zero, and the run must never let the two look alike. Code search is limited
 * per token rather than per workflow, so a run can arrive at a window another
 * job already spent; when that happens the query is retried once after the
 * back off GitHub names, and if it still fails the signal is reported as
 * `unknown` and named in the summary. The bare "No change." is reserved for a
 * run that actually looked at everything. Before this, four rate-limited
 * searches were reported by being left out of the report, so a run that
 * evaluated no code query at all printed a complete-looking list and exited 0
 * (#89).
 *
 * Reporting a gap truthfully is not the same as not having one. Two things
 * close it. A 429 names the window it is refusing on, and the run follows that
 * window for as long as it can afford to, rather than waiting once and giving
 * up: waiting once is what lost all four code signals on 2 November 2026, when
 * the windows still being named on the final attempts were 23s, 13s, 13s and
 * 14s and roughly 750s of the allowance was unspent. And where a window is
 * genuinely too long to sit through (735s, advertised twice that day), the run
 * settles and takes a second pass, because the quota reopens on its own clock
 * rather than the one the 429 advertises.
 *
 * Neither changes what happens when the gap survives: an unmeasured signal is
 * still `unknown`, still named, and still exits 0. Whether an unreadable
 * `records` ought to fail the run instead is a question about the alerting
 * contract and is open in #95.
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

import {
  parseBackoffSeconds,
  reportLines,
  noChangeLines,
  planSecondPass,
  allowRetryWait,
  remainingSkipped,
} from './adoption-decide.mjs';
import { reposFromEnv } from './repos.mjs';

const STATE = '.github/adoption.json';

// How long a single rate-limited query may wait for the window GitHub asks
// for, and how much waiting the whole run may do. The rule is that a single
// wait is allowed a little more than the longest back off observed in the wild,
// and no more. That was 583s when these caps were first set (#89), which put
// the single wait at 660s.
//
// The wild has since moved past it. Every scheduled run from 23 November 2026
// onward has been told to wait 735s or 736s, and 660s is below that by enough
// that the run never waits at all: on 23 November it lost `records` and
// `typescript`, on 30 November `python`, and on 7 December `typescript` and
// `tinker`, each to a window it was refusing to follow rather than one it
// could not afford. `records` is the strongest signal this file has, and it
// went unread in two of those three runs. So the single wait now sits a little
// above 736s, by the same rule, against the same kind of evidence.
//
// The total budget matters because the quota is per token and shared: if four
// queries are all told to wait ten minutes, the fix for the first wait is
// usually the fix for all four, and a run that sat through each of them in
// turn would be worse than the gap it was closing. So the total allows one
// full window of this size and the short waits around it, not four of them.
// Worst case is a weekly run that spends about seventeen minutes waiting,
// which a weekly schedule can afford and a missed first user cannot.
//
// Overridable the same way REPOS is, so the waiting can be exercised by hand
// without sitting through thirteen minutes of it. A junk value falls back to the
// default rather than becoming NaN, which would compare false against every
// limit and so quietly remove the cap it was setting.
const seconds = (value, fallback) => {
  if (value == null || String(value).trim() === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};
const MAX_BACKOFF_SECONDS = seconds(process.env.MAX_BACKOFF_SECONDS, 780);
const MAX_TOTAL_BACKOFF_SECONDS = seconds(process.env.MAX_TOTAL_BACKOFF_SECONDS, 1020);
// How long the second pass settles before re-reading the signals the first
// pass could not. Deliberately far short of the back off a 429 advertises:
// the point of coming back is that the window reopens on its own clock, and
// two minutes was measured as enough twice (#95). Overridable like the two
// above so the pass can be exercised without sitting through it.
const SECOND_PASS_SETTLE_SECONDS = seconds(process.env.SECOND_PASS_SETTLE_SECONDS, 60);
// How many times one query may be attempted before the signal is given up on.
// The caps above bound how long the run waits; this bounds how many times it
// comes back, so a window that renews itself every few seconds cannot hold a
// signal forever. Four was chosen against the run of 2 November 2026, where
// every signal was readable on its third or fourth attempt.
const positiveInt = (value, fallback) => {
  const n = Math.trunc(seconds(value, fallback));
  return n >= 1 ? n : fallback;
};
const MAX_SEARCH_ATTEMPTS = positiveInt(process.env.MAX_SEARCH_ATTEMPTS, 4);
let backoffSpent = 0;
const repos = reposFromEnv();

// Queries chosen to be specific enough that a hit is real. Broad ones like
// `"schema_version": "2.0"` return thousands of unrelated files and are
// useless as a tripwire. Each of these matches text that only appears where
// somebody used this format; see the rule in the header before adding one.
const CODE_QUERIES = {
  records: '"contextpassport.com/schema" "integrity_hash"',
  python: '"from context_passport import"',
  typescript: '"@contextpassport/core"',
  tinker: '"tinker.finetune_started"',
};

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8' });
}

// Everything gh said when it failed. The 429 back off is on stderr, not in
// the Error message, so a message-only read finds nothing to wait for.
function ghErrorText(e) {
  return [e?.stderr, e?.stdout, e?.message]
    .map((part) => (part == null ? '' : String(part)))
    .join('\n');
}

// One code search, no retry and no interpretation. Separate from
// codeSearchCount so the second pass can make a bare attempt without
// re-entering the back off machinery below. Throws on any gh failure; both
// callers decide what that means.
function searchCount(query) {
  return Number(
    gh(['api', '-X', 'GET', 'search/code', '--raw-field', `q=${query}`, '--jq', '.total_count']).trim(),
  );
}

/**
 * Count matches for one code query, following the back off GitHub names for as
 * long as the run can afford to.
 *
 * Code search is limited per token, not per workflow, so a run can arrive at a
 * window another job already spent. The 7s spacing between calls does nothing
 * about that: it cannot open a window that is closed for reasons outside the
 * run. Waiting for the window GitHub names can, and GitHub names it precisely.
 *
 * This used to wait once and then give up. That discarded affordable windows:
 * on 2 November 2026 all four signals were lost after their second attempt was
 * told to wait 23s, 13s, 13s and 14s, with roughly 750s of the allowance
 * unspent. So it now keeps following windows while allowRetryWait says yes,
 * which it stops saying once this signal has used its attempts, the window is
 * longer than any single wait may be, or the run's total allowance is spent.
 *
 * Returns null when the count could not be established, which the caller
 * records as unmeasured. Still null rather than 0: a transient API problem
 * must never read as adoption vanishing.
 */
function codeSearchCount(query, name) {
  for (let attemptsUsed = 1; ; attemptsUsed++) {
    try {
      const count = searchCount(query);
      if (attemptsUsed > 1) console.error(`  ${name}: measured on attempt ${attemptsUsed}`);
      return count;
    } catch (e) {
      const allowed = allowRetryWait({
        wait: parseBackoffSeconds(ghErrorText(e)),
        backoffSpent,
        attemptsUsed,
        maxAttempts: MAX_SEARCH_ATTEMPTS,
        maxBackoffSeconds: MAX_BACKOFF_SECONDS,
        maxTotalBackoffSeconds: MAX_TOTAL_BACKOFF_SECONDS,
      });
      if (allowed.wait === null) {
        console.error(`  ${name}: ${allowed.reason}`);
        return null;
      }
      console.error(
        `  ${name}: ${allowed.reason}, then trying again` +
          ` (attempt ${attemptsUsed + 1} of ${MAX_SEARCH_ATTEMPTS})`,
      );
      backoffSpent += allowed.wait;
      pause((allowed.wait + 1) * 1000);
    }
  }
}

function codeSearchRepos(query) {
  try {
    const out = gh([
      'api', '-X', 'GET', 'search/code', '--raw-field', `q=${query}`,
      '--jq', '[.items[]?.repository.full_name] | unique | join(", ")',
    ]);
    return out.trim();
  } catch {
    return '';
  }
}

function repoStats() {
  const stats = {};
  for (const repo of repos) {
    const short = repo.split('/')[1];
    try {
      const out = gh(['api', `repos/${repo}`, '--jq', '{forks: .forks_count, stars: .stargazers_count}']);
      const { forks, stars } = JSON.parse(out);
      stats[`forks_${short}`] = forks;
      stats[`stars_${short}`] = stars;
    } catch {
      // A single failed lookup must not erase the baseline for other repos.
    }
  }
  return stats;
}

// ---------------------------------------------------------------- gather

const current = {};
const foundIn = {};
// Signals whose query could not be evaluated. Tracked so the report can say
// so. Before #89 the only record of a skip was a console.log in the middle of
// a run judged by its exit code, and a skipped signal then vanished from the
// report rather than appearing as a gap in it.
let skipped = [];

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

for (const [name, query] of Object.entries(CODE_QUERIES)) {
  // GitHub's code search API allows roughly 10 requests a minute. A weekly
  // run is nowhere near that, but spacing the calls keeps a manual re-run
  // from 403ing, which would otherwise look like every signal going quiet.
  //
  // This spacing is not what protects against a 429. The quota is per token
  // and already partly spent when the job starts; see codeSearchCount.
  pause(7000);
  const count = codeSearchCount(query, name);
  if (count === null) {
    console.error(`  ${name}: not measured this run`);
    skipped.push(name);
    continue;
  }
  current[name] = count;
  if (count > 0) foundIn[name] = codeSearchRepos(query);
}

Object.assign(current, repoStats());

// ----------------------------------------------------------- second pass
//
// Come back once for whatever the first pass could not read, after letting the
// quota window settle. The point of coming back is that the window reopens on
// its own clock rather than the one a 429 advertises, and the advertised
// figure is the worst case rather than the wait actually needed. Coming back a
// couple of minutes later is what was measured to work, in #95 and again on
// 12 October 2026. The fork and star lookups above have already run, so some
// of the settle is time this run was spending anyway.
//
// Each signal is then read with the same budgeted loop the first pass uses, so
// the two passes cannot disagree about when a window is worth following. They
// did disagree until 2 November 2026: this pass carried its own copy of the
// rule that permitted exactly one wait, and gave up on windows of 23s, 13s,
// 13s and 14s with most of the run's allowance unspent.
//
// What bounds the cost is unchanged: every wait is charged to the same running
// total the first pass draws on, so the run cannot exceed the allowance it was
// already keeping, and the attempt cap stops a renewing window holding a
// signal indefinitely.
const plan = planSecondPass({
  skipped,
  backoffSpent,
  maxTotalBackoffSeconds: MAX_TOTAL_BACKOFF_SECONDS,
  settleSeconds: SECOND_PASS_SETTLE_SECONDS,
});

if (plan.retry.length > 0) {
  console.error(
    `\nSecond pass: ${plan.reason}. Settling ${plan.waitSeconds}s, then re-reading: ${plan.retry.join(', ')}`,
  );
  pause(plan.waitSeconds * 1000);

  const recovered = [];
  for (const name of plan.retry) {
    pause(7000);
    // The same budgeted loop the first pass uses. The second pass used to
    // carry its own copy of the rule, which allowed it exactly one wait, and
    // so lost signals whose window was still being named in single digits.
    const count = codeSearchCount(CODE_QUERIES[name], name);
    if (count === null) {
      console.error(`  ${name}: still unmeasured after the second pass`);
      continue;
    }
    current[name] = count;
    if (count > 0) foundIn[name] = codeSearchRepos(CODE_QUERIES[name]);
    recovered.push(name);
    console.error(`  ${name}: measured on the second pass`);
  }

  // A recovered signal must leave the skip list, or the report would print
  // `unknown` over a count the run is holding. That is #89 inverted, and it
  // would be just as untrue.
  skipped = remainingSkipped(skipped, recovered);
  if (skipped.length === 0) console.error('  second pass closed every gap');
}

const previous = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {};
const before = previous.signals || {};

// ----------------------------------------------------------------- report

// Report every signal that was supposed to be measured, including the ones
// that were not. Iterating `current` alone is what made a run covering only
// forks and stars print as a complete list (#89): a skipped signal was not
// shown as unknown, it was absent, and absence looks like nothing to see.
const names = [...Object.keys(CODE_QUERIES), ...Object.keys(current).filter((k) => !(k in CODE_QUERIES))];

console.log('\nAdoption signals\n');
for (const line of reportLines({ names, current, before, skipped })) console.log(line);

const risen = Object.entries(current).filter(([k, v]) => before[k] !== undefined && v > before[k]);
const firstEver = Object.entries(current).filter(
  ([k, v]) => v > 0 && (before[k] === undefined || before[k] === 0) && k in CODE_QUERIES,
);

// Merge over the previous state rather than replacing it. A rate-limited or
// failed search leaves its key out of `current`, and writing that directly
// would erase the baseline for that signal, so a later run would have nothing
// to compare the first real hit against.
const merged = { ...before, ...current };

writeFileSync(
  STATE,
  JSON.stringify({ signals: merged }, null, 2) + '\n',
);

if (firstEver.length === 0 && risen.length === 0) {
  const { lines, complete } = noChangeLines(skipped);
  // A run that measured everything says so on stdout. A run with a gap in it
  // says that on stderr, so it survives into the step summary a reader
  // actually sees rather than sitting in the middle of the log.
  for (const line of lines) (complete ? console.log : console.error)(line);
  process.exit(0);
}

console.error('\n' + '='.repeat(60));
if (firstEver.length) {
  console.error('\nFIRST EXTERNAL USE DETECTED\n');
  for (const [k, v] of firstEver) {
    console.error(`  ${k}: ${v} hit(s) where there were none`);
    if (foundIn[k]) console.error(`    ${foundIn[k]}`);
  }
  console.error('\nSomebody is using this. Worth finding out who, and asking what');
  console.error('they needed it for.');
}
if (risen.length) {
  console.error('\nRisen since last check:');
  for (const [k, v] of risen) console.error(`  ${k}: ${before[k]} -> ${v}`);
}
console.error('\n' + 'To acknowledge this and stop the weekly alert,');
console.error('commit the new numbers into .github/adoption.json:');
console.error('  ' + JSON.stringify(merged));
console.error('\n' + '='.repeat(60) + '\n');
process.exit(1);
