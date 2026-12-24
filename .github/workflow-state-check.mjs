#!/usr/bin/env node
/**
 * Fails when a workflow that is supposed to be watching has stopped running.
 *
 * GitHub switches off a scheduled workflow in a public repository after 60
 * days with no repository activity, and tells nobody. The run list is no help,
 * because the last recorded run succeeded; the Actions tab reads as healthy
 * right up to the point where the suite stopped running. Two repositories were
 * found in exactly that state in November 2026 and neither the Steward nor any
 * surface a maintainer would check said so. See #110, and
 * WHY_THIS_CHECK_EXISTS in workflow-state-decide.mjs.
 *
 * This file is the fetching half and the reporting half. Every rule about what
 * counts as switched off lives in .github/workflow-state-decide.mjs, away from
 * the network, so it can be tested against fixed readings. Same split as
 * steward-check.mjs and adoption-check.mjs, for the same reason.
 *
 * Two API calls per repository, needing the actions: read and contents: read
 * scopes and no secrets: the workflow listing, and the default branch's
 * .github/workflows listing, because a workflow whose file is gone is still
 * reported as active. See #131 and WHY_THE_PATH_IS_CHECKED_AND_NOT_ONLY_THE
 * _STATE in workflow-state-decide.mjs.
 *
 * Exit 1 makes GitHub email the repository owner. Nothing is posted publicly.
 */

import { execFileSync } from 'node:child_process';

import { reposFromEnv } from './repos.mjs';
import {
  reviewWorkflowStates, countFindings, CATEGORIES, HEADINGS, GUIDANCE,
} from './workflow-state-decide.mjs';

const repos = reposFromEnv();

/**
 * Read one repository's workflow listing.
 *
 * A failure is returned rather than thrown, because the report has to be able
 * to say which repositories it did not manage to read. Exiting on the first
 * error would hide the state of every repository behind it, and swallowing the
 * error would report them all as healthy. See WHY_AN_UNREADABLE_REPOSITORY_IS
 * _A_FINDING in workflow-state-decide.mjs.
 */
function readWorkflows(repo) {
  try {
    const out = execFileSync('gh', [
      'api', '--paginate', `repos/${repo}/actions/workflows`,
      '--jq', '.workflows[] | [.name, .state, .path] | @tsv',
    ], { encoding: 'utf8' });

    const workflows = out
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [name, state, path] = line.split('\t');
        return { name, state, path };
      });

    return { repo, workflows, ...readWorkflowPaths(repo) };
  } catch (err) {
    const detail = (err?.stderr || err?.message || String(err)).toString().trim();
    return { repo, error: detail.split('\n').filter(Boolean).pop() || 'unknown error' };
  }
}

/**
 * Read the workflow files actually present on the default branch.
 *
 * Returns { paths } when the listing was read and { pathsError } when it was
 * not, never silence. Assuming every path is present on a failed read is the
 * #95 mistake applied to the one field this check added in order to stop
 * trusting the state alone.
 *
 * A 404 is an answer rather than a failure: the directory is absent on the
 * default branch, so nothing it would have contained exists, and any workflow
 * the Actions API still lists for this repository names a file that is gone.
 * That is reported as an empty listing, which is what it is.
 */
function readWorkflowPaths(repo) {
  try {
    const out = execFileSync('gh', [
      'api', '--paginate', `repos/${repo}/contents/.github/workflows`,
      '--jq', '.[].path',
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

    return { paths: out.split('\n').filter(Boolean) };
  } catch (err) {
    const detail = (err?.stderr || err?.message || String(err)).toString().trim();
    if (/\b404\b|not found/i.test(detail)) return { paths: [] };
    return { pathsError: detail.split('\n').filter(Boolean).pop() || 'unknown error' };
  }
}

const readings = repos.map(readWorkflows);
const groups = reviewWorkflowStates(readings);

const counted = readings.filter((r) => !r.error).length;
console.log(
  `Read workflow state for ${counted} of ${repos.length} repo(s): ${repos.join(', ')}`,
);

if (countFindings(groups) === 0) {
  console.log('Every workflow under watch is active.');
  process.exit(0);
}

console.error(`\n${countFindings(groups)} finding(s):\n`);
for (const category of CATEGORIES) {
  const list = groups.get(category);
  if (list.length === 0) continue;
  console.error(`${HEADINGS[category]} (${list.length})`);
  console.error(`  ${GUIDANCE[category]}\n`);
  for (const f of list) {
    if (category === 'off' || category === 'orphaned') {
      console.error(`  ${f.state}  ${f.repo}  ${f.name}`);
      if (f.path) console.error(`       ${f.path}`);
      console.error(`       https://github.com/${f.repo}/actions\n`);
    } else if (category === 'unreadable' || category === 'unverified_paths') {
      console.error(`  ${f.repo}`);
      console.error(`       ${f.reason}\n`);
    } else {
      console.error(`  ${f.repo}`);
      console.error(`       https://github.com/${f.repo}/actions\n`);
    }
  }
}

// Enabling a workflow again is a manual step. It is worth saying every time
// there is one to enable, because the intuitive fix is to merge the
// repository's heartbeat pull request, and a merge does not switch a disabled
// workflow back on. Where the disabled workflow also produces a required
// status check, it gates the merge of its own fix, which is how #110 was
// found. Printed only when something is actually switched off: an orphaned
// workflow is already on as far as GitHub is concerned, and telling someone to
// enable it would send them looking for a switch that is not there.
if (groups.get('off').length > 0) {
  console.error(
    'A workflow in a disabled state runs on no trigger. Enabling it is a manual step, and merging does not do it.',
  );
}
process.exit(1);
