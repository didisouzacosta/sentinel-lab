import { SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { sourceMapChunks } from '../src/durable-objects/project-state';
import mapV1 from './fixtures/sourcemaps/app.v1.min.js.map?raw';
import mapV2 from './fixtures/sourcemaps/app.v2.min.js.map?raw';
import { adminFetch, authFetch, createTestProject, createTestUser, waitFor } from './utils';

/**
 * WM5: source maps applied at ingestion (docs/plano-source-maps-servidor.md),
 * through the real routes: upload, envelope, event and issue APIs.
 */

const V1 = 'https://shop.example.com/assets/app.v1.min.js';
const V2 = 'https://shop.example.com/assets/app.v2.min.js';

type Frame = {
	filename?: string;
	function?: string;
	lineno?: number;
	colno?: number;
	context_line?: string;
};
type StoredEvent = {
	tags?: Record<string, string>;
	exception?: {
		values: Array<{ stacktrace?: { frames: Frame[] }; raw_stacktrace?: { frames: Frame[] } }>;
	};
};

/** The frames V8 printed for `shop.checkout([10, 20], 'BAD')` (test/fixtures/sourcemaps), outermost first. */
function envelope(url: string, line: number, release: string, value: string): string {
	const eventId = crypto.randomUUID().replaceAll('-', '');
	const event = {
		event_id: eventId,
		timestamp: new Date().toISOString(),
		platform: 'javascript',
		level: 'error',
		release,
		exception: {
			values: [
				{
					type: 'RangeError',
					value,
					stacktrace: {
						frames: [
							{
								filename: 'https://shop.example.com/assets/main.js',
								lineno: 1,
								colno: 6,
								in_app: true,
							},
							{ filename: url, function: 'Object.b', lineno: line, colno: 668, in_app: true },
							{ filename: url, function: 'm', lineno: line, colno: 565, in_app: true },
						],
					},
				},
			],
		},
	};
	return [
		JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString() }),
		JSON.stringify({ type: 'event' }),
		JSON.stringify(event),
	].join('\n');
}

describe('source maps applied at ingestion (WM5)', () => {
	let token: string;
	let project: Awaited<ReturnType<typeof createTestProject>>;

	const send = async (url: string, line: number, release: string, value = 'Unknown coupon BAD') => {
		const response = await SELF.fetch(`http://localhost/api/${project.id}/envelope/`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/x-sentry-envelope',
				'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${project.publicKey}`,
			},
			body: envelope(url, line, release, value),
		});
		expect(response.status).toBe(200);
		return ((await response.json()) as { id: string }).id;
	};

	const stored = async (eventId: string) => {
		let found: { event: StoredEvent; issueId: string } | null = null;
		await waitFor(async () => {
			const response = await authFetch(
				token,
				`http://localhost/api/projects/${project.slug}/events/${eventId}`,
			);
			if (!response.ok) return false;
			found = (await response.json()) as { event: StoredEvent; issueId: string };
			return true;
		});
		return found as unknown as { event: StoredEvent; issueId: string };
	};

	const upload = async (release: string, fileUrl: string, content: string) => {
		const response = await authFetch(
			token,
			`http://localhost/api/projects/${project.slug}/sourcemaps`,
			{
				method: 'POST',
				body: JSON.stringify({ release, fileUrl, content }),
			},
		);
		expect(response.status).toBe(200);
		return (await response.json()) as { reprocessed: number };
	};

	const top = (event: StoredEvent) => event.exception?.values[0]?.stacktrace?.frames.at(-1);

	beforeAll(async () => {
		const user = await createTestUser({
			email: `sourcemaps-ingest-${Date.now()}@example.com`,
			password: 'testpassword123',
			name: 'Source Maps Ingest',
		});
		token = user.token as string;
		project = await createTestProject(token, { name: 'Source Maps Ingest' });
	});

	it('stores the original file, line and context, and groups two builds into one issue', async () => {
		await upload('shop@1.0.0', V1, mapV1);
		await upload('shop@1.0.1', '~/assets/app.v2.min.js', mapV2);

		const first = await stored(await send(V1, 1, 'shop@1.0.0'));
		expect(top(first.event)).toMatchObject({
			filename: 'checkout.ts',
			lineno: 6,
			function: 'applyCoupon',
		});
		expect(top(first.event)?.context_line).toContain('throw new RangeError');
		expect(first.event.tags).toMatchObject({ sourcemaps: 'applied' });
		expect(first.event.exception?.values[0]?.raw_stacktrace?.frames.at(-1)).toMatchObject({
			filename: V1,
			colno: 565,
		});

		const second = await stored(await send(V2, 2, 'shop@1.0.1'));
		expect(top(second.event)).toMatchObject({ filename: 'checkout.ts', lineno: 6 });
		expect(second.issueId).toBe(first.issueId);

		// The issue's culprit reads the original code too.
		const issue = await authFetch(
			token,
			`http://localhost/api/projects/${project.slug}/issues/${first.issueId}`,
		);
		const { issue: data } = (await issue.json()) as { issue: { culprit: string | null } };
		expect(data.culprit ?? '').toContain('checkout.ts');
	});

	it('maps events received before the upload, keeps them in their issue, and sends new ones there', async () => {
		// Another message: its own issue (the first test's issue already owns the mapped fingerprint).
		const early = await stored(await send(V1, 1, 'shop@2.0.0', 'Coupon service down'));
		expect(top(early.event)).toMatchObject({ filename: V1, lineno: 1 });
		expect(early.event.tags?.sourcemaps).toBeUndefined();

		const { reprocessed } = await upload('shop@2.0.0', V1, mapV1);
		expect(reprocessed).toBe(1);

		const again = await stored(
			(await authFetch(
				token,
				`http://localhost/api/projects/${project.slug}/issues/${early.issueId}/events?limit=10`,
			)
				.then((r) => r.json() as Promise<{ events: Array<{ event_id: string }> }>)
				.then((r) => r.events[0]?.event_id)) as string,
		);
		expect(again.issueId).toBe(early.issueId);
		expect(top(again.event)).toMatchObject({ filename: 'checkout.ts', lineno: 6 });
		expect(again.event.tags).toMatchObject({ sourcemaps: 'applied' });

		// A new event of the same release, mapped at ingestion, lands in the same issue.
		const later = await stored(await send(V1, 1, 'shop@2.0.0', 'Coupon service down'));
		expect(later.issueId).toBe(early.issueId);
	});

	it('stores maps over SQLite’s 2 MB value limit in pieces, and replaces them whole', async () => {
		// A React Native map is ~4 MB even for a small app; pad a real map to 4.5 MB with
		// multi-byte text (UTF-8 bytes > UTF-16 units) and an astral character at every piece edge.
		const big = JSON.parse(mapV1) as { sourcesContent: string[]; sources: string[] };
		big.sources.push('vendor.js');
		big.sourcesContent.push('é😀'.repeat(1_500_000));
		const content = JSON.stringify(big);
		expect(new TextEncoder().encode(content).length).toBeGreaterThan(4 * 1024 * 1024);
		expect(content.length).toBeLessThan(5_242_880);
		await upload('shop@6.0.0', V1, content);

		const event = await stored(await send(V1, 1, 'shop@6.0.0'));
		expect(top(event.event)).toMatchObject({ filename: 'checkout.ts', lineno: 6 });
		const fetched = await authFetch(
			token,
			`http://localhost/api/projects/${project.slug}/sourcemaps?release=shop@6.0.0`,
		);
		const { sourceMaps } = (await fetched.json()) as {
			sourceMaps: Array<{ id: string; size: number }>;
		};
		expect(sourceMaps[0]?.size).toBe(new TextEncoder().encode(content).length);

		// Re-uploading the small map replaces every piece of the big one.
		await upload('shop@6.0.0', V1, mapV1);
		const again = await stored(await send(V1, 1, 'shop@6.0.0', 'After replace'));
		expect(top(again.event)).toMatchObject({ filename: 'checkout.ts', lineno: 6 });
	});

	it('splits map text without breaking surrogate pairs', () => {
		const text = `ab😀cd😀`;
		const chunks = sourceMapChunks(text, 3);
		expect(chunks.join('')).toBe(text);
		// No chunk starts or ends in the middle of a surrogate pair.
		expect(chunks).toEqual(['ab', '😀c', 'd😀']);
		expect(sourceMapChunks('', 3)).toEqual([]);
		// A size that cannot hold a pair still ends (the pair is split, never looped on).
		expect(sourceMapChunks('😀', 1).join('')).toBe('😀');
	});

	it('keeps accepting events when the stored map is broken', async () => {
		await upload('shop@3.0.0', V1, '{"version":3,"sources":[],"mappings":"!!"}');
		const event = await stored(await send(V1, 1, 'shop@3.0.0'));
		expect(top(event.event)).toMatchObject({ filename: V1, lineno: 1, colno: 565 });
	});

	it('forgets a deleted map', async () => {
		await upload('shop@4.0.0', V1, mapV1);
		const list = await authFetch(
			token,
			`http://localhost/api/projects/${project.slug}/sourcemaps?release=shop@4.0.0`,
		);
		const { sourceMaps } = (await list.json()) as { sourceMaps: Array<{ id: string }> };
		const removed = await authFetch(
			token,
			`http://localhost/api/projects/${project.slug}/sourcemaps/${sourceMaps[0]?.id}`,
			{ method: 'DELETE' },
		);
		expect(removed.status).toBe(200);
		const event = await stored(await send(V1, 1, 'shop@4.0.0'));
		expect(top(event.event)).toMatchObject({ filename: V1, lineno: 1 });
	});

	it('takes uploads from CI under /api/0 with a token: raw map or JSON, write scope only', async () => {
		const mint = async (scopes: string[]) => {
			const response = await authFetch(token, 'http://localhost/api/auth/tokens', {
				method: 'POST',
				body: JSON.stringify({ name: `ci ${crypto.randomUUID().slice(0, 6)}`, scopes }),
			});
			expect(response.status).toBe(200);
			return ((await response.json()) as { rawToken: string }).rawToken;
		};
		const writeToken = await mint(['read', 'write']);
		const readToken = await mint(['read']);
		const path = `http://localhost/api/0/projects/sentinel/${project.slug}/sourcemaps/`;
		const query = `?release=shop%405.0.0&fileUrl=${encodeURIComponent(V1)}`;

		// `curl --data-binary @app.js.map`: the map is the body.
		const raw = await SELF.fetch(`${path}${query}`, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${writeToken}`,
				'Content-Type': 'application/octet-stream',
			},
			body: mapV1,
		});
		expect(raw.status).toBe(200);
		expect(await raw.json()).toMatchObject({
			sourceMap: { release: 'shop@5.0.0', fileUrl: V1 },
		});

		const json = await SELF.fetch(path, {
			method: 'POST',
			headers: { Authorization: `Bearer ${writeToken}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({
				release: 'shop@5.0.0',
				fileUrl: '~/assets/app.v2.min.js',
				content: mapV2,
			}),
		});
		expect(json.status).toBe(200);

		const denied = await SELF.fetch(`${path}${query}`, {
			method: 'POST',
			headers: { Authorization: `Bearer ${readToken}` },
			body: mapV1,
		});
		expect(denied.status).toBe(403);

		const notJson = await SELF.fetch(`${path}${query}`, {
			method: 'POST',
			headers: { Authorization: `Bearer ${writeToken}` },
			body: 'not a map',
		});
		expect(notJson.status).toBe(400);

		// The project's id works too, and the list answers to a read token.
		const list = await SELF.fetch(
			`http://localhost/api/0/projects/sentinel/${project.id}/sourcemaps?release=shop%405.0.0`,
			{ headers: { Authorization: `Bearer ${readToken}` } },
		);
		expect(list.status).toBe(200);
		const { sourceMaps } = (await list.json()) as { sourceMaps: Array<{ fileUrl: string }> };
		expect(sourceMaps.map((m) => m.fileUrl).sort()).toEqual(['~/assets/app.v2.min.js', V1].sort());

		const event = await stored(await send(V1, 1, 'shop@5.0.0'));
		expect(top(event.event)).toMatchObject({ filename: 'checkout.ts', lineno: 6 });

		// The MCP reads the mapped issue (criterion 3).
		const mcp = await SELF.fetch('http://localhost/mcp', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${readToken}`,
				'Content-Type': 'application/json',
				Accept: 'application/json, text/event-stream',
			},
			body: JSON.stringify({
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: {
					name: 'get_issue',
					arguments: { project: project.slug, issue_id: event.issueId },
				},
			}),
		});
		const answer = await mcp.text();
		expect(answer).toContain('checkout.ts');
		expect(answer).not.toContain('app.v1.min.js:1:565');

		// An unencoded `+` (semver build metadata) stays a `+`.
		const plus = await SELF.fetch(
			`${path}?release=shop@5.0.0+build.7&fileUrl=${encodeURIComponent(V1)}`,
			{ method: 'POST', headers: { Authorization: `Bearer ${writeToken}` }, body: mapV1 },
		);
		expect(plus.status).toBe(200);
		expect(await plus.json()).toMatchObject({ sourceMap: { release: 'shop@5.0.0+build.7' } });

		// The body is not read past the cap.
		const huge = await SELF.fetch(`${path}${query}`, {
			method: 'POST',
			headers: { Authorization: `Bearer ${writeToken}` },
			body: 'x'.repeat(13 * 1024 * 1024),
		});
		expect(huge.status).toBe(413);
	});

	it('makes room in a full quota by dropping the oldest whole release (owners only), and refuses one release filling it', async () => {
		const own = await createTestProject(token, { name: 'Source Maps Quota' });
		const tiny = '{"version":3,"sources":[],"mappings":""}';
		const put = (release: string, fileUrl: string, as = token) =>
			authFetch(as, `http://localhost/api/projects/${own.slug}/sourcemaps`, {
				method: 'POST',
				body: JSON.stringify({ release, fileUrl, content: tiny }),
			});
		for (let i = 0; i < 100; i++) expect((await put('old@1', `~/a${i}.js`)).status).toBe(200);
		for (let i = 0; i < 100; i++) expect((await put('new@2', `~/b${i}.js`)).status).toBe(200);

		// A plain member cannot delete maps, so cannot make room either.
		const member = await createTestUser({
			email: `sourcemaps-member-${Date.now()}@example.com`,
			password: 'testpassword123',
			name: 'Source Maps Member',
		});
		const add = await adminFetch(`http://localhost/api/admin/projects/${own.id}/members`, {
			method: 'POST',
			body: JSON.stringify({ email: member.email, role: 'member' }),
		});
		expect(add.ok).toBe(true);
		const refusedMember = await put('next@3', '~/c.js', member.token as string);
		expect(refusedMember.status).toBe(400);
		expect(await refusedMember.json()).toMatchObject({ error: 'quota_exceeded' });

		// The owner: the oldest release goes as a whole.
		const made = await put('next@3', '~/c.js');
		expect(made.status).toBe(200);
		expect(await made.json()).toMatchObject({ evictedReleases: ['old@1'] });
		const list = async (release: string) => {
			const response = await authFetch(
				token,
				`http://localhost/api/projects/${own.slug}/sourcemaps?release=${release}`,
			);
			return ((await response.json()) as { sourceMaps: Array<{ fileUrl: string }> }).sourceMaps;
		};
		expect(await list('old@1')).toHaveLength(0);
		expect(await list('new@2')).toHaveLength(100);
		expect(await list('next@3')).toHaveLength(1);

		// Replacing a stored map never counts.
		expect((await put('new@2', '~/b0.js')).status).toBe(200);

		// One release with the whole quota: nothing else to drop.
		const solo = await createTestProject(token, { name: 'Source Maps Solo' });
		const putSolo = (fileUrl: string) =>
			authFetch(token, `http://localhost/api/projects/${solo.slug}/sourcemaps`, {
				method: 'POST',
				body: JSON.stringify({ release: 'big@1', fileUrl, content: tiny }),
			});
		for (let i = 0; i < 200; i++) expect((await putSolo(`~/s${i}.js`)).status).toBe(200);
		const refused = await putSolo('~/s200.js');
		expect(refused.status).toBe(400);
		expect(await refused.json()).toMatchObject({ error: 'quota_exceeded' });
	});
});
