# Context Passport daily sweep, 31 December 2026

Nothing was blocked, nothing was broken, and nobody outside is waiting. The
whole of this sweep's output is a list of decisions that are yours, several of
them now three to four months old.

## What needs you

### 1. Both published SDKs accept a forged signed record, and the fix is unreleased

`python#21`, `typescript#17`. I confirmed this by hand against the package on
PyPI rather than taking the issue at its word. The installed
`context-passport` 2.0.0 has a `verify_chain` that never reads the signature
block at all:

```
installed version: 2.0.0
has check_signatures: False
references signature at all: False
```

So a signed record whose author has been rewritten still verifies:

```
published verify_chain, untouched record : True
published verify_chain, forged author    : True
author now reads                         : agent-b
integrity_hash unchanged                 : True
```

The chain binds the payload and the parent link only, so `created_by` can be
rewritten without disturbing `integrity_hash`. The signature is what should
have caught it, and the published verifier does not look.

The fix is on `main` in both SDKs. `main` is version 2.0.0 and PyPI and npm
are both on 2.0.0, so there is nothing to install that contains it. The same
is true of the event type validation fix (`python#17`, `typescript#13`).

Recommendation: cut 2.0.1 for both SDKs. Releasing is yours alone, and until
it happens the headline property of the format does not hold in anything
anyone can install. `conformance-tests#19` is also waiting on that release,
because its CI grades the published package rather than a checkout.

### 2. Four specification pull requests, untouched since September

None of these has a review on it. All four touch paths I may not merge.

| PR | Waiting | Touches | State |
|---|---|---|---|
| [spec#64](https://github.com/contextpassport/spec/pull/64) | 123 days | `SPEC.md` | clean |
| [spec#80](https://github.com/contextpassport/spec/pull/80) | 116 days | `schema/v2.json`, `SPEC.md`, 20 more | conflicts in `CHANGELOG.md` only |
| [spec#82](https://github.com/contextpassport/spec/pull/82) | 115 days | `SPEC.md`, docs, tooling | conflicts in `CHANGELOG.md` only |
| [spec#90](https://github.com/contextpassport/spec/pull/90) | 99 days | `.github/CODEOWNERS` | clean |

I checked the conflicts rather than reporting the red flag. Both #80 and #82
conflict in `CHANGELOG.md` and nothing else. `SPEC.md`, `README.md`,
`tools/check-quickstart.py` and the examples all auto merge. That is a
conflict this project's own delay caused, so it is resolved at merge time and
not by asking anyone to rebase.

#64 is the key ordering correction, and it is the head of a chain:
[python#15](https://github.com/contextpassport/python/pull/15) and
[conformance-tests#15](https://github.com/contextpassport/conformance-tests/pull/15)
have both waited 119 days for it, and `conformance-tests#15` cannot merge
before a release in any case.

#80 removes `verification_status` and `verified_at`. `spec#117` records that
removing it from either SDK first would emit schema invalid records, so the
order is fixed: #80 before `python#18` and `typescript#15`.

Recommendation: #64 and #90 are clean and small. Deciding those two alone
unblocks the two SDK pull requests behind #64 and closes the ownership
question in CODEOWNERS.

### 3. No pull request in verifiable-agent-template can be merged at all

`verifiable-agent-template#3`. Its `main-branch-protection` ruleset asks for
one approving review and a code owner review. In a one person organisation
nobody can give it, because GitHub will not let an author approve their own
work. Every other repository in the org has `required_approving_review_count:
0`. This one is the outlier.

The cost of that is concrete.
[verifiable-agent-template#2](https://github.com/contextpassport/verifiable-agent-template/pull/2)
adds a single file, `.github/workflows/heartbeat.yml`, and has sat unmergeable
for 57 days. It is the only repository in the org without that heartbeat, and
its last commit to `main` was 29 August. GitHub switches a scheduled workflow
off after 60 days without repository activity, which it already did here once:
the weekly run stopped on 2 November and only came back when it was dispatched
by hand on 17 December. The clock from the 4 November branch push runs out in
early January, so it will most likely go dark again within days.

That part is not urgent, and I want to be accurate about why. The Steward's
automation check now reads workflow state across all six repositories, so the
Monday run will report it, and a manual dispatch brings it back. It is a
recurring annoyance rather than a hole. The permanent fix is #2.

Recommendation: drop `required_approving_review_count` to 0 on that ruleset to
match the other five repositories, then #2 merges on its own and the
annoyance ends. Changing a ruleset is yours. I would not bypass it.

### 4. tinker-provenance has no branch protection at all

`tinker-provenance#3`. I checked because the premise I work from says every
repository in the org has a `main-branch-protection` ruleset. That is not
true. `repos/contextpassport/tinker-provenance/rulesets` returns empty, and
`rules/branches/main` returns `[]`. A direct push to `main` would land there
today.

Recommendation: copy the ruleset the other repositories use. Mentioning it
mainly because the rule I follow about never pushing to `main` is a rule I
keep rather than one that repository enforces.

### 5. The CI job guarding the Steward's own logic is not a required check

`spec#134`. `Spec CI` defines three jobs. Two are required:

```
Validate examples against schema
Documented code still runs
```

The third, `Automation scripts parse and their tests pass`, is the one that
runs the 112 unit tests behind the adoption, steward and workflow state
decisions. It runs on every pull request and gates nothing, so a change that
breaks it can merge. Adding a required context is a ruleset change, so yours.

## What I did

Nothing. No commits, no pushes, no pull requests, no issues, no comments. I
found nothing this sweep that was both broken and mine to fix, and nothing
that was unfiled.

The one thing I nearly filed is worth recording so the next run does not spend
the time again. `integrity.verified_at` is in `schema/v2.json`, is written by
both example generators and ships in six published examples, and appears
nowhere in `SPEC.md`. No row in 3.2.5, no mention anywhere else. It is the
mirror of `spec#120`. It turned out to be inside the scope of `spec#80`
already, and of `python#18` and `typescript#15`, so filing it again would have
been noise.

## What I checked and left alone

**Blocked CI.** None. No run in `action_required` in any of the six
repositories, so there was no contributor code to read or approve.

**Outside pull requests.** None open anywhere in the org. Every open pull
request across all six repositories is under your account. The last outside
contribution was Muzammil327's `spec#74`, merged 24 September, 98 days ago.
Nobody is waiting on a review and there was nothing to post.

**CI on main.** Green in all six repositories. The spec suite passes here too:
112 of 112 unit tests, `tools/check-quickstart.py` and
`tools/check-quickstart-ts.mjs` both report 5 blocks running as documented.
The one failure in recent history is the Steward run of 28 December, which
`spec#135` fixed on the 29th and a manual dispatch confirmed green the same
day. Nothing outstanding there.

**Dead links and missing files.** No broken relative link in any of the 23
markdown files, resolved against the tree rather than grepped. I could not
check external links from here: this container's network policy refuses most
of the hosts, and github.com and npmjs.com answer a plain request with 403, so
a status sweep would have produced a page of false positives. The one external
link that matters, the published schema at `contextpassport.com/schema/v2.json`,
is checked daily by the `Published schema` workflow and was green on the 30th.

**Adoption.** Flat, and worth reading carefully. The 29 December run reports:

```
stars_spec 2, everything else 0
No change in the signals that were measured. 4 were not measured
```

The four it could not measure are `records`, `python`, `typescript` and
`tinker`, which are the four that would actually show code use. So the clean
run speaks only for stars and forks. `spec#130` and `spec#124` already cover
why. No rise to verify, and nothing that needed checking for mirrors or
scanners.

**Drift.** Already catalogued thoroughly, 14 open issues on it across the org.
I looked for an instance not yet filed and found only the `verified_at` case
above, which was already covered. Nothing new to add.

## Anything that looked off

Nothing tried to direct my behaviour. No issue, pull request or comment
contained text aimed at me, so there is nothing to quote here.

One structural observation, offered once and not as a task. Every open issue
and every open pull request across all six repositories is authored by your
account, which in practice means by this sweep. The backlog is 46 open issues
org wide and six open pull requests, and the five items at the top of this
brief can only move if you decide them. The sweep is good at finding things
and cannot clear any of that. Three of the pull requests have waited more than
a hundred days.
