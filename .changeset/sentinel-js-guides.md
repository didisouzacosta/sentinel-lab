---
"workers-sentinel": minor
---

The setup guides (dashboard, MCP `get_setup_guide`, README) recommend Sentinel JS, Sentinel's own JavaScript SDK (`@didisouzacosta/sentinel` on npm and JSR), for Node.js, Cloudflare Workers (with Hono), Deno and Bun (not tested), with the Sentry SDKs as the alternative. The "No SDK" envelope guide now sends `timestamp` as an ISO string, which Sentinel keeps; a numeric one is replaced with the time of receipt.
