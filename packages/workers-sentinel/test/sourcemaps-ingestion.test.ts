import { SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import mapV1 from './fixtures/sourcemaps/app.v1.min.js.map?raw';
import mapV2 from './fixtures/sourcemaps/app.v2.min.js.map?raw';
import { authFetch, createTestProject, createTestUser, waitFor } from './utils';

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
function envelope(
	project: { id: string },
	url: string,
	line: number,
	release: string,
	value: string,
): string {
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
			body: envelope(project, url, line, release, value),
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
});
