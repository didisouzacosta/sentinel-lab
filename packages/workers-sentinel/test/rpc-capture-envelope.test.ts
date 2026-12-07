import { createExecutionContext, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { SentinelRpc } from '../src/rpc';
import { authFetch, createTestProject, createTestUser } from './utils';

/**
 * The README's "Service Binding with RPC" sends errors with no SDK: the
 * worker builds the envelope tuple itself and calls captureEnvelope. This
 * is that exact shape, so the guide stays true.
 */
describe('RPC: captureEnvelope without an SDK', () => {
	let token: string;
	let project: Awaited<ReturnType<typeof createTestProject>>;
	let rpc: SentinelRpc;

	beforeAll(async () => {
		const user = await createTestUser({
			email: `rpc-envelope-${Date.now()}@example.com`,
			password: 'testpassword123',
			name: 'RPC Envelope User',
		});
		token = user.token!;
		project = await createTestProject(token, { name: 'RPC Envelope Project' });
		rpc = new SentinelRpc(createExecutionContext(), env);
	});

	/** The README's reportError, with the binding replaced by the entrypoint itself. */
	function reportError(dsn: string, error: unknown) {
		const err = error instanceof Error ? error : new Error(String(error));
		const eventId = crypto.randomUUID().replaceAll('-', '');
		const now = new Date().toISOString();
		return {
			eventId,
			result: rpc.captureEnvelope(dsn, [
				{ event_id: eventId, sent_at: now },
				[
					[
						{ type: 'event' },
						{
							event_id: eventId,
							timestamp: now,
							platform: 'javascript',
							level: 'error',
							exception: { values: [{ type: err.name, value: err.message }] },
						},
					],
				],
			]),
		};
	}

	it('stores the event and answers with its id', async () => {
		const { eventId, result } = reportError(project.dsn, new TypeError('rpc guide probe'));
		expect(await result).toEqual({ status: 200, eventId });
		const stored = await authFetch(
			token,
			`http://localhost/api/projects/${project.slug}/events/${eventId}`,
		);
		expect(stored.status).toBe(200);
		const data = (await stored.json()) as {
			event: { exception?: { values?: Array<{ type: string; value: string }> } };
		};
		expect(data.event.exception?.values?.[0]).toMatchObject({
			type: 'TypeError',
			value: 'rpc guide probe',
		});
	});

	it('refuses a DSN whose key does not match the project', async () => {
		const forged = project.dsn.replace(/\/\/[^@]+@/, '//0000000000000000000000000000beef@');
		const { result } = reportError(forged, new Error('forged'));
		expect((await result).status).not.toBe(200);
	});
});
