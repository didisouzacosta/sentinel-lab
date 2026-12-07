import { SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import envelope from './fixtures/sentinel-js-handled-error.envelope?raw';
import { authFetch, createTestProject, createTestUser } from './utils';

// Contract with the JavaScript SDK (github.com/didisouzacosta/sentinel-js).
// The fixture is a byte-for-byte copy of test/fixtures/handled-error.envelope
// in that repository, which the SDK's own contract test proves it produces.
// If this test fails, the SDK and the server disagree: update both
// repositories together.

const BASE = 'http://localhost';

describe('sentinel-js envelope contract', () => {
	let token: string;
	let project: Awaited<ReturnType<typeof createTestProject>>;

	beforeAll(async () => {
		const user = await createTestUser({
			email: `sentinel-js-${Date.now()}@example.com`,
			password: 'testpassword123',
			name: 'sentinel-js Contract',
		});
		token = user.token!;
		project = await createTestProject(token, { name: 'sentinel-js Contract', platform: 'node' });
	});

	it('ingests the SDK envelope and groups it as the SDK expects', async () => {
		const ingestId = new URL(project.dsn).pathname.split('/').filter(Boolean).pop()!;
		const res = await SELF.fetch(`${BASE}/api/${ingestId}/envelope/`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/x-sentry-envelope',
				'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=sentinel.javascript/0.2.1, sentry_key=${project.publicKey}`,
			},
			body: envelope,
		});

		expect(res.status).toBe(200);
		expect(((await res.json()) as { id: string }).id).toBe('5e3f1c2a9b8d4e7f8a6b5c4d3e2f1a0b');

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
			title: 'PaymentError: Card declined',
			level: 'error',
			platform: 'node',
			culprit: 'src/checkout.ts in CheckoutService.pay at line 42',
		});

		// The stored event keeps the SDK's privacy choices. (Not the timestamp: the
		// fixture's date is fixed and the server replaces dates over a day old.)
		const eventsRes = await authFetch(
			token,
			`${BASE}/api/projects/${project.slug}/issues/${issues[0].id}/events`,
		);
		const { events } = (await eventsRes.json()) as {
			events: Array<{ data?: Record<string, unknown> } & Record<string, unknown>>;
		};
		const data = (events[0].data ?? events[0]) as Record<string, unknown>;
		expect(data.user).toEqual({ id: 'business_42' });
		expect(data.tags).toEqual({ route: '/orders/:id' });
		expect(JSON.stringify(data)).not.toContain('Bearer');
	});
});
