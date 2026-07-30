# Product Contract Audit

Audited on 2026-07-30 UTC against repository baseline
`e3497ebc0726d020f42698dc598df683abe914c1` and the merged implementation PR
`formbricks/formbricks#8151`.

## User-visible contract

- The feature is offered only when a survey has no responses.
- The original PR says one click persists a complete set of example responses
  so the user can inspect realistic analytics.
- A successful action reports the complete `createdCount`.
- The generic failure copy says: "Couldn't generate example responses. Please
  try again."
- Once any response exists, the action rejects another generation attempt.
- The disabled-state copy then says the user must reset the survey to try.
- Reset deletes all responses and displays for the survey, not only rows from a
  failed synthetic generation attempt.

## Persistence contract observed in code

- The generated dataset is a logical batch, but the action has no batch-level
  transaction.
- Each response and its quota evaluation commit in an independent transaction.
- Display creation, tag attachment and response timestamp update occur outside
  that per-response transaction.
- The summary reads all committed responses and displays; it has no notion of a
  generation attempt or incomplete synthetic batch.

## Review-history finding

CodeRabbit raised the non-atomic empty-survey check in PR #8151 on
2026-05-27. The author replied "not needed" on 2026-06-01. The bot deferred
because the per-user rate limit narrowed the single-user window and it judged
same-survey, multi-user concurrency unlikely.

Consequences for this investigation:

- Cross-user concurrency is a known, explicitly deferred concern, not a novel
  discovery. It can support impact or defense-in-depth but should not be the
  headline claim.
- The rate limit is keyed by user and therefore does not serialize two
  collaborators. Our PostgreSQL experiment supplies evidence the review thread
  did not have: both generation calls run, then one action rejects with `P2002`
  at the tag upsert.
- Neither the PR description nor its review comments identified batch partial
  persistence, orphan-like displays, or retry being blocked after partial
  persistence. Those remain the stronger primary candidate.

## Current verdict

The partial-write scenario contradicts the complete-batch and retry experience
described above. It is not merely a speculative race:

1. a deterministic third-response failure returns an error;
2. two responses and three displays remain committed;
3. those rows are normal analytics inputs;
4. immediate retry is rejected because the survey is no longer empty.

Still unproven:

- production frequency;
- which real database/provider failures can interrupt each boundary;
- whether quota links can be left in a misleading partial state;
- whether maintainers want batch atomicity strongly enough to accept the
  eventual fix;
- whether a real response arriving during generation changes the correct
  design.

