# Gate 2 Result — Cross-User Concurrency

Date: 2026-07-30 UTC

Baseline application commit:
`e3497ebc0726d020f42698dc598df683abe914c1`

## Method

Two invocations use different user IDs. A deterministic barrier holds both
immediately after each reads a zero response count. Both then receive a
four-response generated dataset and execute the original action concurrently
against PostgreSQL.

The AI generator is mocked so call admission can be counted without cost. The
two calls represent external work that has already completed before the
persistence race.

## Original hypothesis

Human hypothesis H3 predicted both actions might commit, producing two datasets.

That exact outcome was **not observed**.

## Observed outcome

Both invocations:

1. pass the empty-survey check;
2. call dataset generation;
3. reach `prisma.tag.upsert()` for the same `(workspaceId, name)`.

One upsert succeeds. The other throws Prisma `P2002`:

```text
Unique constraint failed on the fields: ("workspaceId", name)
```

Final result:

| Signal | Observed |
| --- | ---: |
| Dataset generation calls | 2 |
| Fulfilled actions | 1 |
| Rejected actions | 1 |
| Responses | 4 |
| Displays | 4 |
| Tags | 1 |
| TagsOnResponses | 4 |

The experiment passed 10 of 10 repeated executions.

## Interpretation

- H3 duplicate committed datasets: **not confirmed in this interleaving**.
- Cross-user check-then-act race: **confirmed**.
- Duplicate external generation work: **confirmed at the mocked boundary**.
- One user-visible action failure: **confirmed**.
- `upsert` safely handling a pre-existing tag does not imply two concurrent
  upserts both succeed with this Prisma/PostgreSQL path.

This evidence weakens the case for claiming duplicate persisted datasets and
strengthens a narrower claim:

> Two collaborators can both consume generation work, after which one request
> fails at a database uniqueness race that the action does not classify or
> recover from.

Actual provider tokens and monetary cost remain unmeasured. The result does not
yet justify a lease; it justifies comparing minimal single-flight and
concurrency-safe persistence mechanisms.

## Prior review history

The non-atomic empty-survey check was already raised by CodeRabbit in the
original implementation PR on 2026-05-27. The author replied "not needed"; the
bot deferred on the grounds that the per-user rate limit reduces a same-user
race and that same-survey, multi-user concurrency was unlikely.

This changes how the evidence should be presented:

- do not claim the concurrency concern as a novel discovery;
- do not claim that two complete datasets persist;
- do show that a per-user rate limit does not serialize collaborators;
- use the deterministic PostgreSQL result to replace the review's untested
  theory with the actual failure mode: duplicated generation work followed by
  one rejected action at tag uniqueness.
