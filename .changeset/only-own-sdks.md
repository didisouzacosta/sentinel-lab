---
"workers-sentinel": minor
---

The platform catalog lists only SDKs Sentinel maintains: Python, PHP, Android and "Other" leave the dashboard's Connect page, the MCP `list_platforms`/`get_setup_guide` tools and the README, and the Node, Deno, Workers and Bun guides drop their "prefer the Sentry SDK?" notes. Projects stored with a platform that has no Sentinel SDK open the "No SDK (envelope)" guide. Ingestion still accepts envelopes from any client. The README's service-binding RPC example builds the envelope itself instead of using `@sentry/cloudflare`, and the template's example worker uses Sentinel JS.
