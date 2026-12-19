// Phone-load probe: evaluates a built bundle the way Obsidian's emulated phone
// view (`app.emulateMobile`) does, and reports every NodeJS built-in the bundle
// requires WHILE IT LOADS.
//
// Why: in that view `window.require` still exists (it is desktop Electron), so a
// vendor library that probes `require("stream")` at load succeeds quietly on
// desktop but makes Obsidian print `<plugin> attempted to load NodeJS package:
// "stream"`. On a real phone there is no NodeJS, so the same probe throws and a
// careless one breaks the plugin. Either way a phone must load zero built-ins.
//
// How: the bundle runs in a CHILD process (it needs `window`/`self` globals and
// would pollute the caller's) with a `require` that
//   - hands `obsidian` a stub whose `Platform.isMobile` is true,
//   - hands the other externals (CodeMirror, Lezer, Electron) an inert stub,
//   - RECORDS every NodeJS built-in and returns the real module, so loading goes
//     on exactly as it would in the emulated view.
// `window.require` and `globalThis.require` are the same recording function, so
// the electron-builtin shim (esbuild.config.mjs) is covered as well.
//
// CLI:  node scripts/mobileLoadProbe.mjs [main.js]   (prints stacks; exit 1 on a hit)

import { spawnSync } from 'child_process';
import { builtinModules, createRequire } from 'module';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';

const SELF = fileURLToPath(import.meta.url);
const PROBE_TIMEOUT_MS = 120_000;
const SETTLE_MS = 250;

/**
 * @typedef {{ builtins: { name: string, stack: string }[], loadError: string | null }} ProbeResult
 */

/**
 * Run the bundle in a child process in phone mode.
 * @param {string} bundleSource contents of main.js
 * @returns {ProbeResult}
 */
export function probeMobileLoad(bundleSource) {
	const child = spawnSync(process.execPath, [SELF, '--child'], {
		input: bundleSource,
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
		timeout: PROBE_TIMEOUT_MS,
	});
	if (child.error || child.status !== 0) {
		const why = child.error ? child.error.message : `exit ${child.status}: ${(child.stderr || '').slice(0, 300)}`;
		return { builtins: [], loadError: `probe process failed (${why})` };
	}
	try {
		const marker = '\u0001RESULT\u0001';
		const out = child.stdout.slice(child.stdout.lastIndexOf(marker) + marker.length);
		const parsed = JSON.parse(out);
		if (!parsed || !Array.isArray(parsed.builtins)) return { builtins: [], loadError: 'probe output has no builtins list' };
		return parsed;
	} catch (err) {
		return { builtins: [], loadError: `probe output unreadable (${err instanceof Error ? err.message : String(err)})` };
	}
}

// ---- child side --------------------------------------------------------------

async function runInChild(source) {
	const nodeRequire = createRequire(import.meta.url);
	const builtinSet = new Set(builtinModules);
	const builtins = [];

	// Inert stand-in: any property, call or construction yields another stand-in,
	// and it can be extended by `class X extends stub`. `then` is undefined so an
	// `await` on it does not hang.
	const inert = () => new Proxy(function () {}, {
		get: (t, k) => (k === 'then' || k === '__esModule' ? undefined : k === 'prototype' ? t.prototype : inert()),
		apply: () => inert(),
		construct: () => inert(),
	});

	const obsidian = new Proxy(
		{ Platform: { isMobile: true, isMobileApp: true, isPhone: true, isTablet: false, isDesktop: false, isDesktopApp: false } },
		{
			get(t, k) {
				if (k in t) return t[k];
				if (typeof k === 'symbol' || k === 'then' || k === '__esModule') return undefined;
				const C = class {};
				Object.defineProperty(C, 'name', { value: String(k) });
				t[k] = C;
				return C;
			},
		},
	);

	const recordingRequire = (id) => {
		if (id === 'obsidian') return obsidian;
		if (/^(@codemirror|@lezer|electron|@electron)/.test(id)) return inert();
		const bare = String(id).replace(/^node:/, '');
		if (builtinSet.has(bare)) {
			builtins.push({ name: bare, stack: String(new Error().stack).split('\n').slice(2, 8).join('\n') });
			return nodeRequire(bare);
		}
		throw new Error(`probe: unexpected external require("${id}")`);
	};

	// Node's own escape hatch to built-ins (pdf.js and others feature-detect it).
	if (typeof process.getBuiltinModule === 'function') process.getBuiltinModule = (id) => recordingRequire(id);
	globalThis.window = globalThis;
	globalThis.self = globalThis;
	globalThis.require = recordingRequire;
	const mod = { exports: {} };
	let loadError = null;
	try {
		new Function('module', 'exports', 'require', source)(mod, mod.exports, recordingRequire);
	} catch (err) {
		loadError = err instanceof Error ? `${err.message}` : String(err);
	}
	// Initialisation the bundle schedules (promise callbacks, timers, microtasks)
	// is part of loading: let it run before reporting.
	await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
	return { builtins, loadError };
}

function isMain() {
	return process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
}

if (isMain()) {
	if (process.argv[2] === '--child') {
		const source = readFileSync(0, 'utf8');
		const result = await runInChild(source);
		process.stdout.write('\u0001RESULT\u0001' + JSON.stringify(result));
		process.exit(0);
	} else {
		const result = probeMobileLoad(readFileSync(process.argv[2] || 'main.js', 'utf8'));
		for (const b of result.builtins) console.log(`require("${b.name}") at load:\n${b.stack}\n`);
		if (result.loadError) console.log(`load error: ${result.loadError}`);
		console.log(`${result.builtins.length} NodeJS built-in(s) required at phone load`);
		process.exit(result.builtins.length > 0 || result.loadError ? 1 : 0);
	}
}
