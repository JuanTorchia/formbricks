# Fix Validation

Date: 2026-08-07 UTC

## Selected invariant

Generating example responses is one logical persistence operation:

- either the complete synthetic dataset is committed;
- or no synthetic Response, Display, newly-created Tag, or TagsOnResponses row
  is committed.

Persistence must also revalidate the survey after model generation so a real
response, an archive operation, or another generated batch wins cleanly.

## Mechanism

Model generation remains outside the database transaction. Persistence then:

1. acquires a PostgreSQL `FOR NO KEY UPDATE` row lock on the Survey;
2. re-reads `archivedAt`;
3. re-counts responses;
4. loads stable survey, quota, and workspace/organization context once through
   that transaction;
5. writes the tag, 20 responses, their displays, quota links and response
   timestamps through the same transaction;
6. inserts all tag links in one bulk statement and adds the remaining
   impression-only displays before commit.

A dedicated example-response helper accepts an inseparable caller-owned
transaction and prevalidated context for this strict path. Its runtime contract
rejects partial or cross-survey contexts. The normal response helper keeps its
original one-argument API and self-managed, best-effort quota behavior.

The persistence transaction has an explicit 10-second timeout. Expiration is a
failure, not a partial success: PostgreSQL rolls the complete batch back.

This lock serializes competing example batches and survey updates without
conflicting with the `FOR KEY SHARE` lock used by normal response/display
foreign-key inserts. Concurrent callers can still complete duplicate model
work before one is rejected at the post-generation response-count check.

## PostgreSQL integration results

The four action-level scenarios use the real Formbricks PostgreSQL schema:

| Scenario | Result | Final synthetic state |
| --- | --- | --- |
| Failure injected while creating response 3 | action rejects; retry succeeds in the rate-limit-disabled harness | first attempt: 0 synthetic rows; retry: 20 responses, 22 displays, 1 tag, 20 tag links |
| Two collaborators pass the initial zero-count check | one succeeds; one gets `OperationNotAllowedError` | one complete dataset only |
| Real response arrives during model generation | generated batch rejected | the real response remains; 0 synthetic displays, tags, or links |
| Real response arrives while example persistence is paused | real insert completes without waiting for the batch | 20 synthetic responses plus the real response |
| Survey is archived during model generation | generated batch rejected | 0 synthetic rows |
| Full path with quota limit 2 | action succeeds | 20 responses; 2 `screenedIn`, then 18 `screenedOut` quota links |
| Real FK failure creating a quota link with the generated tag already present | action rejects with PostgreSQL `P2003` | 0 Response, Display, TagsOnResponses, or ResponseQuotaLink rows; preexisting Tag remains |
| Persistence exceeds its 10-second budget | action rejects with Prisma `P2028`; later retry succeeds in the rate-limit-disabled harness | timed-out attempt: 0 synthetic rows; retry: one complete dataset |

Command:

```bash
DATABASE_URL='postgresql://postgres:postgres@localhost:5432/formbricks_bugsmash?schema=public' \
  pnpm --filter @formbricks/web exec vitest run --config vitest.bugsmash.config.mts
```

Result:

```text
Test Files  2 passed (2)
Tests       8 passed (8)
```

The complete regression suite passed against the final candidate source files
after the candidate was rebased onto `origin/main` at `14766b9c`. The source
files and test files in this checkout were byte-identical to the 12 files in
candidate commit `c7c1701d`.

## Constrained-pool audit

The same full-path test was then run with:

```bash
DATABASE_URL='postgresql://postgres:postgres@localhost:5432/formbricks_bugsmash?schema=public&connection_limit=1' \
  pnpm --filter @formbricks/web exec vitest run --config vitest.bugsmash.config.mts \
  bugsmash/ai-example-responses-full-path.bugsmash.test.ts
```

Initial result: failed after 5.009 seconds with an expired interactive
transaction.

The outer transaction owns the only pool connection while response creation
still performs organization, workspace, quota and survey reads through the
global Prisma client. Those reads cannot acquire another connection. Increasing
the transaction timeout would only extend the wait and is not a valid fix for
this configuration.

The implementation was then revised to load required stable context once
through `tx`, after the Survey lock and state revalidation. No global Prisma
read remains on that context path.

Final full-path result with `connection_limit=1`:

```text
Test Files  1 passed (1)
Tests       2 passed (2)
```

The complete concurrency and failure suite requires two connections so that a
normal response can attempt its FK insert while example persistence is paused:

```text
Test Files  2 passed (2)
Tests       8 passed (8)
```

The full path uses real workspace/organization validation, display ownership,
v1 response persistence, quota lookup/evaluation, quota-link writes, and bulk
tag assignment.

Quota evaluation remains best-effort for existing response callers. The
prevalidated atomic context explicitly selects strict handling, so failures in
quota counting or link persistence are logged and rethrown to abort the outer
transaction. A PostgreSQL foreign-key violation during real quota-link creation
proves this path.

## Compatibility validation

Targeted unit tests cover existing behavior, transaction-aware loaders, and the
new caller-provided persistence context:

```text
Test Files  5 passed (5)
Tests       158 passed (158)
```

This compatibility run covers the five changed test files in the final
candidate. Earlier notes that counted seven files / 174 tests included two
additional unchanged service suites; that broader number is not used by the
DEV article.

Targeted ESLint over all changed production and test files completed with no
findings. `git diff --check` also completed cleanly.

The full web TypeScript check is intentionally not used as a release signal in
this WSL environment: the compiler exceeded its safe memory budget. Targeted
tests and lint cover the changed module boundaries without destabilizing the
host.

## Claims supported

- Mid-batch failure no longer leaves the tested partial dataset.
- The failed transaction no longer creates the persistent response-count block;
  production retry remains subject to the existing one-minute user rate-limit
  window.
- Concurrent persistence is serialized per survey.
- Normal response insertion is not blocked by the example-batch Survey lock.
- Survey ownership, archive state, and response count are revalidated after
  generation.
- Existing helper callers remain compatible.
- The production-sized path, including a matching quota, works with a
  one-connection Prisma pool.
- Stable survey/quota context is loaded after the lock, not before it.
- Quota capacity ordering is preserved across the generated batch.
- A database error during quota-link persistence aborts the complete synthetic
  batch.
- A transaction timeout aborts the complete synthetic batch, and a later retry
  can succeed.
- A preexisting generated-response tag is not removed by rollback.
- The atomic context cannot be used without its transaction, across surveys or
  quotas, or for contact-linked responses.

## Claims not supported

- Exactly-once model execution.
- Elimination of duplicate provider calls or their cost.
- Production incident frequency or number of affected users.
- Coverage of process crashes outside PostgreSQL transaction semantics.
- A universal latency bound for remote or heavily loaded PostgreSQL deployments.
- A need for a lease, job queue, or workflow engine.
