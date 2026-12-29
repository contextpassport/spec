# Changelog

All notable changes to the Context Passport specification are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
This file tracks the **specification**, not the reference SDKs, which version
independently and keep their own changelogs. Entries dated before 2.0.1 take
their date from the publication of the corresponding reference implementations,
because the specification was not separately tagged until 2.0.1.

A note on version numbers. The **specification** version is two-part and
appears in every record's `schema_version` field: `1.0`, then `2.0`. Publication
releases of this repository are three-part and add a patch component: `2.0.1` is
the 2.0 specification, republished with better examples, tooling and prose. A
patch release never changes a hashed byte, so a record written against `2.0`
verifies identically under every `2.0.x` publication.

A note on what counts as a breaking change here. This format exists so that a
record written by one implementation verifies in another, years later. So the
compatibility surface is the **bytes that get hashed**, not just the field
list. A change that leaves every field intact but alters serialization is
breaking, which is exactly what happened in 2.0.

## [Unreleased]

### Added

- `schema/v2-chain.json`: JSON Schema for an array of one or more v2 records,
  so SchemaStore (and editors that consult it) can validate `*.passports.json`
  chain files the same way `*.passport.json` already maps to `schema/v2.json`
  (#66). Shape only — linkage still needs a hash walk.

### Changed

- SPEC.md: `pattern` constraints in JSON Schema files are now explicitly
  documented as ECMA-262 regex per JSON Schema semantics, including the `$`
  end-of-string rule that rejects `"commit\n"` in ECMA-262 but accepts it in
  Python `re.match` / `re.search` — a record could otherwise pass one
  conforming verifier and fail another on the same bytes. No schema or
  hashed-byte change.

### Fixed

- The automation check failed every weekly Steward run over an orphaned
  workflow entry that nobody could act on. `Steward token probe` only ever
  existed on a branch that was never merged, and GitHub keeps the Actions
  entry for any workflow that has run once, so there was no file to restore
  and no entry to delete. The check already named accepting the stale entry as
  a remedy (#131) but gave no way to do it. An entry can now be acknowledged in
  `.github/accepted-workflow-entries.json`, with the reason recorded alongside
  it, and an acknowledged entry is reported as a note instead of counted as a
  finding. Anything not acknowledged still fails, a switched off workflow
  cannot be acknowledged at all, and an acknowledgement that stops matching is
  reported so the list does not rot. This matters beyond the one entry: the
  adoption alarm reaches the owner as a failed scheduled run and an email from
  GitHub, so a check that is permanently red makes the one piece of news this
  project is waiting for look like the noise next to it.
- `package-lock.json` was out of sync with `package.json`, so `npm ci` failed
  on a clean checkout (#79, fixed in #83). CI never noticed because every job
  installed by naming packages with `--no-save`, which reads nothing from the
  lockfile. Both jobs now run `npm ci`, so the lockfile is exercised on every
  run and the dependency list lives only in `package.json`.
- The adoption check alarmed four times on repositories that had never used
  this format (#67, #76, #87). Every one was a registry mirror or a security
  scanner that indexes npm, tripped by the `mcp` signal, which searched for a
  third party package name rather than for anything belonging to this project.
  That signal is removed. The four that remain each match text that exists
  only where somebody used Context Passport, and the rule they follow is now
  stated in the file so a fifth proxy signal does not get added later.
- The contribution check reported success while two outside pull requests sat
  approved and unmerged for twelve and eight days (#85). It asked only whether
  a maintainer had ever replied, so the first reply silenced an item for good.
  It now reports three shapes separately: nobody answered, approved and never
  merged, and answered then left. Approval is read from the reviews themselves
  rather than from `reviewDecision`, which GitHub leaves null wherever the base
  branch does not require review, as `main` does not here; keying on it would
  have left the check reporting the two pull requests it was written to catch
  as healthy. The decision logic moved to `.github/steward-decide.mjs` and is
  covered by tests that need no network, so a future change to it can be run
  rather than only reasoned about.
- The adoption check could report a clean run having measured nothing (#89). Code
  search is rate limited per token rather than per workflow, so a run could
  arrive at a window another job had already spent; a rate-limited query was
  then reported by being left out of the report entirely. One run had all four
  code queries fail, printed a complete-looking list of forks and stars, said
  `No change.` and exited 0. A reader could only have caught it by counting the
  lines they expected against the lines that were there. A failed query is now
  retried once after the back off GitHub names, which was measured as enough to
  clear it; a query that still fails is printed as `unknown` with its last known
  value, and a run with any gap in it no longer says `No change.` The waiting is
  bounded per query and per run so a long back off cannot stretch the job.
  Baselines are still never overwritten by a failed query, and a rate limit
  still does not fail the run: it is not adoption news. The report and back off
  logic moved to `.github/adoption-decide.mjs` and is covered by tests that need
  no network.
- The adoption check reported an unreadable signal truthfully but did nothing to
  read it (#95). The back off a rate-limited code search advertises was 583s in
  #89 and 735s in #95, both at or beyond the cap a single query is allowed to
  wait, so on a real rate limit the retry added for #89 declines and the signal
  goes `unknown`. Two runs in 24 hours each failed to read signals they exist to
  read, and because an unmeasured signal exits 0 the workflow succeeded and no
  email was sent, so a week in which `records` could not be read was
  indistinguishable from a week in which it was read and was zero. The run now
  takes one second pass over whatever it could not measure, after the fork and
  star lookups, settling 60s first. That is the remedy the file already
  documented and that a manual re-dispatch was twice measured to achieve, now
  taken automatically. A signal recovered on the second pass is reported as its
  count rather than as a gap. Nothing else changes: a gap that survives is still
  `unknown`, still named, and still exits 0, and whether an unreadable `records`
  ought to fail the run instead is a separate question about the alerting
  contract, left open in #95.

## [2.0.1] - 2026-08-28

Specification 2.0 republished. No normative change: sections 3 and 4 are
untouched, no hashed byte differs, and a record written against 2.0 verifies
identically here. This is the first release of this repository to be tagged and
archived, which is the reason it exists.

### Added

- Worked examples for all five compliance event types: `consent`, `override`,
  `escalate`, `redact` and `audit`. The compliance types are the ones
  regulated users care about most and previously had nothing to copy from.
  `override` and `escalate` are two-record chains, because both only mean
  something next to the decision they act on.
- `tools/generate-compliance-examples.py`, which produces those files with the
  Python reference SDK so their integrity hashes are real rather than
  hand-written.
- `tools/validate-examples.mjs` and CI to run it. It recomputes every hash from
  the payload rather than checking that hashes look well-formed, because a
  record can satisfy every schema constraint while carrying hashes that do not
  correspond to its own payload.
- A runnable Anthropic SDK integration example, exercised by CI in an offline
  mode that needs no API key.
- `docs/quickstart.md`, a five-minute path from install to a verified chain
  and a demonstrated tamper detection.
- A weekly steward workflow that reports outside contributions left without a
  maintainer reply.
- §3.5, a non-normative file naming convention: `<name>.passport.json` for a
  single record and `<name>.passports.json` for a chain. It exists so editor
  tooling can recognise a passport without being configured to, which a
  convention no more specific than `*.json` cannot do. It carries no weight in
  verification: the hashes cover the payload and the parent, never the filename.
- `.zenodo.json`, so that a tagged release is archived with citable metadata
  rather than whatever Zenodo infers from the repository.

Nothing in this section changes the wire format. Records written against 2.0
are unaffected.

### Changed

- `schema/v2.json`: `event.type` now carries the pattern
  `^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$`, enforcing as validation the shape
  §3.3 always described: lowercase letters/digits/underscore segments joined
  by dots (#35). Not breaking under this file's definition — no hashed bytes
  change and every specified type matches — but records from implementations
  that ignored the naming guidance may now fail schema validation.
- §2.6 now says custom event types SHOULD be prefixed with a namespace, matching
  §3.3's keyword and mechanism language, instead of requiring that new event
  types MUST be namespaced. The fifteen specified types remain conforming
  without a namespace; custom fields and vendor extensions stay MUST (#38). Not
  breaking under this file's definition — no hashed bytes change and no
  previously conforming record becomes non-conforming.
- §6 previously said this specification required no IANA action. It now states
  the intended vendor-tree media type registration,
  `application/vnd.contextpassport+json`. The vendor tree is the honest tree
  while the specification is published only here; the standards tree asks for a
  permanent specification this one cannot yet claim. Until registration
  completes, `application/json` remains correct for transport.
- The 17 published examples were renamed to the convention §3.5 recommends, and
  `tools/generate-compliance-examples.py` now emits those names.
- `GOVERNANCE.md`: the two-maintainer approval threshold for substantive changes
  is now satisfiable while the project has fewer than two maintainers, by
  approval from every listed maintainer plus the full 14-day RFC window. As
  written, that threshold made every substantive change unmergeable by anyone,
  including the sole maintainer. The accommodation lapses automatically once a
  second maintainer is listed in `.github/CODEOWNERS`. The same section now
  states that reconciling a contradiction between two sections is editorial
  where no conforming implementation changes behaviour.

## [2.0] - 2026-05-19

### Changed

- **Canonical JSON is now [RFC 8785 (JCS)](https://datatracker.ietf.org/doc/html/rfc8785).**
  This governs `payload_hash`, `integrity_hash` and the signing envelope.
  Nothing else in the envelope changed: fields, schema, event types,
  `parent_id` linkage and the signing block are all identical to 1.0. Only the
  byte-level serialization rule moved.

  For payloads that are pure ASCII with integers inside
  `[-(2^53 - 1), 2^53 - 1]`, 1.x and 2.0 produce identical bytes and identical
  hashes, so those records need no migration. Payloads containing non-ASCII
  characters, emoji, floats, or integers outside the safe range hash
  differently under the two rules.

- `schema_version` is `"2.0"` and `$schema` points at
  `https://contextpassport.com/schema/v2.json`.

### Added

- A v1.x compatibility shim in both reference SDKs
  (`context_passport.compat.v1`, `@contextpassport/core/compat/v1`).
  `verify_chain` dispatches per record on `schema_version`, so mixed-version
  chains verify correctly and 1.x records stay verifiable indefinitely.
- An explicit numeric range constraint (SPEC.md 3.4.2). JCS specifies number
  serialization but cannot widen the range a host language can represent, so
  applications needing arbitrary-precision integers must encode them as
  strings.

### Deprecated

- The 1.x canonicalization algorithm for **new** records. It is retained in the
  compat shim solely so existing records remain verifiable. Do not re-hash 1.x
  records under 2.0 rules: that changes their hashes, breaks any signature over
  them, and breaks anything downstream that referenced the old hash.

Migration guide: [`docs/migrations/v1-to-v2.md`](docs/migrations/v1-to-v2.md).

## [1.0] - 2026-05-19

### Added

- Initial specification: the JSON envelope, field definitions, developer and
  compliance event types, the integrity computation, conformance levels, and
  the security considerations.
- `schema/v1.json`.
- Reference implementations in Python and TypeScript.

[Unreleased]: https://github.com/contextpassport/spec/compare/main...HEAD
