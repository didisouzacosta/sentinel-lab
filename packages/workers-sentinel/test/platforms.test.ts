import { describe, expect, it } from 'vitest';
import { getPlatform, ingestOrigin, PLATFORMS, platformForProject } from '../src/lib/platforms';

const DSN = 'https://abc123@sentinel.example.com/42';

describe('platform catalog', () => {
	it('has unique ids and stored platform values', () => {
		expect(new Set(PLATFORMS.map((p) => p.id)).size).toBe(PLATFORMS.length);
		expect(new Set(PLATFORMS.map((p) => p.projectPlatform)).size).toBe(PLATFORMS.length);
	});

	it('fills the DSN into every guide and never leaks the placeholder when one is given', () => {
		for (const guide of PLATFORMS) {
			const steps = guide.steps({ dsn: DSN });
			expect(steps.length, guide.id).toBeGreaterThan(0);
			const code = steps.map((s) => s.code).join('\n');
			expect(code, guide.id).toContain(DSN);
			expect(code, guide.id).not.toContain('<your DSN>');
			expect(code, guide.id).not.toContain('<your Sentinel');
		}
	});

	it('uses a placeholder when the DSN is unknown', () => {
		const code = getPlatform('node')
			.steps({})
			.map((s) => s.code)
			.join('\n');
		expect(code).toContain('<your DSN>');
	});

	it("recommends Sentinel's own JavaScript SDK in browsers, Astro, Node, Workers, Deno and Bun, with no Sentry SDK alternative", () => {
		for (const id of [
			'browser',
			'react',
			'react-native',
			'astro',
			'node',
			'cloudflare-workers',
			'deno',
			'bun',
		] as const) {
			const guide = getPlatform(id);
			const code = guide
				.steps({ dsn: DSN })
				.map((s) => s.code)
				.join('\n');
			expect(code, id).toContain('@didisouzacosta/sentinel');
			expect(code, id).not.toContain('@sentry/');
			expect(guide.notes.join(' '), id).not.toMatch(/sentry/i);
		}
		// Bun is not tested (D15); the others are.
		expect(getPlatform('bun').support).toBe('protocol');
		expect(getPlatform('bun').summary).toMatch(/not tested/i);
		for (const id of [
			'browser',
			'react',
			'react-native',
			'astro',
			'node',
			'cloudflare-workers',
			'deno',
		] as const) {
			expect(getPlatform(id).support, id).toBe('verified');
		}
	});

	it('lists only SDKs Sentinel maintains', () => {
		expect(PLATFORMS.map((p) => p.id)).toEqual([
			'browser',
			'react',
			'react-native',
			'node',
			'cloudflare-workers',
			'astro',
			'deno',
			'bun',
			'ios',
			'envelope',
		]);
		const usesSentrySdk = PLATFORMS.filter((p) =>
			p
				.steps({ dsn: DSN })
				.some((s) => /@sentry\/|sentry-sdk|sentry\/sentry|io\.sentry:/.test(s.code)),
		).map((p) => p.id);
		expect(usesSentrySdk).toEqual([]);
	});

	it('the React guide starts the browser SDK and adds the root handlers and the boundary', () => {
		const code = getPlatform('react')
			.steps({ dsn: DSN })
			.map((s) => s.code)
			.join('\n');
		expect(code).toContain('@didisouzacosta/sentinel/browser');
		expect(code).toContain('createRoot(document.getElementById("root")!, rootErrorHandlers())');
		expect(code).toContain('<ErrorBoundary');
		expect(code).toContain(`dsn: "${DSN}"`);
	});

	it('the No SDK reporter sends an ISO timestamp, which Sentinel keeps (D24)', () => {
		const code = getPlatform('envelope')
			.steps({ dsn: DSN })
			.map((s) => s.code)
			.join('\n');
		expect(code).toContain('timestamp: new Date().toISOString()');
		expect(code).not.toContain('Date.now() / 1000');
	});

	it('marks verified entries with where they were verified', () => {
		for (const guide of PLATFORMS) {
			if (guide.support === 'verified') expect(guide.verifiedBy, guide.id).toBeTruthy();
		}
	});

	it('browser-side guides tell you to open the CSP for the ingest origin', () => {
		expect(ingestOrigin(DSN)).toBe('https://sentinel.example.com');
		for (const id of ['browser', 'react', 'astro', 'envelope'] as const) {
			const code = getPlatform(id)
				.steps({ dsn: DSN })
				.map((s) => s.code)
				.join('\n');
			expect(code, id).toContain("connect-src 'self' https://sentinel.example.com");
		}
	});

	it('web and Workers guides upload source maps through the token API, never with a credential', () => {
		for (const id of ['browser', 'react', 'astro', 'cloudflare-workers'] as const) {
			const step = getPlatform(id)
				.steps({ dsn: DSN, project: 'shop' })
				.find((s) => /source map/i.test(s.title));
			expect(step, id).toBeDefined();
			const code = step?.code ?? '';
			expect(code, id).toContain('SENTINEL_URL=https://sentinel.example.com');
			expect(code, id).toContain(
				'"$SENTINEL_URL/api/0/projects/sentinel/shop/sourcemaps/?release=$RELEASE&fileUrl=',
			);
			expect(code, id).toContain('Bearer $SENTINEL_AUTH_TOKEN');
			expect(code, id).toContain('--data-binary');
			expect(code, id).not.toMatch(/wst_/);
		}
		const worker = getPlatform('cloudflare-workers').steps({ dsn: DSN });
		expect(worker.map((s) => s.code).join('\n')).toContain('release: env.RELEASE');
		expect(worker.at(-1)?.code).toContain('fileUrl=index.js');
		expect(worker.at(-1)?.code).toContain('<project-slug>');
	});

	it('React Native / Expo: the Expo package with the plugin, consent and the upload command', () => {
		const guide = getPlatform('react-native');
		const code = guide
			.steps({ dsn: DSN, project: 'shop-app' })
			.map((s) => s.code)
			.join('\n');
		expect(code).toContain(
			'npx expo install @didisouzacosta/sentinel-expo @didisouzacosta/sentinel',
		);
		expect(code).toContain(
			`["@didisouzacosta/sentinel-expo", { "dsn": "${DSN}", "project": "shop-app" }]`,
		);
		expect(code).toContain('Sentinel.grantConsent()');
		expect(code).toContain('npx sentinel-expo upload-sourcemaps');
		expect(code).toContain('@didisouzacosta/sentinel/react-native');
		expect(code).not.toMatch(/wst_[a-z0-9]/i);
		expect(guide.browser).toBe(false);
		expect(guide.notes.join(' ')).toMatch(/SentinelKit/);
	});

	it('maps stored project platforms to a guide', () => {
		const cases: Array<[string | null | undefined, string]> = [
			[undefined, 'browser'],
			['javascript', 'browser'],
			['javascript-react', 'react'],
			['javascript-react-router', 'react'],
			['react-native', 'react-native'],
			['expo', 'react-native'],
			['javascript-vue', 'browser'],
			['javascript-astro', 'astro'],
			['node', 'node'],
			['node-express', 'node'],
			['cloudflare-workers', 'cloudflare-workers'],
			['node-cloudflare-workers', 'cloudflare-workers'],
			['deno', 'deno'],
			['bun', 'bun'],
			['cocoa', 'ios'],
			['apple-ios', 'ios'],
			['envelope', 'envelope'],
			// No Sentinel SDK, including platforms the catalog used to list: the No SDK guide.
			['python', 'envelope'],
			['python-django', 'envelope'],
			['php', 'envelope'],
			['php-laravel', 'envelope'],
			['android', 'envelope'],
			['java', 'envelope'],
			['other', 'envelope'],
			['ruby', 'envelope'],
			['go', 'envelope'],
		];
		for (const [stored, expected] of cases) {
			expect(platformForProject(stored), String(stored)).toBe(expected);
		}
	});
});
