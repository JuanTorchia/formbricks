# Gate 1 Result — Partial Persistence

Date: 2026-07-30 UTC

Baseline application commit:
`e3497ebc0726d020f42698dc598df683abe914c1`

Human-baseline commit:
`9d266c35`

## Method

The harness imports and invokes the original
`generateExampleResponsesAction` handler. It replaces external boundaries:

- authenticated action wrapper;
- authorization and AI entitlement;
- model generation with a deterministic four-row dataset;
- response-creation boundary with a real PostgreSQL insert plus a deterministic
  exception on attempt three.

The action's own tag upsert, Display creation, response date update, loop order,
error propagation and non-zero retry guard remain unchanged. Response, Display,
Tag and TagsOnResponses records are written to the real Formbricks schema in
PostgreSQL 18.

This is fault injection at a production dependency boundary, not a copied
implementation of the action.

## Command

```bash
BUGSMASH_DATABASE_URL='postgresql://postgres:postgres@localhost:5432/formbricks_bugsmash?schema=public' \
  pnpm --filter @formbricks/web exec vitest run --config vitest.bugsmash.config.mts
```

Result:

```text
Test Files  1 passed (1)
Tests       1 passed (1)
```

The baseline characterization test passes when it observes the defect.

## Observed state after injected failure

Failure: `BUGSMASH_INJECTED_RESPONSE_3_FAILURE`

| Record | Expected after all-or-nothing failure | Observed |
| --- | ---: | ---: |
| Response | 0 | 2 |
| Display | 0 | 3 |
| Tag | 0 | 1 |
| TagsOnResponses | 0 | 2 |

Independent SQL query:

```text
 responses | displays | tags | tag_links
-----------+----------+------+-----------
         2 |        3 |    1 |         2
```

The third Display is created before the injected response failure and has no
Response. The two earlier response-level transactions already committed.

## Retry result

An immediate second invocation throws `OperationNotAllowedError` because
`getResponseCountBySurveyId` returns two. Dataset generation is not invoked
again.

Therefore:

- H1 partial persistence: **confirmed**;
- H2 retry unavailable: **confirmed at server-action level**;
- user-facing recovery and analytics impact: **not yet tested**;
- concurrency and duplicate model cost: **not yet tested**.

## Limitations

- The model is deterministic and mocked; Gate 1 does not require a paid call.
- Response creation uses a minimal real insert rather than the complete quota
  evaluator. This makes the fault location deterministic while preserving the
  action-level transaction boundary under investigation.
- Quota-link residue has not yet been evaluated.
- This result does not justify a lease. It justifies investigating an atomic
  persistence boundary.

