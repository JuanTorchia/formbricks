# Baseline Experiment Protocol

## Gate 1 — Partial persistence

Inject a deterministic failure at a selected persistence step on unmodified
production logic. Record:

- action result;
- expected generated response count;
- committed Response count;
- committed Display count;
- tag and tag-link counts;
- quota-link count;
- result of an immediate retry.

Pass condition: the action returns an error and at least one earlier write
survives.

## Gate 2 — Cross-user concurrency

Execute the action-equivalent persistence path from two independent database
connections after synchronizing both immediately after the zero-count check.
Use a mocked dataset generator so the experiment tests concurrency without
external cost.

Record:

- number of generation calls admitted;
- number of datasets committed;
- rows by dataset marker;
- lock waits and transaction results.

Pass condition: both invocations commit or the current implementation otherwise
violates a documented invariant.

## Gate 3 — Impact

Demonstrate from the supported user flow:

- whether retry is rejected;
- whether analytics expose the partial/duplicate rows;
- whether reset is the only recovery;
- which related data is deleted by reset.

## Gate 4 — Sentry baseline

Capture the unfixed behavior in `bugsmash-local`:

- error event;
- trace correlated to the event;
- GenAI span with recording of inputs and outputs disabled;
- structured counts without raw survey content or identifiers;
- database evidence correlated using an opaque experiment run ID.

The telemetry must precede fix design and must answer a question not already
settled by static inspection.

## Gate 5 — Google AI audit

Only after the human baseline and Sentry evidence are committed:

1. provide sanitized code and evidence;
2. withhold the known design ideas listed in `human-baseline.md`;
3. request structured failure scenarios;
4. adjudicate every scenario;
5. convert only new, valid findings into tests.

## Stop conditions

- Gate 1 fails: downgrade or abandon the candidate.
- Gate 1 passes but Gate 2 fails: consider transaction-only designs.
- Neither Sentry nor Google AI changes a decision: do not target the respective
  sponsor category.
- Required fix becomes a general workflow platform: return to candidate
  selection.

