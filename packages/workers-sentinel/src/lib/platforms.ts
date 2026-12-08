/**
 * Platform catalog: the one source for "how do I send errors from X to
 * Sentinel". The dashboard's Connect page and admin project form import it,
 * the README table mirrors it, and the MCP `get_setup_guide` tool (plan
 * phase 3) serves it. Keep it dependency-free plain TypeScript: it is
 * compiled by both the worker and the dashboard (DOM lib, no Workers types).
 *
 * Sentinel speaks the Sentry ingestion protocol, so every entry is "an SDK
 * pointed at the Sentinel DSN". The catalog lists only SDKs Sentinel
 * maintains (Sentinel JS, its Expo package, SentinelKit) plus a hand-built envelope. Apps
 * on any other Sentry SDK keep sending (ingestion accepts every client),
 * but have no guide.
 */

export type PlatformId =
	| 'browser'
	| 'react'
	| 'react-native'
	| 'node'
	| 'cloudflare-workers'
	| 'astro'
	| 'deno'
	| 'bun'
	| 'ios'
	| 'envelope';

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

/**
 * Source maps after a build (docs/plano-source-maps-servidor.md): each map
 * POSTed raw to the token API under `/api/0` (reachable without a
 * Cloudflare Access login), keyed by the script path (`~/` matches any host).
 */
function sourceMapLoop(
	dsn: string | undefined,
	project: string,
	release: string,
	dir: string,
): string {
	return [
		`SENTINEL_URL=${ingestOrigin(dsn)}`,
		`RELEASE=${release}  # the release the SDK sends`,
		`DIR=${dir}`,
		'for map in $(find "$DIR" -name "*.js.map"); do',
		'  file=$(echo "$map" | sed "s|^$DIR/||; s|\\.map$||")',
		`  curl -fsS "$SENTINEL_URL/api/0/projects/sentinel/${project}/sourcemaps/?release=$RELEASE&fileUrl=~/$file" \\`,
		'    -H "Authorization: Bearer $SENTINEL_AUTH_TOKEN" --data-binary "@$map"',
		'done',
	].join('\n');
}

const SOURCE_MAP_UPLOAD_DESCRIPTION =
	'Build with source maps (Vite: build.sourcemap = "hidden", so browsers do not fetch them) and send each one with an API token with the "write" scope. Events are mapped when they arrive, so issues group by your original code; events received before the upload are mapped again. The MCP tool upload_source_map does the same.';

const SOURCE_MAP_NOTE =
	'Upload source maps per release (step below, the dashboard or the MCP tool upload_source_map) under the script path, without query string: Sentinel applies them when events arrive, so stack traces, issue grouping, Slack, Kaneo and the MCP show your original files and lines.';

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

/** Sentinel's own JavaScript SDK (browsers, Node, Deno, Cloudflare Workers, Hono): npm and JSR, no dependencies. */
const SENTINEL_JS_PACKAGE = '@didisouzacosta/sentinel';
const SENTINEL_JS_URL = 'https://github.com/didisouzacosta/sentinel-js';
/** Sentinel JS's Expo package (config plugin, file storage, source map upload). */
const SENTINEL_EXPO_PACKAGE = '@didisouzacosta/sentinel-expo';
const SENTINEL_JS_PRIVACY =
	'Private by default: no request body or IP, request headers from an allowlist, secret query values masked, the user only by id.';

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
		summary:
			'Any web front end (Vue, Svelte, plain JS; React has its own guide) with Sentinel JS, our own SDK: no dependencies, about 7.5 KiB gzip.',
		projectPlatform: 'javascript',
		support: 'verified',
		verifiedBy:
			'Sentinel JS browser contract envelope (test/fixtures/sentinel-js-browser-error.envelope) accepted by the worker as a text/plain body, its Chromium tests, and its examples/browser sent to a local Sentinel with the source-mapped stack in the dashboard',
		browser: true,
		notes: [
			'The DSN is public by design: it can only send events, never read them.',
			'Uncaught errors and unhandled promise rejections are captured (the console still shows them). Events still waiting when the page closes go out with keepalive, without cookies.',
			SOURCE_MAP_NOTE,
			'Private by default: the page URL with secret query values masked and the user-agent; breadcrumbs only for navigation and failed fetch calls; never cookies, the console or typed text.',
			'Need the visitor\'s consent first? Pass consent: "required" and call Sentinel.grantConsent() once they agree.',
			`Docs: ${SENTINEL_JS_URL}`,
		],
		steps: ({ dsn = DSN_PLACEHOLDER, project = PROJECT_PLACEHOLDER }) => [
			{
				title: 'Install the SDK',
				language: 'Terminal',
				code: `npm install ${SENTINEL_JS_PACKAGE}`,
			},
			{
				title: 'Start it once in your entry file',
				description:
					'As early as possible on each page load; on the server, use the Node or Cloudflare Workers guide.',
				language: 'main.ts',
				code: `import { Sentinel } from "${SENTINEL_JS_PACKAGE}/browser";\n\nSentinel.start({ dsn: "${dsn}", release: "my-web@1.0.0" });\n\n// In your catch blocks:\nSentinel.capture(error, { tags: { flow: "checkout" } });`,
			},
			{
				title: 'Upload source maps after each build',
				description: SOURCE_MAP_UPLOAD_DESCRIPTION,
				language: 'CI',
				code: sourceMapLoop(dsn, project, 'my-web@1.0.0', 'dist'),
			},
			{
				title: 'Allow the Sentinel origin in your CSP',
				language: 'Content-Security-Policy',
				code: `connect-src 'self' ${ingestOrigin(dsn)}`,
			},
			{
				title: 'Send a test event',
				description: 'It shows up under Issues in a few seconds.',
				language: 'main.ts',
				code: 'Sentinel.capture({ message: "Hello from Sentinel JS", level: "info" });',
			},
		],
	},
	{
		id: 'react',
		name: 'React',
		summary:
			'React 18 and 19 apps (Vite, CRA, any bundler) with Sentinel JS, our own SDK: the browser SDK plus React’s root error handlers and an error boundary, with the component stack.',
		projectPlatform: 'javascript-react',
		support: 'verified',
		verifiedBy:
			'Sentinel JS test/browser/react.pw.ts: React DOM 19 and 18, production and development builds, in Chromium (boundary, uncaught, app-boundary and hydration errors, one event each) and its examples/react production build; the envelope is the /browser one the worker’s contract tests accept',
		browser: true,
		notes: [
			'The DSN is public by design: it can only send events, never read them.',
			'React 19: rootErrorHandlers() reports errors nobody caught (handled: false), errors any error boundary caught (handled: true) and hydration mismatches React recovered from (warning). React keeps logging them as usual.',
			'React 18 has no root handlers for these: errors nobody caught still arrive through the browser SDK (without the component stack), but only Sentinel’s <ErrorBoundary> reports what a boundary catches. In development builds React 18 also replays each failing render, so you may see two or three extra events per error there.',
			'Each event carries the component stack (contexts.react), shown on the issue page next to the stack trace.',
			SOURCE_MAP_NOTE,
			'React Native and Expo have their own guide.',
			`Docs: ${SENTINEL_JS_URL}`,
		],
		steps: ({ dsn = DSN_PLACEHOLDER, project = PROJECT_PLACEHOLDER }) => [
			{
				title: 'Install the SDK',
				description:
					'React itself is an optional peer of the package: only the /react entry uses it.',
				language: 'Terminal',
				code: `npm install ${SENTINEL_JS_PACKAGE}`,
			},
			{
				title: 'Start it before the first render',
				description:
					'rootErrorHandlers() fills React 19’s onUncaughtError, onCaughtError and onRecoverableError (hydrateRoot takes them too). On React 18, start the SDK the same way and skip them.',
				language: 'main.tsx',
				code: `import { Sentinel } from "${SENTINEL_JS_PACKAGE}/browser";\nimport { rootErrorHandlers } from "${SENTINEL_JS_PACKAGE}/react";\nimport { createRoot } from "react-dom/client";\nimport { App } from "./App";\n\nSentinel.start({ dsn: "${dsn}", release: "my-web@1.0.0" });\n\ncreateRoot(document.getElementById("root")!, rootErrorHandlers()).render(<App />);`,
			},
			{
				title: 'Wrap the parts that can fail',
				description:
					'Sentinel’s boundary sends what it catches with its tags and shows the fallback; resetError renders the children again.',
				language: 'App.tsx',
				code: `import { ErrorBoundary } from "${SENTINEL_JS_PACKAGE}/react";\n\nexport function App() {\n  return (\n    <ErrorBoundary\n      tags={{ area: "checkout" }}\n      fallback={({ eventId, resetError }) => (\n        <p>\n          Something went wrong (ref {eventId}). <button onClick={resetError}>Try again</button>\n        </p>\n      )}\n    >\n      <Checkout />\n    </ErrorBoundary>\n  );\n}`,
			},
			{
				title: 'Upload source maps after each build',
				description: SOURCE_MAP_UPLOAD_DESCRIPTION,
				language: 'CI',
				code: sourceMapLoop(dsn, project, 'my-web@1.0.0', 'dist'),
			},
			{
				title: 'Allow the Sentinel origin in your CSP',
				language: 'Content-Security-Policy',
				code: `connect-src 'self' ${ingestOrigin(dsn)}`,
			},
			{
				title: 'Send a test event',
				description: 'It shows up under Issues in a few seconds.',
				language: 'main.tsx',
				code: 'Sentinel.capture({ message: "Hello from Sentinel JS", level: "info" });',
			},
		],
	},
	{
		id: 'react-native',
		name: 'React Native / Expo',
		summary:
			'Expo and React Native apps (Hermes) with Sentinel JS, our own SDK: JavaScript errors and unhandled promise rejections, a queue kept across a crash, and source maps uploaded without sentry-cli.',
		projectPlatform: 'react-native',
		support: 'verified',
		verifiedBy:
			'the Expo example (Expo 58, iOS Simulator release build) against a local Sentinel: consent, a handled error, a promise rejection and a fatal crash, sent before the app ended and, offline, on the next launch, all mapped to App.tsx after npx sentinel-expo upload-sourcemaps; the worker’s contract test with the Sentinel JS React Native envelope (a fatal Hermes error from an iOS release build), mapped with a composed map uploaded the way npx sentinel-expo upload-sourcemaps does; Sentinel JS tests of the /react-native entry and the Expo package (config plugin on the Expo 58 template project)',
		browser: false,
		notes: [
			'The DSN is public by design: it can only send events, never read them. Never put an API token in an app.',
			'Nothing is sent until Sentinel.grantConsent() (consent defaults to required on mobile). Consent is not remembered between launches: call grantConsent() after start() on each launch once the user has agreed; events wait on disk until then. Pass consent: "notRequired" if your app relies on another legal basis.',
			'A fatal error is saved before React Native ends the app and sent within 2 s, or on the next launch. The queue (30 events, 1 MiB) lives in a file in the app’s cache folder with the Expo package (out of iCloud and Android backups; storage: false keeps it in memory), or in the storage you pass (AsyncStorage, MMKV).',
			'Unhandled promise rejections are captured in release builds too (Hermes only; JSC apps get none).',
			'Native crashes (Objective-C, Swift, Java, Kotlin) are not captured; on iOS, add SentinelKit alongside.',
			'Release builds run Hermes bytecode: upload the build’s source map after each build and frames show your files and lines (main.jsbundle on iOS, index.android.bundle on Android). Development builds and EAS Update bundles are not mapped.',
			'On EAS Build, run the upload from an eas-build-on-success script with SENTINEL_AUTH_TOKEN as an EAS secret (not tested with EAS yet).',
			'Events carry os, device (iOS interface idiom; Android model, manufacturer and a TV, car or watch UI mode) and runtime contexts, never a serial number, build fingerprint or install id.',
			'Sentinel takes source maps up to 5 MB. npx sentinel-expo upload-sourcemaps drops the node_modules source text and the Hermes-only fields first (about 4 MB down to 1 MB); a bare React Native map uploaded as built may need the same.',
			`Docs: ${SENTINEL_JS_URL}/tree/main/expo`,
		],
		steps: ({ dsn = DSN_PLACEHOLDER, project = PROJECT_PLACEHOLDER }) => [
			{
				title: 'Install the Expo package',
				description:
					'Expo SDK 58+. Without Expo, install only the core package and skip to the bare React Native step.',
				language: 'Terminal',
				code: `npx expo install ${SENTINEL_EXPO_PACKAGE} ${SENTINEL_JS_PACKAGE} expo-constants expo-file-system`,
			},
			{
				title: 'Add the config plugin',
				description:
					'It stores the DSN and the project slug in the app config, and makes the iOS release build write its source map. Run npx expo prebuild (or let EAS Build do it) afterwards.',
				language: 'app.json',
				code: `{\n  "expo": {\n    "plugins": [\n      ["${SENTINEL_EXPO_PACKAGE}", { "dsn": "${dsn}", "project": "${project}" }]\n    ]\n  }\n}`,
			},
			{
				title: 'Start it in the entry file',
				description:
					'Once, before the first render (app/_layout.tsx with Expo Router). The release defaults to <slug>@<version>+<build number>, the queue to a file in the app’s cache folder.',
				language: 'app/_layout.tsx',
				code: `import { Sentinel } from "${SENTINEL_EXPO_PACKAGE}";\n\nSentinel.start();\n\n// After informing the user:\nSentinel.grantConsent();`,
			},
			{
				title: 'Upload source maps after each release build',
				description:
					'With an API token with the "write" scope, read only from the environment. The command finds the iOS and Android maps of the last release build and sends them under the release the app sends; events received before the upload are mapped again.',
				language: 'Terminal',
				code: `export SENTINEL_AUTH_TOKEN=<API token with the write scope>\nnpx sentinel-expo upload-sourcemaps\n\n# Dry run: npx sentinel-expo upload-sourcemaps --dry-run`,
			},
			{
				title: 'Bare React Native (without Expo)',
				description: 'Pass your own storage and release.',
				language: 'index.js',
				code: `import AsyncStorage from "@react-native-async-storage/async-storage";\nimport { Sentinel } from "${SENTINEL_JS_PACKAGE}/react-native";\n\nSentinel.start({ dsn: "${dsn}", release: "my-app@1.0.0+1", storage: AsyncStorage });`,
			},
			{
				title: 'Bare React Native: upload source maps',
				description:
					'iOS: at the top of the "Bundle React Native code and images" build phase, add mkdir -p "$PROJECT_DIR/build/sentinel" and export SOURCEMAP_FILE="$PROJECT_DIR/build/sentinel/main.jsbundle.map" (React Native composes it with the Hermes map). Android release builds write the map by themselves. Use the release the app sends and an API token with the "write" scope.',
				language: 'CI',
				code: [
					`SENTINEL_URL=${ingestOrigin(dsn)}`,
					'RELEASE=my-app@1.0.0+1  # the release the app sends',
					`curl -fsS "$SENTINEL_URL/api/0/projects/sentinel/${project}/sourcemaps/?release=$RELEASE&fileUrl=main.jsbundle" \\`,
					'  -H "Authorization: Bearer $SENTINEL_AUTH_TOKEN" --data-binary @ios/build/sentinel/main.jsbundle.map',
					`curl -fsS "$SENTINEL_URL/api/0/projects/sentinel/${project}/sourcemaps/?release=$RELEASE&fileUrl=index.android.bundle" \\`,
					'  -H "Authorization: Bearer $SENTINEL_AUTH_TOKEN" --data-binary @android/app/build/generated/sourcemaps/react/release/index.android.bundle.map',
				].join('\n'),
			},
			{
				title: 'Send a test event',
				description: 'After grantConsent(), it shows up under Issues in a few seconds.',
				language: 'App.tsx',
				code: 'Sentinel.capture({ message: "Hello from Sentinel JS", level: "info" });',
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
			'Sentinel JS contract envelope (test/fixtures/sentinel-js-handled-error.envelope) accepted by the worker, and its examples/node sent to a local and the production Sentinel',
		browser: false,
		notes: [
			'ESM only: import it (CommonJS on Node 22.12+ can also require() it).',
			'Uncaught exceptions and unhandled rejections are captured; the process still exits as Node does, after up to 2 s spent sending. beforeExit and SIGTERM send what is waiting.',
			SENTINEL_JS_PRIVACY,
			`Docs: ${SENTINEL_JS_URL}`,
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
			'Upload the bundle’s source map per release (step below) and stack traces show your .ts files and lines; without it they point into the bundle (index.js:120). Cloudflare’s own source maps only remap its logs, never error.stack inside the Worker.',
			SENTINEL_JS_PRIVACY,
			'Same Cloudflare account as Sentinel? A service binding to its SentinelRpc entrypoint skips the public HTTP hop, without the SDK (see the README, "Service Binding with RPC").',
		],
		steps: ({ dsn = DSN_PLACEHOLDER, project = PROJECT_PLACEHOLDER }) => [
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
				code: `import { withSentinel } from "${SENTINEL_JS_PACKAGE}/cloudflare";\nimport { sentinel } from "${SENTINEL_JS_PACKAGE}/hono";\nimport { Hono } from "hono";\n\nconst app = new Hono<{ Bindings: Env }>();\napp.use("*", sentinel());\n\nexport default withSentinel(\n  (env: Env) => ({ dsn: env.SENTINEL_DSN, release: env.RELEASE }),\n  app,\n);`,
			},
			{
				title: 'Deploy with a release and upload its source map',
				description:
					'Declare RELEASE under vars in wrangler.jsonc (so Env has it); --var sets it per deploy. Wrangler 4.150+ writes dist/index.js.map by default (older versions: "upload_source_maps": true). The API token needs the "write" scope; errors that arrived before the upload are mapped again.',
				language: 'CI',
				code: [
					`SENTINEL_URL=${ingestOrigin(dsn)}`,
					'RELEASE=my-worker@$(git rev-parse --short HEAD)',
					'npx wrangler deploy --outdir dist --var RELEASE:$RELEASE',
					`curl -fsS "$SENTINEL_URL/api/0/projects/sentinel/${project}/sourcemaps/?release=$RELEASE&fileUrl=index.js" \\`,
					'  -H "Authorization: Bearer $SENTINEL_AUTH_TOKEN" --data-binary @dist/index.js.map',
				].join('\n'),
			},
		],
	},
	{
		id: 'astro',
		name: 'Astro',
		summary:
			'Astro sites with Sentinel JS, our own SDK: an integration for the pages and a middleware for server routes (Cloudflare or Node adapter).',
		projectPlatform: 'javascript-astro',
		support: 'verified',
		verifiedBy:
			"Sentinel JS examples/astro: browser errors, page, streaming-component and endpoint errors in Chromium on the Node adapter, and on the Cloudflare adapter under workerd; the envelopes are the /browser and /cloudflare ones the worker's contract tests accept",
		browser: true,
		notes: [
			"The DSN is public by design: it can only send events, never read them. To keep it out of the repository, read it from the build's environment (astro.config does not load .env files; use loadEnv from vite).",
			'The middleware captures what a page, endpoint or later middleware throws, and what a layout or component throws while the page streams, with the route pattern and method as tags. Astro still shows its error page.',
			'Not captured: bugs inside Actions (Astro answers 500 with its own JSON and keeps the error): call Sentinel.capture in the action. Prerendered pages are skipped.',
			'On the Node adapter, import Sentinel from /node and read process.env.SENTINEL_DSN instead.',
			SOURCE_MAP_NOTE,
			SENTINEL_JS_PRIVACY,
			`Docs: ${SENTINEL_JS_URL}`,
		],
		steps: ({ dsn = DSN_PLACEHOLDER, project = PROJECT_PLACEHOLDER }) => [
			{
				title: 'Install the SDK',
				language: 'Terminal',
				code: `npm install ${SENTINEL_JS_PACKAGE}`,
			},
			{
				title: 'Add the integration',
				description:
					'It adds the browser SDK to every page. Without a DSN (local builds) nothing is added.',
				language: 'astro.config.mjs',
				code: `import sentinel from "${SENTINEL_JS_PACKAGE}/astro";\nimport { defineConfig } from "astro/config";\n\nexport default defineConfig({\n  integrations: [\n    sentinel({ dsn: "${dsn}", release: "my-site@1.0.0" }),\n  ],\n});`,
			},
			{
				title: 'Store the DSN for server routes',
				language: 'Terminal',
				code: `npx wrangler secret put SENTINEL_DSN\n# paste: ${dsn}`,
			},
			{
				title: 'Add the middleware (Cloudflare adapter shown)',
				description:
					'Put it first. It starts the SDK on the first request and sends through waitUntil when the page is done.',
				language: 'src/middleware.ts',
				code: `import { sentinelMiddleware } from "${SENTINEL_JS_PACKAGE}/astro";\nimport { Sentinel } from "${SENTINEL_JS_PACKAGE}/cloudflare";\nimport { env } from "cloudflare:workers";\n\nexport const onRequest = sentinelMiddleware({\n  sentinel: Sentinel,\n  start: () => ({ dsn: env.SENTINEL_DSN, release: "my-site@1.0.0" }),\n});`,
			},
			{
				title: 'Upload the browser source maps after each build',
				description:
					'Set vite.build.sourcemap = "hidden" in astro.config. With an adapter the browser files are in dist/client; a static site uses dist. Same release as the integration; the API token needs the "write" scope.',
				language: 'CI',
				code: sourceMapLoop(dsn, project, 'my-site@1.0.0', 'dist/client'),
			},
			{
				title: 'Allow the Sentinel origin in your CSP',
				language: 'Content-Security-Policy',
				code: `connect-src 'self' ${ingestOrigin(dsn)}`,
			},
			{
				title: 'Send a test event',
				description: 'From any page script. It shows up under Issues in a few seconds.',
				language: 'src/pages/index.astro',
				code: `<script>\n  import { Sentinel } from "${SENTINEL_JS_PACKAGE}/browser";\n\n  Sentinel.capture({ message: "Hello from Sentinel JS", level: "info" });\n</script>`,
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
			'Other languages (Python, PHP, Go, Android…) have no Sentinel SDK: port this reporter, which is one POST of three JSON lines, or keep the Sentry SDK the app already uses (Sentinel still accepts its events).',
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
 * (`javascript-react`, `node-express`, `cocoa`, `apple-ios`…). Platforms
 * without a Sentinel SDK (Python, PHP, Android, Go…), including the ones
 * the catalog used to list, fall back to the "No SDK (envelope)" guide.
 */
export function platformForProject(platform?: string | null): PlatformId {
	if (!platform) return 'browser';
	const exact = PLATFORMS.find((p) => p.projectPlatform === platform || p.id === platform);
	if (exact) return exact.id;
	const p = platform.toLowerCase();
	if (p.includes('cloudflare') || p.includes('workers')) return 'cloudflare-workers';
	if (p.includes('astro')) return 'astro';
	if (p.includes('react-native') || p.includes('expo')) return 'react-native';
	if (p.includes('react')) return 'react';
	if (p.includes('deno')) return 'deno';
	if (p.includes('bun')) return 'bun';
	if (p.includes('node')) return 'node';
	if (p.startsWith('javascript')) return 'browser';
	if (/cocoa|apple|ios|swift/.test(p)) return 'ios';
	return 'envelope';
}
