import { SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import envelope from './fixtures/sentinel-js-browser-error.envelope?raw';
import { authFetch, createTestProject, createTestUser } from './utils';

// Contract with the browser entry of the JavaScript SDK
// (github.com/didisouzacosta/sentinel-js, `@didisouzacosta/sentinel/browser`).
// The fixture is a byte-for-byte copy of test/fixtures/browser-error.envelope
// in that repository. The browser sends a CORS "simple" request: a text/plain
// body, no X-Sentry-Auth and no sentry_key, with the DSN in the envelope
// header as the only credential. If this test fails, update both
// repositories together.

const BASE = 'http://localhost';
const FIXTURE_DSN = 'https://contractkey@sentinel.example.com/1';

describe('sentinel-js browser envelope contract', () => {
	let token: string;
	let project: Awaited<ReturnType<typeof createTestProject>>;

	beforeAll(async () => {
		const user = await createTestUser({
			email: `sentinel-js-browser-${Date.now()}@example.com`,
			password: 'testpassword123',
			name: 'sentinel-js Browser Contract',
		});
		token = user.token!;
		project = await createTestProject(token, {
			name: 'sentinel-js Browser Contract',
			platform: 'javascript',
		});
	});

	it('ingests the cross-origin text/plain envelope with the DSN header as the credential', async () => {
		const ingestId = new URL(project.dsn).pathname.split('/').filter(Boolean).pop()!;
		// The fixture names a placeholder DSN; point its header at this project.
		const body = envelope.replace(
			JSON.stringify(FIXTURE_DSN),
			JSON.stringify(`https://${project.publicKey}@sentinel.example.com/${ingestId}`),
		);
		expect(body).not.toBe(envelope);
		const res = await SELF.fetch(`${BASE}/api/${ingestId}/envelope/`, {
			method: 'POST',
			headers: {
				'Content-Type': 'text/plain;charset=UTF-8',
				Origin: 'https://shop.example.com',
			},
			body,
		});

		expect(res.status).toBe(200);
		expect(res.headers.get('access-control-allow-origin')).toBe('*');
		expect(((await res.json()) as { id: string }).id).toBe('7b1d0c9e8f6a4b3c2d1e0f9a8b7c6d5e');

		const list = await authFetch(token, `${BASE}/api/projects/${project.slug}/issues?limit=10`);
		const { issues } = (await list.json()) as {
			issues: Array<{
				id: string;
				title: string;
				culprit: string | null;
				level: string;
				platform: string;
			}>;
		};
		expect(issues).toHaveLength(1);
		expect(issues[0]).toMatchObject({
			title: "TypeError: Cannot read properties of undefined (reading 'total')",
			level: 'error',
			platform: 'javascript',
			culprit: 'https://shop.example.com/assets/index-4f2a.js in renderSummary at line 1',
		});

		const eventsRes = await authFetch(
			token,
			`${BASE}/api/projects/${project.slug}/issues/${issues[0].id}/events`,
		);
		const { events } = (await eventsRes.json()) as {
			events: Array<{ data?: Record<string, unknown> } & Record<string, unknown>>;
		};
		const data = (events[0].data ?? events[0]) as Record<string, unknown>;
		expect(data.release).toBe('shop-web@2.3.0');
		expect(data.user).toEqual({ id: 'visitor_9' });
		expect(data.request).toMatchObject({
			url: 'https://shop.example.com/checkout?session=%5BFiltered%5D',
		});
		// Frames keep the script URL (no query): the key source maps are looked up by.
		const frames = (
			data.exception as { values: Array<{ stacktrace: { frames: Array<{ filename: string }> } }> }
		).values[0].stacktrace.frames;
		expect(frames.at(-1)?.filename).toBe('https://shop.example.com/assets/index-4f2a.js');
	});

	it('refuses the same body without a valid key in the envelope header', async () => {
		const ingestId = new URL(project.dsn).pathname.split('/').filter(Boolean).pop()!;
		const res = await SELF.fetch(`${BASE}/api/${ingestId}/envelope/`, {
			method: 'POST',
			headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
			body: envelope,
		});
		expect(res.status).toBe(401);
	});
});
