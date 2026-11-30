/**
 * Platform catalog: the one source for "how do I send errors from X to
 * Sentinel". The dashboard's Connect page and admin project form import it,
 * the README table mirrors it, and the MCP `get_setup_guide` tool (plan
 * phase 3) serves it. Keep it dependency-free plain TypeScript: it is
 * compiled by both the worker and the dashboard (DOM lib, no Workers types).
 *
 * Sentinel speaks the Sentry ingestion protocol, so every entry is "an SDK
 * (Sentinel's own where one exists, otherwise a Sentry SDK or a hand-built
 * envelope) pointed at the Sentinel DSN". What differs per platform is the
 * package, where init goes, and the caveats.
 */

export type PlatformId =
	| 'browser'
	| 'node'
	| 'cloudflare-workers'
	| 'astro'
	| 'deno'
	| 'bun'
	| 'python'
	| 'php'
	| 'ios'
	| 'android'
	| 'envelope'
	| 'other';

export interface SetupStep {
	title: string;
	description?: string;
	/** Code block label: a file name, `Terminal`, `DSN`… */
	language: string;
	code: string;
}

export interface SetupContext {
	/** The project's DSN; a placeholder is used when missing. */
	dsn?: string;
	/** The project's slug (debug-file upload steps); a placeholder is used when missing. */
	project?: string;
}

export interface PlatformGuide {
	id: PlatformId;
	/** Display name. */
	name: string;
	/** One line: what it covers and how. */
	summary: string;
	/** Value stored on `projects.platform` for new projects. */
	projectPlatform: string;
	/**
	 * `verified` — exercised end to end against Sentinel (lab/ suites, the
	 * worker's own tests, or the SDK's own examples); `protocol` — uses the
	 * same envelope wire format, expected to work but not tested with
	 * Sentinel yet.
	 */
	support: 'verified' | 'protocol';
	/** Where the verification lives, for `verified` entries. */
	verifiedBy?: string;
	/** Runs in a browser: the page's CSP must allow the Sentinel origin. */
	browser: boolean;
	/** Limitations worth knowing before relying on it. */
	notes: string[];
	steps(ctx: SetupContext): SetupStep[];
}

const DSN_PLACEHOLDER = '<your DSN>';
const PROJECT_PLACEHOLDER = '<project-slug>';

/** sentry-cli environment for one project plus a command (debug-file uploads). */
function debugFileCommand(origin: string, project: string, command: string): string {
	return [
		`export SENTRY_URL=${origin}`,
		'export SENTRY_ORG=sentinel',
		`export SENTRY_PROJECT=${project}`,
		'export SENTRY_AUTH_TOKEN=$SENTINEL_AUTH_TOKEN',
		command,
	].join('\n');
}

/** Origin errors are POSTed to (what a CSP `connect-src` must allow). */
export function ingestOrigin(dsn?: string): string {
	if (!dsn) return '<your Sentinel origin>';
	try {
		return new URL(dsn).origin;
	} catch {
		return '<your Sentinel origin>';
	}
}

/** Sentinel's own iOS SDK, installed by SPM from its tags (first release: 0.1.0). */
const SENTINELKIT_URL = 'https://github.com/didisouzacosta/sentinel-ios';

/** Sentinel's own JavaScript SDK (Node, Deno, Cloudflare Workers, Hono): npm and JSR, no dependencies. */
const SENTINEL_JS_PACKAGE = '@didisouzacosta/sentinel';
const SENTINEL_JS_URL = 'https://github.com/didisouzacosta/sentinel-js';
const SENTINEL_JS_PRIVACY =
	'Private by default: no request body or IP, request headers from an allowlist, secret query values masked, the user only by id.';

// Latest on Maven Central when this was written; Gradle needs an explicit version.
const ANDROID_SDK_VERSION = '8.65.1';

/**
 * A hand-built envelope over fetch: no SDK, ~30 lines, runs unchanged on
 * Workers, Deno, Bun, Node 18+ and browsers. The DSN rides in the envelope
 * header, which Sentinel accepts as the credential.
 */
function envelopeReporter(dsn: string): string {
	return `const DSN = "${dsn}";

/** V8 stack line → Sentry frame (Sentry wants the innermost frame last). */
function parseFrames(stack = "") {
  return stack
    .split("\\n")
    .slice(1, 50)
    .map((line) => {
      const m = line.match(/at (?:(.+?) \\()?(.+?):(\\d+):(\\d+)\\)?$/);
      return m
        ? { function: m[1] ?? "?", filename: m[2], lineno: Number(m[3]), colno: Number(m[4]), in_app: !m[2].includes("node_modules") }
        : { function: line.trim() };
    })
    .reverse();
}

export function reportError(
  error: unknown,
  extra: { environment?: string; release?: string; tags?: Record<string, string> } = {},
): Promise<Response> {
  const url = new URL(DSN);
  const endpoint = \`\${url.protocol}//\${url.host}/api\${url.pathname}/envelope/\`;
  const err = error instanceof Error ? error : new Error(String(error));
  const eventId = crypto.randomUUID().replaceAll("-", "");
  const event = {
    event_id: eventId,
    timestamp: new Date().toISOString(),
    platform: "javascript",
    level: "error",
    ...extra,
    exception: { values: [{ type: err.name, value: err.message, stacktrace: { frames: parseFrames(err.stack) } }] },
  };
  const body = [
    JSON.stringify({ event_id: eventId, dsn: DSN, sent_at: new Date().toISOString() }),
    JSON.stringify({ type: "event" }),
    JSON.stringify(event),
  ].join("\\n");
  return fetch(endpoint, { method: "POST", headers: { "content-type": "application/x-sentry-envelope" }, body });
}`;
}

export const PLATFORMS: readonly PlatformGuide[] = [
	{
		id: 'browser',
		name: 'Browser',
		summary: 'Any web front end (React, Vue, Svelte, plain JS) with @sentry/browser.',
		projectPlatform: 'javascript',
		support: 'verified',
		verifiedBy: 'lab/web (official @sentry/browser build)',
		browser: true,
		notes: [
			'Upload source maps per release (project Settings → Source maps) to see original file names and lines.',
		],
		steps: ({ dsn = DSN_PLACEHOLDER }) => [
			{
				title: 'Install the SDK',
				language: 'Terminal',
				code: 'npm install @sentry/browser --save',
			},
			{
				title: 'Initialize it in your entry file',
				language: 'main.ts',
				code: `import * as Sentry from "@sentry/browser";\n\nSentry.init({ dsn: "${dsn}" });`,
			},
		],
	},
	{
		id: 'node',
		name: 'Node.js',
		summary:
			'Servers and scripts on Node.js 22+ (Express, Fastify, Nest, Hono on Node) with Sentinel JS, our own SDK with no dependencies.',
		projectPlatform: 'node',
		support: 'verified',
		verifiedBy:
			'Sentinel JS contract envelope (test/fixtures/sentinel-js-handled-error.envelope) accepted by the worker, and its examples/node sent to a local and the production Sentinel; @sentry/node in lab/node-test.mjs',
		browser: false,
		notes: [
			'ESM only: import it (CommonJS on Node 22.12+ can also require() it).',
			'Uncaught exceptions and unhandled rejections are captured; the process still exits as Node does, after up to 2 s spent sending. beforeExit and SIGTERM send what is waiting.',
			SENTINEL_JS_PRIVACY,
			`Prefer the Sentry SDK? @sentry/node also works: npm install @sentry/node, then Sentry.init({ dsn }). Docs: ${SENTINEL_JS_URL}`,
		],
		steps: ({ dsn = DSN_PLACEHOLDER }) => [
			{
				title: 'Install the SDK',
				language: 'Terminal',
				code: `npm install ${SENTINEL_JS_PACKAGE}`,
			},
			{
				title: 'Start it once at startup',
				language: 'index.ts',
				code: `import { Sentinel } from "${SENTINEL_JS_PACKAGE}/node";\n\nSentinel.start({ dsn: "${dsn}", release: "my-app@1.0.0" });\n\n// In your catch blocks:\nSentinel.capture(error, { tags: { route: "/orders" } });`,
			},
			{
				title: 'Send a test event',
				description: 'It shows up under Issues in a few seconds.',
				language: 'index.ts',
				code: 'Sentinel.capture({ message: "Hello from Sentinel JS", level: "info" });\nawait Sentinel.flush(2000);',
			},
		],
	},
	{
		id: 'cloudflare-workers',
		name: 'Cloudflare Workers',
		summary:
			'Workers, including Hono apps, with Sentinel JS, our own SDK: no dependencies, no nodejs_compat.',
		projectPlatform: 'cloudflare-workers',
		support: 'verified',
		verifiedBy:
			"Sentinel JS examples/worker (workerd, with Hono) against a local Sentinel, and the Tem Horário API's real bundle (Workers + Hono, under wrangler dev) reporting to the production Sentinel",
		browser: false,
		notes: [
			'Hono catches handler errors in app.onError, so withSentinel never sees them: the sentinel() middleware captures them, with route, method and request_id tags.',
			'Frames point into your bundle (index.js:120, with the real function names) until Sentinel resolves source maps for Workers.',
			SENTINEL_JS_PRIVACY,
			'Same Cloudflare account as Sentinel? A service binding to its SentinelRpc entrypoint skips the public HTTP hop (see the README, "Service Binding with RPC").',
			'Prefer the Sentry SDK? @sentry/cloudflare also works (it needs the nodejs_als flag). Or the "No SDK (envelope)" guide: ~30 lines, no dependencies.',
		],
		steps: ({ dsn = DSN_PLACEHOLDER }) => [
			{
				title: 'Install the SDK',
				language: 'Terminal',
				code: `npm install ${SENTINEL_JS_PACKAGE}`,
			},
			{
				title: 'Store the DSN as a secret',
				language: 'Terminal',
				code: `npx wrangler secret put SENTINEL_DSN\n# paste: ${dsn}`,
			},
			{
				title: 'Wrap the worker (Hono shown)',
				description:
					'withSentinel starts the SDK from env, captures what fetch, scheduled and queue throw, and sends through ctx.waitUntil.',
				language: 'src/index.ts',
				code: `import { withSentinel } from "${SENTINEL_JS_PACKAGE}/cloudflare";\nimport { sentinel } from "${SENTINEL_JS_PACKAGE}/hono";\nimport { Hono } from "hono";\n\nconst app = new Hono<{ Bindings: Env }>();\napp.use("*", sentinel());\n\nexport default withSentinel(\n  (env: Env) => ({ dsn: env.SENTINEL_DSN }),\n  app,\n);`,
			},
		],
	},
	{
		id: 'astro',
		name: 'Astro',
		summary:
			'Astro sites (static or on the Cloudflare adapter): browser errors plus server routes.',
		projectPlatform: 'javascript-astro',
		support: 'protocol',
		browser: true,
		notes: [
			'The DSN is public by design: it can only send events, never read them.',
			'Server-side code on the Cloudflare adapter follows the Cloudflare Workers (or No SDK) guide.',
		],
		steps: ({ dsn = DSN_PLACEHOLDER }) => [
			{
				title: 'Install the browser SDK',
				language: 'Terminal',
				code: 'npm install @sentry/browser --save',
			},
			{
				title: 'Initialize it from the base layout',
				description: 'Astro bundles <script> tags in components, so this runs once per page load.',
				language: 'src/layouts/Base.astro',
				code: `<script>\n  import * as Sentry from "@sentry/browser";\n\n  Sentry.init({ dsn: "${dsn}" });\n</script>`,
			},
			{
				title: 'Allow the Sentinel origin in your CSP',
				language: 'Content-Security-Policy',
				code: `connect-src 'self' ${ingestOrigin(dsn)}`,
			},
		],
	},
	{
		id: 'deno',
		name: 'Deno',
		summary:
			'Deno 2+ with Sentinel JS, our own SDK: no dependencies, network permission only (Deno Deploy should work but is not tested).',
		projectPlatform: 'deno',
		support: 'verified',
		verifiedBy:
			'Sentinel JS examples/deno (--allow-net only) sent to a local and the production Sentinel',
		browser: false,
		notes: [
			'A Deno project deployed to Cloudflare Workers runs on Workers, not Deno: use that guide.',
			'Uncaught errors and unhandled rejections are captured, then Deno exits as it would. Errors inside Deno.serve handlers are yours to capture, as below.',
			SENTINEL_JS_PRIVACY,
			'Prefer the Sentry SDK? npm:@sentry/deno also works.',
		],
		steps: ({ dsn = DSN_PLACEHOLDER }) => [
			{ title: 'Add the SDK', language: 'Terminal', code: `deno add jsr:${SENTINEL_JS_PACKAGE}` },
			{
				title: 'Start it once at startup',
				language: 'main.ts',
				code: `import { Sentinel } from "${SENTINEL_JS_PACKAGE}/deno";\n\nSentinel.start({ dsn: "${dsn}" });\n\nDeno.serve(async (request) => {\n  try {\n    return await handle(request);\n  } catch (error) {\n    Sentinel.capture(error, { request });\n    return new Response("Internal error", { status: 500 });\n  }\n});`,
			},
			{
				title: 'Allow only the network call',
				description: 'The SDK needs no other permission, so Deno never prompts for it.',
				language: 'Terminal',
				code: `deno run --allow-net=${hostOf(dsn)} main.ts`,
			},
		],
	},
	{
		id: 'bun',
		name: 'Bun',
		summary: 'Bun servers and scripts with the Node entry of Sentinel JS (not tested on Bun yet).',
		projectPlatform: 'bun',
		support: 'protocol',
		browser: false,
		notes: [
			'Not tested on Bun yet: the Node entry uses only Node APIs that Bun implements (process events, os).',
			'Prefer the Sentry SDK? @sentry/bun also works.',
		],
		steps: ({ dsn = DSN_PLACEHOLDER }) => [
			{ title: 'Install the SDK', language: 'Terminal', code: `bun add ${SENTINEL_JS_PACKAGE}` },
			{
				title: 'Start it once at startup',
				language: 'index.ts',
				code: `import { Sentinel } from "${SENTINEL_JS_PACKAGE}/node";\n\nSentinel.start({ dsn: "${dsn}" });\n\n// In your catch blocks:\nSentinel.capture(error);`,
			},
		],
	},
	{
		id: 'python',
		name: 'Python',
		summary: 'Python apps (Django, Flask, FastAPI…) with sentry-sdk.',
		projectPlatform: 'python',
		support: 'protocol',
		browser: false,
		notes: [],
		steps: ({ dsn = DSN_PLACEHOLDER }) => [
			{ title: 'Install the SDK', language: 'Terminal', code: 'pip install --upgrade sentry-sdk' },
			{
				title: 'Initialize it at startup',
				language: 'main.py',
				code: `import sentry_sdk\n\nsentry_sdk.init(dsn="${dsn}")`,
			},
		],
	},
	{
		id: 'php',
		name: 'PHP',
		summary: 'PHP apps (Laravel, Symfony, plain PHP) with sentry/sentry.',
		projectPlatform: 'php',
		support: 'verified',
		verifiedBy: 'lab/php (sentry/sentry ^4)',
		browser: false,
		notes: [],
		steps: ({ dsn = DSN_PLACEHOLDER }) => [
			{ title: 'Install the SDK', language: 'Terminal', code: 'composer require sentry/sentry' },
			{
				title: 'Initialize it at bootstrap',
				language: 'index.php',
				code: `<?php\nrequire __DIR__ . '/vendor/autoload.php';\n\n\\Sentry\\init(['dsn' => '${dsn}']);`,
			},
		],
	},
	{
		id: 'ios',
		name: 'iOS',
		summary: 'Swift / SwiftUI apps with SentinelKit (Swift Package Manager, iOS 15+, Swift 6+).',
		projectPlatform: 'cocoa',
		support: 'verified',
		verifiedBy:
			'SentinelKit contract envelope (Tests/SentinelKitTests/Fixtures/handled-error.envelope) accepted by the worker',
		browser: false,
		notes: [
			'Requires iOS 15+ and Swift 6.0+ (Xcode 16+). The app itself may stay in the Swift 5 language mode.',
			'Nothing is sent until Sentinel.grantConsent() (GDPR default). Use options.consent = .notRequired if your app relies on another legal basis.',
			'Native crashes arrive through MetricKit on a later launch, on real devices only.',
			'Upload your dSYMs (dashboard, sentry-cli, API, MCP or the curl-only script for Xcode Cloud) and crashes are symbolicated: function names, files and lines instead of binary and address. Crashes that arrived before the upload are reprocessed automatically; until then the issue shows a "dSYM missing" tag.',
		],
		steps: ({ dsn = DSN_PLACEHOLDER, project = PROJECT_PLACEHOLDER }) => [
			{
				title: 'Add SentinelKit with Swift Package Manager',
				description:
					'In Xcode: File → Add Package Dependencies…, paste this URL, keep Dependency Rule "Up to Next Major Version" from 0.1.0 and add the SentinelKit library to your app target.',
				language: 'Package URL',
				code: SENTINELKIT_URL,
			},
			{
				title: 'Start it when the app launches',
				description:
					'Call it once. Swift Package projects use the dependency below instead of the Xcode menu.',
				language: 'MyApp.swift',
				code: `import SentinelKit\nimport SwiftUI\n\n@main\nstruct MyApp: App {\n  init() {\n    Sentinel.start(dsn: "${dsn}") { options in\n      options.environment = "production"\n    }\n  }\n\n  var body: some Scene {\n    WindowGroup { ContentView() }\n  }\n}\n\n// Package.swift:\n// .package(url: "${SENTINELKIT_URL}", from: "0.1.0")\n// .product(name: "SentinelKit", package: "sentinel-ios")`,
			},
			{
				title: 'Grant consent after informing the user',
				description:
					'By default nothing leaves the device until this call; events wait locally (up to 10) and are sent right after it.',
				language: 'Swift',
				code: 'Sentinel.grantConsent()',
			},
			{
				title: 'Send a test event',
				description: 'It shows up under Issues in a few seconds.',
				language: 'Swift',
				code: 'Sentinel.capture(message: "Hello from SentinelKit", level: .info)\n\n// In your catch blocks:\nSentinel.capture(error)',
			},
			{
				title: 'Upload dSYMs for release builds',
				description:
					'With sentry-cli and an API token with the "write" scope. The README ("Debug files") and the MCP tool get_debug_file_upload have Xcode Cloud ci_scripts, an archive post-action, an Xcode build phase and a GitHub Actions step.',
				language: 'Terminal',
				code: debugFileCommand(
					ingestOrigin(dsn),
					project,
					'sentry-cli debug-files upload --wait MyApp.xcarchive/dSYMs',
				),
			},
		],
	},
	{
		id: 'android',
		name: 'Android',
		summary: 'Android apps with sentry-android.',
		projectPlatform: 'android',
		support: 'verified',
		verifiedBy: 'lab/native-test.mjs (simulated crashes)',
		browser: false,
		notes: [
			'Upload your R8/ProGuard mappings (Gradle plugin, dashboard, sentry-cli, API or MCP) and crashes are deobfuscated: real class, method and exception names. Crashes that arrived before the upload are reprocessed automatically; until then the issue shows a "Mapping missing" tag.',
		],
		steps: ({ dsn = DSN_PLACEHOLDER, project = PROJECT_PLACEHOLDER }) => [
			{
				title: 'Add the SDK to your app module',
				language: 'app/build.gradle.kts',
				code: `dependencies {\n  implementation("io.sentry:sentry-android:${ANDROID_SDK_VERSION}")\n}`,
			},
			{
				title: 'Set the DSN in the manifest',
				description: 'The SDK starts on its own when the app launches.',
				language: 'AndroidManifest.xml',
				code: `<application>\n  <meta-data\n    android:name="io.sentry.dsn"\n    android:value="${dsn}" />\n</application>`,
			},
			{
				title: 'Upload the R8 mapping with each release build',
				description:
					'The Sentry Gradle plugin embeds the mapping UUID in the app and uploads mapping.txt over the sentry-cli protocol Sentinel speaks (the plugin itself has not been run against Sentinel yet). SENTINEL_AUTH_TOKEN is an API token with the "write" scope.',
				language: 'app/build.gradle.kts',
				code: `plugins {\n  id("io.sentry.android.gradle") version "<latest>"\n}\n\nsentry {\n  url.set("${ingestOrigin(dsn)}")\n  org.set("sentinel")\n  projectName.set("${project}")\n  authToken.set(System.getenv("SENTINEL_AUTH_TOKEN"))\n  autoUploadProguardMapping.set(true)\n  telemetry.set(false)\n}`,
			},
		],
	},
	{
		id: 'envelope',
		name: 'No SDK (envelope)',
		summary:
			'A dependency-free reporter: one fetch of a Sentry envelope. Runs on Workers, Deno, Bun, Node 18+ and browsers.',
		projectPlatform: 'envelope',
		support: 'verified',
		verifiedBy: 'packages/workers-sentinel/test/ingestion-envelope-dsn.test.ts',
		browser: false,
		notes: [
			'Captures what you pass to reportError: wire it into your error handler (Hono app.onError, window "error"/"unhandledrejection", etc.).',
			'No breadcrumbs, sessions or automatic context — add tags/extra yourself. Never put personal data in them.',
		],
		steps: ({ dsn = DSN_PLACEHOLDER }) => [
			{
				title: 'Add the reporter',
				language: 'report-error.ts',
				code: envelopeReporter(dsn),
			},
			{
				title: 'Call it from your error handler',
				description:
					'On Workers keep the request alive until the report is sent; in browsers navigator.sendBeacon also works (same body, no headers needed).',
				language: 'src/index.ts',
				code: `import { reportError } from "./report-error";\n\napp.onError((err, c) => {\n  c.executionCtx.waitUntil(reportError(err, { environment: "production" }).catch(() => {}));\n  return c.json({ error: "internal_error" }, 500);\n});`,
			},
			{
				title: 'In a browser, allow the Sentinel origin in your CSP',
				language: 'Content-Security-Policy',
				code: `connect-src 'self' ${ingestOrigin(dsn)}`,
			},
		],
	},
	{
		id: 'other',
		name: 'Other',
		summary: 'Any other Sentry SDK (Go, Ruby, .NET, Rust, Java…): point it at the Sentinel DSN.',
		projectPlatform: 'other',
		support: 'protocol',
		browser: false,
		notes: [
			'Not supported: sentry-cli uploads, performance/tracing, replays and profiles (dropped on ingest).',
		],
		steps: ({ dsn = DSN_PLACEHOLDER }) => [
			{
				title: 'Use any Sentry SDK',
				description:
					'Sentinel speaks the Sentry envelope protocol. Point the SDK of your language at this DSN.',
				language: 'DSN',
				code: dsn,
			},
		],
	},
];

function hostOf(dsn: string): string {
	try {
		return new URL(dsn).host;
	} catch {
		return '<your Sentinel host>';
	}
}

export function getPlatform(id: PlatformId): PlatformGuide {
	const guide = PLATFORMS.find((p) => p.id === id);
	if (!guide) throw new Error(`unknown platform: ${id}`);
	return guide;
}

/**
 * Best guide for a project's stored `platform` value: an exact catalog
 * match first, then the Sentry-style slugs older projects carry
 * (`javascript-react`, `node-express`, `cocoa`, `apple-ios`…).
 */
export function platformForProject(platform?: string | null): PlatformId {
	if (!platform) return 'browser';
	const exact = PLATFORMS.find((p) => p.projectPlatform === platform || p.id === platform);
	if (exact) return exact.id;
	const p = platform.toLowerCase();
	if (p.includes('cloudflare') || p.includes('workers')) return 'cloudflare-workers';
	if (p.includes('astro')) return 'astro';
	if (p.includes('deno')) return 'deno';
	if (p.includes('bun')) return 'bun';
	if (p.includes('node')) return 'node';
	if (p.includes('python')) return 'python';
	if (p.includes('php')) return 'php';
	// before the Android check: "javascript" contains "java"
	if (p.startsWith('javascript')) return 'browser';
	if (/cocoa|apple|ios|swift/.test(p)) return 'ios';
	if (/android|java|kotlin/.test(p)) return 'android';
	return 'other';
}
