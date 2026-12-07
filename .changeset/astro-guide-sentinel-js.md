---
"workers-sentinel": minor
---

The Astro guide uses Sentinel JS (`@didisouzacosta/sentinel/astro`, 0.2.1) instead of `@sentry/browser`. An integration in `astro.config` adds the SDK to every page, and `sentinelMiddleware` captures server-route errors, including components that throw while the page streams, with the Cloudflare adapter step and the CSP. No guide uses a Sentry SDK anymore. The Sentinel JS contract fixtures are updated to 0.2.1 (version only).
