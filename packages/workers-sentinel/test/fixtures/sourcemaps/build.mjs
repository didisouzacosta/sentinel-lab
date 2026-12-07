// Regenerates the fixtures: ESBUILD=<path to esbuild/lib/main.js> node test/fixtures/sourcemaps/build.mjs
// Two builds of the same code: v2 has a banner, so every minified position moves.
// ESBUILD: path to esbuild when it is not resolvable from here (pnpm does not hoist it).
const { build } = await import(process.env.ESBUILD ?? 'esbuild');

const here = import.meta.dirname;
for (const [name, banner] of [
	['app.v1', ''],
	['app.v2', '/* build 2 */ var __pad = "' + 'x'.repeat(40) + '";'],
]) {
	await build({
		entryPoints: [`${here}/checkout.ts`],
		outfile: `${here}/${name}.min.js`,
		bundle: true,
		minify: true,
		format: 'iife',
		globalName: 'shop',
		sourcemap: true,
		sourcesContent: true,
		banner: { js: banner },
		logLevel: 'silent',
	});
}
