# Human Baseline Before Google AI Review

Frozen on 2026-07-30 UTC, before any Google AI audit of this candidate.

Repository baseline: `e3497ebc0726d020f42698dc598df683abe914c1`

## Scope

Candidate flow:

`generateExampleResponsesAction` in
`apps/web/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/actions.ts`.

This document separates observations made by human/static review from hypotheses
that still require executable evidence. It must not be amended to make later AI
output appear novel; corrections belong in a separate adjudication record.

## Directly observed in source

1. The action applies a rate limit keyed by `ctx.user.id`.
2. It reads the survey response count and rejects when the count is greater than
   zero.
3. It generates the entire example dataset before beginning persistence.
4. It creates or reuses a tag.
5. It persists each example response sequentially:
   - create `Display`;
   - call `createResponseWithQuotaEvaluation`;
   - create the tag relation;
   - update the response `createdAt`.
6. Each call to `createResponseWithQuotaEvaluation` opens its own Prisma
   transaction for that response and its quota evaluation.
7. The action does not wrap the complete dataset persistence in one transaction.
8. Additional impression-only displays are inserted after all responses.
9. The next invocation is rejected after any response exists.
10. Formbricks already uses PostgreSQL row locks for other survey lifecycle
    operations.

## Human hypotheses known before Google AI

### H1 — Partial persistence

If a database operation fails after at least one response has committed, earlier
responses and displays may remain while the action returns an error.

Status: plausible, not reproduced.

### H2 — Retry becomes unavailable

If H1 occurs, the next invocation may be rejected by the non-zero response
count.

Status: follows from source if H1 is reproduced; user impact not demonstrated.

### H3 — Cross-user check-then-act race

Two authorized users have different rate-limit keys. Both may observe zero
responses before either starts persistence and may each generate and commit a
dataset.

Status: plausible, not reproduced against PostgreSQL.

### H4 — Duplicate external AI cost

If H3 occurs, two model calls may be paid before database coordination rejects
or accepts either result.

Status: plausible, not measured.

### H5 — A transaction alone may not prevent duplicate model calls

Moving only the persistence loop into a transaction can provide all-or-nothing
writes but does not coordinate work performed before that transaction.

Status: architectural reasoning, not yet used to select a fix.

### H6 — Durable coordination may be required

If the product invariant includes one concurrent generation per survey across
multiple application instances, a database-backed claim/reservation may be
needed. Crash recovery, lease expiry, fencing tokens and stale workers were
already discussed by the human reviewers.

Status: possible design family, explicitly not approved for implementation.

### H7 — Real response or archive during model generation

The survey can potentially change after the pre-generation checks and before
synthetic persistence. A final validation may be necessary.

Status: known human hypothesis, not reproduced.

## Unknowns

- Whether fault injection actually leaves rows behind in the current build.
- Exact residual rows across Response, Display, TagsOnResponses and quota links.
- Whether the UI retry is blocked after a partial failure.
- Whether two real PostgreSQL connections produce a duplicate dataset.
- Whether foreign-key locking changes the expected interleaving.
- Cost, tokens and latency of duplicate provider calls.
- Whether maintainers consider single-flight generation a required invariant.
- Whether a transaction-only fix is sufficient.
- Whether any coordination record or lease is proportional.
- Whether Sentry telemetry exposes information that changes the chosen design.

## Product invariants to test, not assume

- A failed generation attempt should not leave an unusable partial dataset.
- Synthetic responses should not be added to a survey that gained a real
  response while generation was running.
- Concurrent collaborators should not create duplicate synthetic datasets.
- A recoverable infrastructure failure should not permanently prevent retry.

## Prohibited claims before evidence

- “Production data corruption”
- “Exactly once”
- “Gemini found the bug”
- “Sentry found the bug”
- “The fix requires a lease”
- “The feature always creates twenty responses”
- Any production frequency, cost or affected-user estimate

