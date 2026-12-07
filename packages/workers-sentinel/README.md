<div align="center">
  <a href="#">
    <h1 style="font-size: 4rem;">🛡️</h1>
    <h1>Workers Sentinel</h1>
  </a>
</div>

<p align="center">
    <em>A self-hosted, Sentry-compatible error tracking system running entirely on Cloudflare Workers</em>
</p>

<p align="center">
    <a href="https://github.com/G4brym/workers-sentinel/commits/main" target="_blank">
      <img src="https://img.shields.io/github/commit-activity/m/G4brym/workers-sentinel?label=Commits&style=social" alt="Workers Sentinel Commits">
    </a>
    <a href="https://github.com/G4brym/workers-sentinel/issues" target="_blank">
      <img src="https://img.shields.io/github/issues/G4brym/workers-sentinel?style=social" alt="Issues">
    </a>
    <a href="https://github.com/G4brym/workers-sentinel/blob/main/LICENSE" target="_blank">
      <img src="https://img.shields.io/badge/license-MIT-brightgreen.svg?style=social" alt="Software License">
    </a>
</p>

# Workers Sentinel

Workers Sentinel is a lightweight, self-hosted error tracking and monitoring solution that runs entirely on your Cloudflare account. It accepts events in the Sentry SDK wire format: Sentinel's own SDKs (SentinelKit for iOS, Sentinel JS for Node, Deno and Cloudflare Workers) send them, and an app already on a Sentry SDK keeps working by changing only the DSN. All your error data is stored securely in SQLite-backed Durable Objects, giving you full control over your information.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/didisouzacosta/sentinel-lab/tree/main/template)

## Table of Contents

- [Overview](#overview)
- [Why Workers Sentinel?](#why-workers-sentinel)
- [Key Features](#key-features)
- [Prerequisites](#prerequisites)
- [Getting Started](#getting-started)
- [SDK Configuration](#sdk-configuration)
- [Architecture](#architecture)
- [Roadmap & Future Enhancements](#roadmap--future-enhancements)
- [Known Limitations](#known-limitations)
- [Contributing](#contributing)
- [License](#license)

## Overview

Workers Sentinel gives you a private, self-hosted error tracking solution with a modern web dashboard. By leveraging the Cloudflare ecosystem, it offers a cost-effective and scalable alternative to hosted error tracking services. All your data is stored in your own Durable Objects with SQLite storage, giving you complete control and privacy.

## Why Workers Sentinel?

**🔒 Privacy First**
- All data stays in YOUR Cloudflare account
- No third-party tracking or data sharing
- You control your error data completely

**💰 Cost-Effective**
- Runs on Cloudflare's generous free tier
- Pay only for what you use beyond free limits
- No monthly subscription fees

**⚡ Performance**
- Built on Cloudflare's global edge network
- Fast error ingestion worldwide
- Serverless architecture scales automatically

**🔌 SDK Compatible**
- Sentinel's own SDKs, or any client that speaks the Sentry envelope
- Just change your DSN endpoint
- Any other client that speaks the Sentry envelope keeps sending

**🎨 Modern Dashboard**
- Clean, intuitive interface
- Stack trace visualization
- Issue grouping and management

**🛠️ Easy Setup**
- Deploy with one click
- Automatic project creation
- Smart authentication setup

## Key Features

- **🔌 Sentry Protocol Compatible**: Sentinel's own SDKs speak the Sentry envelope; apps already on a Sentry SDK keep working by changing only the DSN
- **🔒 Secure & Private**: Self-hosted on your Cloudflare account with no third-party data access
- **🔐 Smart Authentication**: Automatic first-user admin setup with session-based auth
- **📊 Issue Grouping**: Automatic fingerprinting groups similar errors into issues
- **📈 Event Statistics**: Track error frequency with hourly aggregations
- **🔍 Stack Traces**: Full stack trace visualization with code context
- **👥 User Tracking**: See how many users are affected by each issue
- **🏷️ Tags & Context**: View tags, breadcrumbs, and contextual data
- **✅ Issue Management**: Mark issues as resolved or ignored
- **🚀 Release Tracking**: Track errors per release with automatic regression detection
- **🌐 Multi-Project**: Create multiple projects with isolated data storage

## Prerequisites

Before deploying Workers Sentinel, make sure you have:

- **Cloudflare Account** - [Sign up for free](https://dash.cloudflare.com/sign-up)
- **Node.js 20+** - For local development (not required for one-click deployment)

**Cloudflare Services Used:**
- Workers (Compute)
- Durable Objects with SQLite (State management)
- Workers Assets (Dashboard hosting)

All these services have generous free tiers sufficient for most use cases.

## Getting Started

### One-Click Deploy

Use the "Deploy to Cloudflare" button above, or run:

```bash
npm create cloudflare@latest -- --template=https://github.com/G4brym/workers-sentinel/tree/main/template
```

### Manual Deployment

```bash
# Clone the repository
git clone https://github.com/G4brym/workers-sentinel.git
cd workers-sentinel

# Install dependencies
pnpm install

# Build and deploy
pnpm deploy
```

### First-Time Setup

1. **Deploy your worker** to Cloudflare
2. **Visit your worker URL** in a browser
3. **Register the first user** - this becomes your admin account
4. **Create your first project** - you'll receive a DSN
5. **Configure an SDK** with the DSN: Sentinel's own for iOS ([SentinelKit](https://github.com/didisouzacosta/sentinel-ios)) and for Node, Deno and Cloudflare Workers ([Sentinel JS](https://github.com/didisouzacosta/sentinel-js)), or the dependency-free envelope reporter (dashboard: Connect → SDKs → "No SDK (envelope)")

## SDK Configuration

Sentinel speaks the Sentry ingestion protocol, and its guides cover only SDKs Sentinel maintains: [SentinelKit](https://github.com/didisouzacosta/sentinel-ios) for iOS and [Sentinel JS](https://github.com/didisouzacosta/sentinel-js) (`@didisouzacosta/sentinel`, npm and JSR) for browsers, Node, Deno, Cloudflare Workers and Hono. Astro still uses `@sentry/browser` until Sentinel JS ships its Astro entry. Any other client that sends a Sentry envelope keeps working, without a guide. The dashboard (**Connect → SDKs**) has every guide with your DSN filled in.

### Cloudflare Workers

```typescript
import { withSentinel } from '@didisouzacosta/sentinel/cloudflare';

export default withSentinel((env: Env) => ({ dsn: env.SENTINEL_DSN }), {
  async fetch(request, env, ctx) {
    // Your worker code here
    return new Response('Hello!');
  },
});
```

### Cloudflare Workers (Service Binding with RPC)

Same account as Sentinel? A [service binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/) to the `SentinelRpc` entrypoint skips the public HTTP hop. Sentinel JS sends over HTTP, so this path needs no SDK:

```jsonc
// wrangler.jsonc
{
  "services": [
    { "binding": "SENTINEL", "service": "workers-sentinel", "entrypoint": "SentinelRpc" }
  ]
}
```

```typescript
// Inside your fetch handler's catch (error) { … }, with env and ctx from the handler:
const err = error instanceof Error ? error : new Error(String(error));
const eventId = crypto.randomUUID().replaceAll('-', '');
const now = new Date().toISOString();
ctx.waitUntil(
  env.SENTINEL.captureEnvelope(env.SENTINEL_DSN, [
    { event_id: eventId, sent_at: now },
    [[{ type: 'event' }, {
      event_id: eventId,
      timestamp: now,
      platform: 'javascript',
      level: 'error',
      exception: { values: [{ type: err.name, value: err.message }] },
    }]],
  ]).catch(() => {}),
);
```

### Node.js and Deno

```typescript
import { Sentinel } from '@didisouzacosta/sentinel/node'; // or '@didisouzacosta/sentinel/deno'

Sentinel.start({ dsn: 'https://<public_key>@<your-worker>.workers.dev/<project_id>' });

// In your catch blocks:
Sentinel.capture(error);
```

### Browser (Sentinel JS)

```typescript
import { Sentinel } from '@didisouzacosta/sentinel/browser';

Sentinel.start({
  dsn: 'https://<public_key>@<your-worker>.workers.dev/<project_id>',
  release: 'my-web@1.0.0',
});
```

The DSN is displayed when you create a project in the dashboard, or you can find it in the project settings.

## Releases

Workers Sentinel automatically tracks releases when your SDK is configured with a `release` option. Each event with a `release` field is associated with that release, giving you per-release error breakdowns.

### How It Works

- **Automatic tracking**: When events arrive with a `release` field, Sentinel creates or updates the release record and links the issue to that release.
- **Regression detection**: If a previously resolved issue reappears in a new event, Sentinel automatically reopens it by setting its status back to `unresolved`. Issues marked as `ignored` are not affected — only `resolved` issues are reopened.
- **Dashboard views**: Browse all releases for a project, see event and issue counts per release, and drill into individual releases to see which issues appeared.

### Configuring Releases

```javascript
Sentinel.start({
  dsn: 'https://<public_key>@<your-worker>.workers.dev/<project_id>',
  release: 'my-app@1.2.0',
});
```

SentinelKit (iOS) takes `options.release` the same way; the "No SDK" envelope sets `release` on the event.

## Architecture

Workers Sentinel is built with modern web technologies:

**Backend (Worker):**
- **Hono** - Fast, lightweight web framework
- **Cloudflare Durable Objects** - Distributed state with SQLite storage
- **Sentry Envelope Parser** - Compatible with Sentry SDK wire format

**Frontend (Dashboard):**
- **Vue.js 3** - Progressive JavaScript framework
- **TypeScript** - Type-safe development
- **Tailwind CSS** - Utility-first styling
- **Pinia** - State management
- **Vite** - Fast build tooling

**Data Architecture:**
- **AuthState DO** (singleton) - Users, sessions, project registry
- **ProjectState DO** (per-project) - Issues, events, statistics

Each project has its own isolated Durable Object with SQLite storage, ensuring data isolation and scalability.

## Roadmap & Future Enhancements

Planned features for future releases:

- [ ] Source map support for JavaScript errors
- [x] Release tracking and deployment correlation
- [ ] Performance monitoring (transactions, spans)
- [ ] Alerting integrations (webhook, email)
- [ ] Session replay support
- [ ] Team/organization support
- [ ] Issue assignment
- [ ] Search functionality
- [ ] Time-series charts
- [ ] Rate limiting per project
- [ ] Event retention policies

## Known Limitations

**Current Limitations:**
- No source map support yet (stack traces show minified code)
- No performance monitoring (error tracking only)
- No alerting/notifications
- Single-user admin (no team management yet)

**Sentry Feature Parity:**
Workers Sentinel focuses on core error tracking. Advanced Sentry features like:
- Session replay
- Performance monitoring
- Profiling
- Crons monitoring

Are not currently supported but may be added in future versions.

**Browser Compatibility:**
- Modern browsers required (Chrome 90+, Firefox 88+, Safari 14+)
- JavaScript must be enabled
- Cookies must be enabled for authentication

## Contributing

We welcome contributions from the community!

**🐛 Bug Reports**
- Use the [GitHub Issues](https://github.com/G4brym/workers-sentinel/issues) page
- Include reproduction steps
- Specify your environment

**✨ Feature Requests**
- Check existing issues first
- Explain the use case and benefit

**💻 Code Contributions**
1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Submit a Pull Request

**Development Setup:**
```bash
# Clone and install
git clone https://github.com/G4brym/workers-sentinel.git
cd workers-sentinel
pnpm install

# Start development (runs wrangler dev)
pnpm dev

# Build dashboard
pnpm --filter @workers-sentinel/dashboard build

# Typecheck
pnpm typecheck

# Lint
pnpm lint
```

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

---

**Made with ❤️ for the self-hosted community**

If you find Workers Sentinel useful, please consider giving it a ⭐ on GitHub!
