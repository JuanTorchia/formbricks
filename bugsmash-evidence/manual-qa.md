# Manual QA status

Date: 2026-07-31 UTC

## Environment readiness

- Formbricks web started successfully on `http://localhost:3001`.
- PostgreSQL and Valkey local containers were running.
- An unauthenticated HTTP request returned `200 OK` and rendered the Next.js
  application shell.

## Browser smoke check

Playwright Chromium was installed successfully by overriding the host-platform
selection to the compatible `ubuntu24.04-x64` build. Chromium rendered the
local Next.js application and screenshots were captured.

Both `/` and `/auth/signup` resolved to the application's resource-error view:
`This resource does not exist or you do not have the necessary rights to
access it.` This confirms that the browser/runtime path works, but the local
seed/auth state does not expose the survey flow.

This is not evidence about the candidate fix, and the error screenshot must not
be presented as if it were. Authenticated end-to-end QA remains incomplete.

## Verified outside the browser

The PostgreSQL harness verifies:

- a failed batch rolls back its Responses, Displays, newly-created Tag, tag
  links, and quota links;
- a preexisting generated-response tag survives rollback;
- a one-connection pool completes the full path without starvation;
- a real quota-link foreign-key failure returns Prisma `P2003` and rolls back;
- an expired interactive transaction returns Prisma `P2028`, rolls back, and a
  later retry succeeds in the rate-limit-disabled harness;
- concurrent example-batch persistence, a response committed during model
  generation, and archive-during-generation follow the documented outcomes.

## QA still required before the DEV article

Run on a supported browser environment:

1. trigger a controlled generation failure;
2. record the error shown to the collaborator;
3. refresh the summary and record whether partial analytics are visible on the
   unfixed baseline;
4. verify CTA visibility and the reset path;
5. wait through the one-minute rate-limit window and retry;
6. verify the fixed path leaves the survey eligible after rollback;
7. measure the successful 20-response path against a non-local database.

This QA is useful for the article and product-risk discussion. It is not
required to establish the database atomicity bug in the issue.
