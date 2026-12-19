// jszip's prebuilt browser bundle (node_modules/jszip/dist/jszip.min.js) carries
// a module that is just `module.exports = require("stream")` (its browser
// replacement for `readable-stream`). jszip/lib/support.js evaluates it at LOAD
// inside a try/catch, to learn whether Node streams exist (`support.nodestream`):
//
//   try { support.nodestream = !!require("readable-stream").Readable } catch (e) { false }
//
// The plugin imports jszip statically, so every start runs that probe. In
// Obsidian's emulated phone view `window.require` is still desktop Electron, so
// the probe succeeds and Obsidian prints
//   ai-organiser attempted to load NodeJS package: "stream"
// On a real phone it throws and is caught, so nodestream is false there.
//
// Fix: on a phone (Platform.isMobile, which is also true in the emulated view)
// throw before reaching the require, so the catch above sets nodestream = false
// exactly as a real phone already does. Desktop is untouched: the require still
// runs there. The plugin never uses jszip's Node-stream API (generateNodeStream,
// loading from a stream).
//
// Imported by BOTH esbuild.config.mjs (rewrites the one site at build time, inside
// neutralizeSetImmediateScriptPolyfill, which already owns every jszip file: the
// first onLoad that returns contents wins, so a second plugin would never run) and
// tests; scripts/verify-build.mjs separately fails the build if ANY NodeJS
// built-in is still required at phone load, so a jszip restructure that defeats
// this guard fails the build instead of showing the warning to users.

export const JSZIP_DIST_FILES = /[\\/]node_modules[\\/]jszip[\\/]dist[\\/].*\.(?:c|m)?js$/;

// Minified shape: t.exports=e("stream")   (names vary, quote style may vary)
const STREAM_REQUIRE_RE = /([\w$]+)\.exports\s*=\s*([\w$]+)\((["'])stream\3\)/g;

/**
 * @param {string} source contents of a jszip dist file
 * @returns {{ source: string, swaps: number }}
 */
export function guardJszipNodeStream(source) {
	if (!source.includes('stream')) return { source, swaps: 0 };
	let swaps = 0;
	const out = source.replace(STREAM_REQUIRE_RE, (_match, exp, req, q) => {
		swaps++;
		return `${exp}.exports=(require(${q}obsidian${q}).Platform.isMobile?(function(){throw new Error(${q}Node stream is not available on mobile${q})})():${req}(${q}stream${q}))`;
	});
	return { source: out, swaps };
}
