import { SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import envelope from './fixtures/sentinel-js-react-native-fatal.envelope?raw';
import hermesMap from './fixtures/sourcemaps/main.jsbundle.map?raw';
import { authFetch, createTestProject, createTestUser, waitFor } from './utils';

// Contract with the React Native entry of the JavaScript SDK
// (github.com/didisouzacosta/sentinel-js, `@didisouzacosta/sentinel/react-native`,
// used by `@didisouzacosta/sentinel-expo`). The envelope is a byte-for-byte
// copy of test/fixtures/react-native-fatal.envelope in that repository: a
// fatal error from an iOS release build, frames named after the bundle
// (`main.jsbundle`) with Hermes bytecode offsets as columns. The map is a
// small hand-built stand-in for the composed Metro + Hermes map (all on line
// 1, keyed by offset), uploaded the way `npx sentinel-expo upload-sourcemaps`
// does. If this test fails, update both repositories together.

const BASE = 'http://localhost';
const RELEASE = 'shop@1.4.0+52';

type Frame = {
	filename?: string;
	function?: string;
	lineno?: number;
	colno?: number;
	in_app?: boolean;
	context_line?: string;
};

describe('sentinel-js React Native envelope contract', () => {
	let token: string;
	let project: Awaited<ReturnType<typeof createTestProject>>;

	beforeAll(async () => {
		const user = await createTestUser({
			email: `sentinel-js-rn-${Date.now()}@example.com`,
			password: 'testpassword123',
			name: 'sentinel-js React Native Contract',
		});
		token = user.token!;
		project = await createTestProject(token, {
			name: 'sentinel-js React Native Contract',
			platform: 'react-native',
		});
	});

	it('maps a Hermes fatal error with the map uploaded by the Expo command', async () => {
		// The upload command: a write token, the raw map, release and bundle name in the query.
		const minted = await authFetch(token, `${BASE}/api/auth/tokens`, {
			method: 'POST',
			body: JSON.stringify({ name: 'expo ci', scopes: ['read', 'write'] }),
		});
		const { rawToken } = (await minted.json()) as { rawToken: string };
		const upload = await SELF.fetch(
			`${BASE}/api/0/projects/sentinel/${encodeURIComponent(project.slug)}/sourcemaps/?release=${encodeURIComponent(RELEASE)}&fileUrl=main.jsbundle`,
			{
				method: 'POST',
				headers: {
					Authorization: `Bearer ${rawToken}`,
					'Content-Type': 'application/octet-stream',
				},
				body: hermesMap,
			},
		);
		expect(upload.status).toBe(200);
		expect(await upload.json()).toMatchObject({
			sourceMap: { release: RELEASE, fileUrl: 'main.jsbundle' },
			reprocessed: 0,
		});

		// The app's send: X-Sentry-Auth (no CORS on a device); the envelope header has no DSN.
		const ingestId = new URL(project.dsn).pathname.split('/').filter(Boolean).pop()!;
		const body = envelope;
		const res = await SELF.fetch(`${BASE}/api/${ingestId}/envelope/`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/x-sentry-envelope',
				'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=sentinel.javascript/0.4.0, sentry_key=${project.publicKey}`,
			},
			body,
		});
		expect(res.status).toBe(200);
		const eventId = ((await res.json()) as { id: string }).id;
		expect(eventId).toBe('3c9e2a7b1f8d4e6a9b0c5d2e7f1a8b4c');

		let stored: { event: Record<string, unknown>; issueId: string } | null = null;
		await waitFor(async () => {
			const r = await authFetch(token, `${BASE}/api/projects/${project.slug}/events/${eventId}`);
			if (!r.ok) return false;
			stored = (await r.json()) as { event: Record<string, unknown>; issueId: string };
			return true;
		});
		const { event, issueId } = stored as unknown as {
			event: Record<string, unknown>;
			issueId: string;
		};

		expect(event).toMatchObject({
			level: 'fatal',
			release: RELEASE,
			tags: expect.objectContaining({ sourcemaps: 'applied' }),
			contexts: expect.objectContaining({ os: { name: 'iOS', version: '27.2' } }),
		});
		const exception = (
			event.exception as {
				values: Array<{
					mechanism?: { handled?: boolean };
					stacktrace: { frames: Frame[] };
					raw_stacktrace?: { frames: Frame[] };
				}>;
			}
		).values[0]!;
		expect(exception.mechanism?.handled).toBe(false);
		const frames = exception.stacktrace.frames;
		// Innermost last: the throwing line in App.tsx, then the caller.
		expect(frames.at(-1)).toMatchObject({
			filename: 'App.tsx',
			lineno: 4,
			function: 'applyCoupon',
			in_app: true,
		});
		expect(frames.at(-1)?.context_line).toContain('cart!.total');
		expect(frames[0]).toMatchObject({ filename: 'App.tsx', lineno: 8, function: 'onPress' });
		expect(exception.raw_stacktrace?.frames.at(-1)).toMatchObject({
			filename: 'main.jsbundle',
			lineno: 1,
			colno: 20481,
		});

		const issue = await authFetch(token, `${BASE}/api/projects/${project.slug}/issues/${issueId}`);
		const { issue: data } = (await issue.json()) as {
			issue: { title: string; level: string; culprit: string | null };
		};
		expect(data).toMatchObject({
			title: "TypeError: Cannot read property 'total' of undefined",
			level: 'fatal',
		});
		expect(data.culprit ?? '').toContain('App.tsx');
	});
});
