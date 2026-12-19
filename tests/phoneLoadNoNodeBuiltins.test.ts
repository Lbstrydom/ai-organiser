// A phone must load the plugin without requiring any NodeJS built-in.
//
// Incident: Obsidian's emulated phone view printed
//   ai-organiser attempted to load NodeJS package: "stream"
// because jszip's prebuilt browser bundle probes require("stream") at load
// (support.nodestream). Obsidian's emulated view still has a desktop
// `window.require`, so the probe succeeds there; a real phone throws and
// swallows it. See scripts/jszipNodeStreamGuard.mjs and docs/build-invariants.md.
//
// The full-bundle gate is `no-node-builtin-at-phone-load` in
// scripts/verify-build.mjs (runs on every production build against main.js).
// These tests pin the probe, the check, and the jszip fix on a real bundle.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';

import { build } from 'esbuild';
import { probeMobileLoad } from '../scripts/mobileLoadProbe.mjs';
import { JSZIP_DIST_FILES, guardJszipNodeStream } from '../scripts/jszipNodeStreamGuard.mjs';
import { checkNoNodeBuiltinAtPhoneLoad, runAllChecks } from '../scripts/verify-build.mjs';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const nodeRequire = require;

/** Bundle `import JSZip from 'jszip'` the way esbuild.config.mjs does (browser field, builtins external). */
async function bundleJszip(guard: boolean): Promise<string> {
	const result = await build({
		stdin: {
			contents: `
				import JSZip from 'jszip';
				module.exports = { JSZip, nodestream: JSZip.support.nodestream };
				globalThis.__jszipProbe = { nodestream: JSZip.support.nodestream, hasZip: typeof new JSZip().file === 'function' };
			`,
			resolveDir: process.cwd(),
			loader: 'js',
		},
		bundle: true,
		write: false,
		format: 'cjs',
		platform: 'browser',
		external: ['obsidian', 'stream'],
		plugins: [{
			name: 'jszip-guard-under-test',
			setup(b) {
				b.onLoad({ filter: JSZIP_DIST_FILES }, (args) => {
					const text = readFileSync(args.path, 'utf8');
					return { contents: guard ? guardJszipNodeStream(text).source : text };
				});
			},
		}],
	});
	return result.outputFiles[0].text;
}

describe('probeMobileLoad', () => {
	it('records a NodeJS built-in required at load, with and without the node: prefix', () => {
		const r = probeMobileLoad('require("stream"); require("node:path");');
		expect(r.loadError).toBeNull();
		expect(r.builtins.map(b => b.name)).toEqual(['stream', 'path']);
	});

	it('records a built-in reached through window.require (the electron-builtin shim path)', () => {
		const r = probeMobileLoad('window.require("os");');
		expect(r.builtins.map(b => b.name)).toEqual(['os']);
	});

	it('reports nothing for a bundle that only needs obsidian, and Platform.isMobile is true', () => {
		const r = probeMobileLoad('const { Platform } = require("obsidian"); if (!Platform.isMobile) throw new Error("not phone mode");');
		expect(r).toEqual({ builtins: [], loadError: null });
	});

	it('does not count a built-in that is only required later, inside a function', () => {
		const r = probeMobileLoad('exports.later = () => require("fs");');
		expect(r.builtins).toEqual([]);
	});

	it('records a built-in reached through process.getBuiltinModule', () => {
		const r = probeMobileLoad('process.getBuiltinModule("fs");');
		expect(r.builtins.map(b => b.name)).toEqual(['fs']);
	});

	it('records a built-in required by initialisation the bundle schedules (promise and timer)', () => {
		const r = probeMobileLoad('Promise.resolve().then(() => require("stream")); setTimeout(() => require("os"), 10);');
		expect(r.builtins.map(b => b.name).sort()).toEqual(['os', 'stream']);
	});

	it('surfaces a load error instead of passing silently', () => {
		const r = probeMobileLoad('throw new Error("boom");');
		expect(r.loadError).toContain('boom');
	});
});

describe('checkNoNodeBuiltinAtPhoneLoad', () => {
	it('fails and names the built-in', () => {
		const res = checkNoNodeBuiltinAtPhoneLoad('x', () => ({ builtins: [{ name: 'stream', stack: '' }], loadError: null }));
		expect(res.status).toBe('fail');
		expect(res.message).toContain('stream');
	});

	it('fails closed when the bundle cannot be evaluated', () => {
		expect(checkNoNodeBuiltinAtPhoneLoad('x', () => ({ builtins: [], loadError: 'boom' })).status).toBe('fail');
	});

	it('passes a clean load', () => {
		expect(checkNoNodeBuiltinAtPhoneLoad('x', () => ({ builtins: [], loadError: null })).status).toBe('pass');
	});

	it('is part of runAllChecks and passes a bundle with no built-in', () => {
		const results = runAllChecks({
			bundleSource: 'module.exports = 1;',
			pkgJson: { version: '1.0.0' },
			manifestJson: { version: '1.0.0', minAppVersion: '1.0.0' },
			versionsJson: { '1.0.0': '1.0.0' },
		});
		const phone = results.find(r => r.name === 'no-node-builtin-at-phone-load');
		expect(phone?.status).toBe('pass');
	});
});

describe('jszip does not load the NodeJS stream package on a phone', () => {
	it('unguarded jszip requires "stream" at load (the incident)', async () => {
		const r = probeMobileLoad(await bundleJszip(false));
		expect(r.loadError).toBeNull();
		expect(r.builtins.map(b => b.name)).toContain('stream');
	});

	it('guarded jszip requires no NodeJS built-in at load, and still zips', async () => {
		const r = probeMobileLoad(await bundleJszip(true));
		expect(r.loadError).toBeNull();
		expect(r.builtins).toEqual([]);
	});

	it('guarded jszip still produces a zip on a phone (nodestream is the only thing that changes)', async () => {
		const code = await bundleJszip(true);
		const out = probeMobileLoad(code + '\n;void 0;');
		expect(out.builtins).toEqual([]);
		// run the guarded bundle for real in phone mode and round-trip an archive
		const run = new Function('require', 'module', 'exports', `${code}; return module.exports;`);
		const mod = { exports: {} as { JSZip: new () => { file(n: string, d: string): void; generateAsync(o: { type: 'uint8array' }): Promise<Uint8Array>; loadAsync(d: Uint8Array): Promise<{ file(n: string): { async(t: 'string'): Promise<string> } | null }>; }; nodestream: boolean } };
		const phoneRequire = (id: string) => {
			if (id === 'obsidian') return { Platform: { isMobile: true } };
			throw new Error(`unexpected require ${id}`);
		};
		const exported = run(phoneRequire, mod, mod.exports);
		expect(exported.nodestream).toBe(false);
		const zip = new exported.JSZip();
		zip.file('a.txt', 'hello');
		const bytes = await zip.generateAsync({ type: 'uint8array' });
		// read it back with a fresh JSZip: the archive must hold a.txt with its content
		const back = await new exported.JSZip().loadAsync(bytes);
		expect(await back.file('a.txt')?.async('string')).toBe('hello');
	});

	it('desktop keeps the Node stream probe (behaviour unchanged off a phone)', async () => {
		const code = await bundleJszip(true);
		const run = new Function('require', 'module', 'exports', `${code}; return module.exports;`);
		const mod = { exports: {} };
		const desktopRequire = (id: string) => {
			if (id === 'obsidian') return { Platform: { isMobile: false } };
			return nodeRequire(id);
		};
		const exported = run(desktopRequire, mod, mod.exports);
		expect(exported.nodestream).toBe(true);
	});
});

describe('guardJszipNodeStream', () => {
	it('rewrites exactly the one require("stream") site in the real jszip dist', () => {
		const dist = nodeRequire.resolve('jszip/dist/jszip.min.js');
		expect(guardJszipNodeStream(readFileSync(dist, 'utf8')).swaps).toBe(1);
	});

	it('leaves a source without the site untouched', () => {
		expect(guardJszipNodeStream('var a = 1;')).toEqual({ source: 'var a = 1;', swaps: 0 });
	});

	it('matches only the module.exports = require("stream") shape', () => {
		expect(guardJszipNodeStream('x.read(stream)').swaps).toBe(0);
		expect(guardJszipNodeStream('t.exports=e("stream")').swaps).toBe(1);
		expect(guardJszipNodeStream("t.exports = e('stream')").swaps).toBe(1);
	});
});
