import { originalPositionFor, sourceContentFor, TraceMap } from '@jridgewell/trace-mapping';
import type { SentryEvent, StackFrame, Stacktrace } from '../types';
import { hasTag, setEventTag } from './symbolicate';

/**
 * Source maps applied at ingestion (docs/plano-source-maps-servidor.md, WM5).
 * ProjectState calls `applySourceMaps` before the fingerprint, so issues
 * group by the original code, and every reader (dashboard, MCP, Slack,
 * Kaneo, webhook, export) sees original files and lines. The frames as
 * received stay in `raw_stacktrace`, like native symbolication.
 *
 * Nothing here may refuse an event: a missing, broken or huge map leaves
 * the frames as they came.
 */

/** Where ProjectState keeps the maps (its `source_maps` table). */
export interface SourceMapStore {
	/** `file_url` of every map stored for a release. */
	filesFor(release: string): string[];
	/** One map's JSON, or null when it is gone. */
	load(release: string, fileUrl: string): string | null;
}

/**
 * Parsed maps kept in memory (parsing costs CPU), by estimated memory: a
 * parsed TraceMap plus its split sources takes about 6–7 times the JSON
 * text (measured on a 1.2 MB Vite map), and the Durable Object has 128 MB.
 */
export const SOURCE_MAP_CACHE_BYTES = 48 * 1024 * 1024;
/** Estimated memory of a parsed map per character of its JSON. */
export const PARSED_MAP_MEMORY_FACTOR = 7;
/** Releases whose file lists are kept in memory. */
const RELEASES_CACHED = 200;
/** Frames looked at per event (all stack traces together). */
export const MAX_FRAMES_PER_EVENT = 250;
/** Lines of source around the frame's line. */
const CONTEXT_LINES = 5;
/** Longest source line kept in the context (minified sources would bloat the event). */
const MAX_CONTEXT_LINE = 200;

type CachedMap = { map: TraceMap | null; size: number };

export class SourceMapCache {
	private readonly files = new Map<string, Set<string>>();
	private readonly maps = new Map<string, CachedMap>();
	private bytes = 0;

	constructor(
		private readonly store: SourceMapStore,
		private readonly budget = SOURCE_MAP_CACHE_BYTES,
	) {}

	filesFor(release: string): ReadonlySet<string> {
		let files = this.files.get(release);
		if (!files) {
			files = new Set(this.store.filesFor(release));
			if (this.files.size >= RELEASES_CACHED) {
				const oldest = this.files.keys().next().value;
				if (oldest !== undefined) this.files.delete(oldest);
			}
			this.files.set(release, files);
		}
		return files;
	}

	/** The parsed map, or null when it is missing or does not parse (remembered as such). */
	get(release: string, fileUrl: string): TraceMap | null {
		const key = `${release}\u0000${fileUrl}`;
		const cached = this.maps.get(key);
		if (cached) {
			// Most recently used last.
			this.maps.delete(key);
			this.maps.set(key, cached);
			return cached.map;
		}
		const content = this.store.load(release, fileUrl);
		let map: TraceMap | null = null;
		if (content) {
			try {
				map = new TraceMap(content);
			} catch {
				map = null;
			}
		}
		const size = (content?.length ?? 0) * PARSED_MAP_MEMORY_FACTOR;
		this.maps.set(key, { map, size });
		this.bytes += size;
		for (const [oldKey, old] of this.maps) {
			if (this.bytes <= this.budget || oldKey === key) break;
			this.maps.delete(oldKey);
			this.bytes -= old.size;
		}
		return map;
	}

	/**
	 * Forgets a release's file list and its parsed maps (after an upload or a
	 * delete); with `fileUrl`, only that map.
	 */
	invalidate(release: string, fileUrl?: string): void {
		this.files.delete(release);
		const prefix = `${release}\u0000`;
		for (const [key, entry] of this.maps) {
			if (fileUrl === undefined ? key.startsWith(prefix) : key === `${prefix}${fileUrl}`) {
				this.maps.delete(key);
				this.bytes -= entry.size;
			}
		}
	}
}

/** Without query and fragment, like the SDK's `normalizeFilename` and the upload's `fileUrl`. */
function withoutQuery(path: string): string {
	return path.replace(/[?#].*$/, '');
}

/**
 * The `file_url` values a frame's file may be stored under, best first:
 * the exact URL; `~/` + its path (any host, Sentry's convention); for a
 * file that is not a URL (Workers: `index.js`), the name with and without
 * a leading slash, then (for `~/…` paths only) the file name alone.
 */
export function fileUrlCandidates(path: string): string[] {
	const clean = withoutQuery(path.trim());
	if (!clean) return [];
	const candidates = [clean];
	const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(clean) ? safeUrl(clean) : null;
	if (url) {
		candidates.push(`~${url.pathname}`);
	} else {
		const bare = clean.replace(/^\/+/, '');
		candidates.push(bare, `/${bare}`, `~/${bare}`);
		// Last, for a path under the home folder (the SDK writes it as `~/…`): the file name
		// alone. A deployed Worker's frames name the bundle `index.js`, but `wrangler dev` gives
		// its build path (`~/app/dist/index.js`). Server paths (`/srv/…`, relative to the app)
		// never fall back, so they cannot pick up another program's `index.js` map.
		if (bare.startsWith('~/')) candidates.push(basename(bare));
	}
	return [...new Set(candidates)];
}

function basename(path: string): string {
	return path.slice(path.lastIndexOf('/') + 1);
}

function safeUrl(value: string): URL | null {
	try {
		return new URL(value);
	} catch {
		return null;
	}
}

/** `webpack://app/./src/x.ts` and `../src/x.ts` read as `src/x.ts`. */
export function cleanSourcePath(source: string): string {
	const cleaned = source
		.replace(/^webpack:\/\/[^/]*\//, '')
		.replace(/^(\.\.?\/)+/, '')
		.replace(/^\/+/, '');
	return cleaned || source;
}

const sourceLines = new WeakMap<TraceMap, Map<string, string[] | null>>();

function linesOf(map: TraceMap, source: string): string[] | null {
	let bySource = sourceLines.get(map);
	if (!bySource) {
		bySource = new Map();
		sourceLines.set(map, bySource);
	}
	if (!bySource.has(source)) {
		const content = sourceContentFor(map, source);
		bySource.set(source, typeof content === 'string' ? content.split(/\r?\n/) : null);
	}
	return bySource.get(source) ?? null;
}

function clip(line: string): string {
	return line.length > MAX_CONTEXT_LINE ? `${line.slice(0, MAX_CONTEXT_LINE)}…` : line;
}

interface Position {
	map: TraceMap;
	source: string;
	line: number;
	column: number;
	name: string | null;
}

/** Holders of a stack trace: exception values and threads. */
function stackHolders(event: SentryEvent): Array<Record<string, unknown>> {
	const holders: Array<Record<string, unknown>> = [];
	const collect = (values: unknown) => {
		if (!Array.isArray(values)) return;
		for (const value of values) {
			if (value && typeof value === 'object') {
				const holder = value as Record<string, unknown>;
				const trace = holder.stacktrace as Stacktrace | undefined;
				if (trace && Array.isArray(trace.frames) && trace.frames.length > 0) holders.push(holder);
			}
		}
	};
	collect(event.exception?.values);
	const threads = (event as unknown as { threads?: { values?: unknown } }).threads;
	collect(threads?.values);
	return holders;
}

export type SourceMapOutcome = 'applied' | 'partial' | 'missing';

/**
 * Applies the release's source maps to the event's stack traces, in place.
 * Returns the outcome (also set as the `sourcemaps` tag), or null when the
 * event has no release, no stack trace, or the release has no maps.
 */
export function applySourceMaps(
	event: SentryEvent,
	cache: SourceMapCache,
): SourceMapOutcome | null {
	const release = typeof event.release === 'string' ? event.release : '';
	if (!release) return null;
	const holders = stackHolders(event);
	if (holders.length === 0) return null;
	const files = cache.filesFor(release);
	if (files.size === 0) return null;

	const basenames = new Set([...files].map(basename));
	let budget = MAX_FRAMES_PER_EVENT;
	let mappable = 0;
	let resolved = 0;
	// A frame whose file name matches a stored map under another URL: most likely a wrong fileUrl.
	let nearMisses = 0;
	for (const holder of holders) {
		const trace = holder.stacktrace as Stacktrace;
		const frames = trace.frames;
		const positions: Array<Position | null> = frames.map((frame) => {
			if (budget <= 0 || !frame || typeof frame !== 'object') return null;
			budget--;
			const path = frame.abs_path || frame.filename;
			if (typeof path !== 'string' || typeof frame.lineno !== 'number') return null;
			const fileUrl = fileUrlCandidates(path).find((candidate) => files.has(candidate));
			if (!fileUrl) {
				if (basenames.has(basename(withoutQuery(path)))) nearMisses++;
				return null;
			}
			mappable++;
			const map = cache.get(release, fileUrl);
			if (!map) return null;
			const column = typeof frame.colno === 'number' && frame.colno > 0 ? frame.colno - 1 : 0;
			let found: ReturnType<typeof originalPositionFor>;
			try {
				found = originalPositionFor(map, { line: frame.lineno, column });
			} catch {
				return null;
			}
			if (found.source == null || found.line == null) return null;
			resolved++;
			return {
				map,
				source: found.source,
				line: found.line,
				column: found.column ?? 0,
				name: found.name,
			};
		});
		if (!positions.some(Boolean)) continue;
		if (holder.raw_stacktrace === undefined) {
			holder.raw_stacktrace = structuredClone(trace);
		}
		trace.frames = frames.map((frame, index) => {
			const position = positions[index];
			if (!position) return frame;
			// Frames run outermost first: the caller's call site names this frame's function.
			const callerName = index > 0 ? positions[index - 1]?.name : null;
			return mappedFrame(frame, position, callerName ?? null);
		});
	}

	// No frame of this event belongs to the release's maps (a server error in a release that
	// also has browser maps): no tag, so the tag only flags events worth a look.
	if (mappable === 0 && nearMisses === 0) return null;
	const outcome: SourceMapOutcome =
		resolved === 0 ? 'missing' : resolved === mappable && nearMisses === 0 ? 'applied' : 'partial';
	setEventTag(event as unknown as Record<string, unknown>, 'sourcemaps', outcome);
	return outcome;
}

function mappedFrame(frame: StackFrame, position: Position, callerName: string | null): StackFrame {
	const mapped: StackFrame = {
		...frame,
		filename: cleanSourcePath(position.source),
		abs_path: position.source,
		lineno: position.line,
		colno: position.column + 1,
		in_app: !/(^|\/)node_modules\//.test(position.source),
	};
	if (callerName) mapped.function = callerName;
	delete mapped.pre_context;
	delete mapped.context_line;
	delete mapped.post_context;
	const lines = linesOf(position.map, position.source);
	const at = position.line - 1;
	if (lines && at >= 0 && at < lines.length) {
		mapped.pre_context = lines.slice(Math.max(0, at - CONTEXT_LINES), at).map(clip);
		mapped.context_line = clip(lines[at] ?? '');
		mapped.post_context = lines.slice(at + 1, at + 1 + CONTEXT_LINES).map(clip);
	}
	return mapped;
}

/**
 * Puts the frames as received back (before applying the maps again, after
 * an upload). Only for events this module mapped: native events keep their
 * symbolicated frames.
 */
export function restoreSourceMappedFrames(event: SentryEvent): void {
	if (!hasTag(event, 'sourcemaps')) return;
	for (const holder of stackHolders(event)) {
		if (holder.raw_stacktrace !== undefined) {
			holder.stacktrace = holder.raw_stacktrace;
			delete holder.raw_stacktrace;
		}
	}
	const tags = event.tags as unknown;
	if (Array.isArray(tags)) {
		event.tags = tags.filter(
			(pair) => !(Array.isArray(pair) && pair[0] === 'sourcemaps'),
		) as unknown as Record<string, string>;
	} else if (tags && typeof tags === 'object') {
		const { sourcemaps: _removed, ...rest } = tags as Record<string, string>;
		event.tags = rest;
	}
}
