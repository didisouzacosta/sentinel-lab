import { describe, expect, it } from 'vitest';
import { generateFingerprint } from '../src/lib/fingerprint';
import {
	applySourceMaps,
	cleanSourcePath,
	fileUrlCandidates,
	restoreSourceMappedFrames,
	SourceMapCache,
	type SourceMapStore,
} from '../src/lib/sourcemap-apply';
import type { SentryEvent, StackFrame } from '../src/types';
import mapV1 from './fixtures/sourcemaps/app.v1.min.js.map?raw';
import mapV2 from './fixtures/sourcemaps/app.v2.min.js.map?raw';

const V1 = 'https://shop.example.com/assets/app.v1.min.js';
const V2 = 'https://shop.example.com/assets/app.v2.min.js';

/** Frames V8 printed for `shop.checkout([10, 20], 'BAD')` (test/fixtures/sourcemaps), outermost first. */
function frames(url: string, line: number): StackFrame[] {
	return [
		{ filename: 'https://shop.example.com/assets/main.js', lineno: 1, colno: 6, in_app: true },
		{ filename: url, function: 'Object.b', lineno: line, colno: 668, in_app: true },
		{ filename: url, function: 'm', lineno: line, colno: 565, in_app: true },
	];
}

function event(url = V1, line = 1, release = 'shop@1.0.0'): SentryEvent {
	return {
		event_id: 'e1',
		timestamp: '2026-12-07T12:00:00Z',
		platform: 'javascript',
		release,
		exception: {
			values: [
				{
					type: 'RangeError',
					value: 'Unknown coupon BAD',
					stacktrace: { frames: frames(url, line) },
				},
			],
		},
	};
}

function store(maps: Record<string, Record<string, string>>): SourceMapStore & { loads: number } {
	const s = {
		loads: 0,
		filesFor: (release: string) => Object.keys(maps[release] ?? {}),
		load: (release: string, fileUrl: string) => {
			s.loads++;
			return maps[release]?.[fileUrl] ?? null;
		},
	};
	return s;
}

const topFrame = (e: SentryEvent) => e.exception?.values?.[0]?.stacktrace?.frames.at(-1);

describe('applySourceMaps', () => {
	it('rewrites minified frames to the original file, line, function and context, keeping the received ones', () => {
		const e = event();
		const outcome = applySourceMaps(
			e,
			new SourceMapCache(store({ 'shop@1.0.0': { [V1]: mapV1 } })),
		);
		expect(outcome).toBe('applied');
		expect(e.tags).toMatchObject({ sourcemaps: 'applied' });

		const [main, checkout, coupon] = e.exception?.values?.[0]?.stacktrace?.frames ?? [];
		expect(main).toMatchObject({ filename: 'https://shop.example.com/assets/main.js', lineno: 1 });
		expect(coupon).toMatchObject({
			filename: 'checkout.ts',
			abs_path: 'checkout.ts',
			lineno: 6,
			colno: 9,
			// Named from the caller's call site (`m(` in checkout).
			function: 'applyCoupon',
			in_app: true,
		});
		expect(coupon?.context_line).toContain('throw new RangeError');
		expect(coupon?.pre_context?.at(-1)).toContain("if (code !== 'HALF')");
		expect(coupon?.post_context?.[0]).toContain('}');
		// The outermost mapped frame has no mapped caller: the minified name stays.
		expect(checkout).toMatchObject({ filename: 'checkout.ts', lineno: 13, function: 'Object.b' });

		const raw = e.exception?.values?.[0] as { raw_stacktrace?: { frames: StackFrame[] } };
		expect(raw.raw_stacktrace?.frames.at(-1)).toMatchObject({
			filename: V1,
			lineno: 1,
			colno: 565,
			function: 'm',
		});
	});

	it('groups two builds of the same code into one issue', () => {
		const cache = new SourceMapCache(
			store({ 'shop@1.0.0': { [V1]: mapV1 }, 'shop@1.0.1': { [V2]: mapV2 } }),
		);
		const first = event(V1, 1, 'shop@1.0.0');
		const second = event(V2, 2, 'shop@1.0.1');
		expect(generateFingerprint(first)).not.toBe(generateFingerprint(second));
		applySourceMaps(first, cache);
		applySourceMaps(second, cache);
		expect(generateFingerprint(first)).toBe(generateFingerprint(second));
	});

	it('finds a map uploaded under ~/path or, for files that are not URLs, by name', () => {
		const tilde = event(`${V1}?v=3#x`);
		expect(
			applySourceMaps(
				tilde,
				new SourceMapCache(store({ 'shop@1.0.0': { '~/assets/app.v1.min.js': mapV1 } })),
			),
		).toBe('applied');

		const worker = event('index.js');
		expect(
			applySourceMaps(worker, new SourceMapCache(store({ 'shop@1.0.0': { 'index.js': mapV1 } }))),
		).toBe('applied');
		expect(topFrame(worker)).toMatchObject({ filename: 'checkout.ts', lineno: 6 });

		// `wrangler dev` names the bundle by its build path.
		const local = event('~/shop/dist/index.js');
		expect(
			applySourceMaps(local, new SourceMapCache(store({ 'shop@1.0.0': { 'index.js': mapV1 } }))),
		).toBe('applied');
	});

	it('leaves events alone without a release, without maps for the release, or with unrelated files', () => {
		const s = store({ 'shop@1.0.0': { [V1]: mapV1 } });
		const cache = new SourceMapCache(s);
		const noRelease = event(V1, 1, '');
		expect(applySourceMaps(noRelease, cache)).toBeNull();
		const otherRelease = event(V1, 1, 'shop@9.9.9');
		expect(applySourceMaps(otherRelease, cache)).toBeNull();
		// A server error in a release that has browser maps: nothing to say, no tag.
		const server = event('/srv/app/dist/server.js');
		expect(applySourceMaps(server, cache)).toBeNull();
		for (const e of [noRelease, otherRelease, server]) {
			expect(e.tags?.sourcemaps).toBeUndefined();
			expect(e.exception?.values?.[0]).not.toHaveProperty('raw_stacktrace');
		}
		expect(s.loads).toBe(0);
	});

	it('tags missing when the file name matches a map stored under another URL', () => {
		const e = event('https://cdn.example.net/static/app.v1.min.js');
		const outcome = applySourceMaps(
			e,
			new SourceMapCache(store({ 'shop@1.0.0': { [V1]: mapV1 } })),
		);
		expect(outcome).toBe('missing');
		expect(topFrame(e)).toMatchObject({ lineno: 1, colno: 565 });
	});

	it('survives a map that does not parse, and remembers it', () => {
		const s = store({ 'shop@1.0.0': { [V1]: '{"version":3,"mappings":' } });
		const cache = new SourceMapCache(s);
		const e = event();
		expect(applySourceMaps(e, cache)).toBe('missing');
		expect(topFrame(e)).toMatchObject({ filename: V1, lineno: 1 });
		applySourceMaps(event(), cache);
		expect(s.loads).toBe(1);
	});

	it('keeps frames the map does not cover', () => {
		const e = event();
		const frame = e.exception?.values?.[0]?.stacktrace?.frames[2] as StackFrame;
		frame.lineno = 500;
		expect(applySourceMaps(e, new SourceMapCache(store({ 'shop@1.0.0': { [V1]: mapV1 } })))).toBe(
			'partial',
		);
		expect(topFrame(e)).toMatchObject({ filename: V1, lineno: 500 });
	});

	it('restores the received frames so the maps can be applied again', () => {
		const cache = new SourceMapCache(store({ 'shop@1.0.0': { [V1]: mapV1 } }));
		const e = event();
		applySourceMaps(e, cache);
		restoreSourceMappedFrames(e);
		expect(topFrame(e)).toMatchObject({ filename: V1, colno: 565 });
		expect(e.tags?.sourcemaps).toBeUndefined();
		expect(e.exception?.values?.[0]).not.toHaveProperty('raw_stacktrace');
		expect(applySourceMaps(e, cache)).toBe('applied');
	});

	it('marks sources under node_modules as not in app', () => {
		const vendored = mapV1.replace('"checkout.ts"', '"../node_modules/shop-lib/checkout.ts"');
		const e = event();
		applySourceMaps(e, new SourceMapCache(store({ 'shop@1.0.0': { [V1]: vendored } })));
		expect(topFrame(e)).toMatchObject({
			filename: 'node_modules/shop-lib/checkout.ts',
			in_app: false,
		});
	});
});

describe('SourceMapCache', () => {
	it('parses a map once, evicts by size and forgets a release on invalidate', () => {
		const s = store({ a: { [V1]: mapV1 }, b: { [V1]: mapV1 } });
		const cache = new SourceMapCache(s, (mapV1.length + 10) * 7);
		cache.get('a', V1);
		cache.get('a', V1);
		expect(s.loads).toBe(1);
		cache.get('b', V1); // pushes `a` out
		cache.get('a', V1);
		expect(s.loads).toBe(3);
		cache.invalidate('a');
		cache.get('a', V1);
		expect(s.loads).toBe(4);
		// A file-scoped invalidate keeps the release's other maps.
		cache.invalidate('a', V2);
		cache.get('a', V1);
		expect(s.loads).toBe(4);
		cache.invalidate('a', V1);
		cache.get('a', V1);
		expect(s.loads).toBe(5);
	});
});

describe('helpers', () => {
	it('lists the file_url candidates of a frame', () => {
		expect(fileUrlCandidates(`${V1}?v=2`)).toEqual([V1, '~/assets/app.v1.min.js']);
		expect(fileUrlCandidates('index.js')).toEqual(['index.js', '/index.js', '~/index.js']);
		expect(fileUrlCandidates('/index.js')).toEqual(['/index.js', 'index.js', '~/index.js']);
		expect(fileUrlCandidates('/srv/api/dist/index.js')).not.toContain('index.js');
		expect(fileUrlCandidates('dist/index.js')).not.toContain('index.js');
		expect(fileUrlCandidates('~/app/dist/index.js')).toEqual([
			'~/app/dist/index.js',
			'/~/app/dist/index.js',
			'~/~/app/dist/index.js',
			'index.js',
		]);
	});

	it('cleans source paths', () => {
		expect(cleanSourcePath('webpack://shop/./src/cart.ts')).toBe('src/cart.ts');
		expect(cleanSourcePath('../../src/cart.ts')).toBe('src/cart.ts');
		expect(cleanSourcePath('checkout.ts')).toBe('checkout.ts');
	});
});
