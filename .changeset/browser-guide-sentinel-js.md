---
"workers-sentinel": minor
---

The Browser guide uses Sentinel JS (`@didisouzacosta/sentinel/browser`, 0.2.0) instead of `@sentry/browser`, with the CSP step, source maps and consent notes. A new contract test checks that ingestion accepts the browser envelope as a cross-origin `text/plain` body with only the DSN in the envelope header. The `lab/web` test with `@sentry/browser` is removed.
