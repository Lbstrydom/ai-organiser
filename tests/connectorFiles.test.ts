import { describe, expect, it } from 'vitest';
import { findExistingConnectorFiles, saveConnectorFiles, savePluginPackage } from '../src/services/agentConnectors/connectorFiles';
import { CONNECTOR_BUNDLE_FILE, CONNECTOR_SERVER_FILE, isOwnBundle } from '../src/services/agentConnectors/connectorBundle';
import { CONNECTOR_SERVER_SOURCE } from '../src/services/agentConnectors/connectorServerSource';
import { buildZip } from '../src/utils/zipStore';
import { CLAUDE_PLUGIN_FILE, isOwnPluginPackage } from '../src/services/agentConnectors/claudePluginPackage';
import { DEFAULT_SETTINGS } from '../src/core/settings';

function makePlugin(over: Record<string, unknown> = {}, existing: Record<string, string | Uint8Array> = {}) {
	const files = new Map<string, string | Uint8Array>(Object.entries(existing));
	const folders = new Set<string>();
	const adapter = {
		exists: async (p: string) => files.has(p) || folders.has(p),
		read: async (p: string) => { const v = files.get(p); if (typeof v !== 'string') throw new Error('not text'); return v; },
		readBinary: async (p: string) => { const v = files.get(p); const bytes = typeof v === 'string' ? new TextEncoder().encode(v) : v!; return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); },
		write: async (p: string, d: string) => { files.set(p, d); },
		writeBinary: async (p: string, d: ArrayBuffer) => { files.set(p, new Uint8Array(d)); },
		rename: async (a: string, b: string) => { files.set(b, files.get(a)!); files.delete(a); },
		remove: async (p: string) => { files.delete(p); },
		mkdir: async (p: string) => { folders.add(p); },
	};
	const plugin = { settings: { ...structuredClone(DEFAULT_SETTINGS), agentConnectorFolder: 'AI connectors', featureFlags: { 'agent-index': true, 'agent-connectors': true }, ...over }, app: { vault: { adapter } }, manifest: { version: '1.2.3' } };
	return { plugin: plugin as never, files };
}

const BUNDLE = `AI connectors/${CONNECTOR_BUNDLE_FILE}`;
const SERVER = `AI connectors/${CONNECTOR_SERVER_FILE}`;

describe('saveConnectorFiles', () => {
	it('creates the bundle and the server in the chosen folder and leaves nothing temporary', async () => {
		const h = makePlugin();
		expect(await saveConnectorFiles(h.plugin, '1.2.3')).toEqual({ ok: true, value: { bundle: BUNDLE, server: SERVER } });
		expect(isOwnBundle(h.files.get(BUNDLE) as Uint8Array)).toBe(true);
		expect(h.files.get(SERVER)).toBe(CONNECTOR_SERVER_SOURCE);
		expect([...h.files.keys()].filter((k) => k.endsWith('.aio-tmp'))).toEqual([]);
	});

	it('refreshes its own earlier files', async () => {
		const h = makePlugin({}, { [SERVER]: '// ai-organiser/connector-server v1 protocol 2026-07-28,2025-11-25\nold', [BUNDLE]: buildZip([{ name: 'x', data: new Uint8Array() }], 'ai-organiser/connector-bundle v1') });
		expect((await saveConnectorFiles(h.plugin, '1.2.3')).ok).toBe(true);
		expect(h.files.get(SERVER)).toBe(CONNECTOR_SERVER_SOURCE);
	});

	it('leaves a file that is not its own untouched, and changes nothing else either', async () => {
		const foreignServer = makePlugin({}, { [SERVER]: 'console.log("mine")' });
		expect(await saveConnectorFiles(foreignServer.plugin, '1.2.3')).toEqual({ ok: false, error: 'connector-file-not-ours' });
		expect(foreignServer.files.get(SERVER)).toBe('console.log("mine")');
		const foreignBundle = makePlugin({}, { [BUNDLE]: new Uint8Array([1, 2, 3]) });
		expect(await saveConnectorFiles(foreignBundle.plugin, '1.2.3')).toEqual({ ok: false, error: 'connector-file-not-ours' });
		expect([...(foreignBundle.files.get(BUNDLE) as Uint8Array)]).toEqual([1, 2, 3]);
		expect(foreignBundle.files.has(SERVER)).toBe(false);
	});

	it('needs a chosen visible folder outside protected folders, and writes nothing otherwise', async () => {
		for (const [over, error] of [[{ agentConnectorFolder: '' }, 'connector-folder-missing'], [{ agentConnectorFolder: '.hidden' }, 'connector-folder-invalid'], [{ protectedFolders: ['AI connectors'] }, 'protected-path']] as const) {
			const h = makePlugin(over as never);
			expect(await saveConnectorFiles(h.plugin, '1.2.3')).toEqual({ ok: false, error });
			expect(h.files.size).toBe(0);
		}
	});

	it('serialises two saves at once', async () => {
		const h = makePlugin();
		const results = await Promise.all([saveConnectorFiles(h.plugin, '1.2.3'), saveConnectorFiles(h.plugin, '1.2.3')]);
		expect(results.every((r) => r.ok)).toBe(true);
		expect([...h.files.keys()].sort()).toEqual([BUNDLE, SERVER].sort());
	});
});

describe('saveConnectorFiles: nothing is half done', () => {
	it('replaces neither file when the second target is foreign, even though the first is its own', async () => {
		const ownBundle = buildZip([{ name: 'x', data: new Uint8Array() }], 'ai-organiser/connector-bundle v1');
		const h = makePlugin({}, { [BUNDLE]: ownBundle, [SERVER]: 'console.log("mine")' });
		expect(await saveConnectorFiles(h.plugin, '1.2.3')).toEqual({ ok: false, error: 'connector-file-not-ours' });
		expect(h.files.get(BUNDLE)).toBe(ownBundle); // untouched: no new bytes were published first
		expect(h.files.get(SERVER)).toBe('console.log("mine")');
	});

	it('does not clobber a user file that happens to sit in the staging or backup slot', async () => {
		const h = makePlugin({}, { [`${SERVER}.aio-tmp`]: 'user data', [`${SERVER}.aio-prev`]: 'user backup', [SERVER]: '// ai-organiser/connector-server v1 protocol 2026-07-28,2025-11-25\nold' });
		expect(await saveConnectorFiles(h.plugin, '1.2.3')).toEqual({ ok: false, error: 'connector-file-not-ours' });
		expect(h.files.get(`${SERVER}.aio-tmp`)).toBe('user data');
		expect(h.files.get(`${SERVER}.aio-prev`)).toBe('user backup');
		const free = makePlugin({}, { [`${SERVER}.aio-tmp`]: 'user data' });
		expect((await saveConnectorFiles(free.plugin, '1.2.3')).ok).toBe(true);
		expect(free.files.get(`${SERVER}.aio-tmp`)).toBe('user data'); // staging used a different, unique name
	});

	it('recognises an earlier version of its own files as its own', async () => {
		const old = makePlugin({}, { [SERVER]: '// ai-organiser/connector-server v0 protocol 2025-11-25\nold', [BUNDLE]: buildZip([{ name: 'x', data: new Uint8Array() }], 'ai-organiser/connector-bundle v0') });
		expect((await saveConnectorFiles(old.plugin, '1.2.3')).ok).toBe(true);
		expect(old.files.get(SERVER)).toBe(CONNECTOR_SERVER_SOURCE);
	});
});

describe('saveConnectorFiles: gated by its feature', () => {
	it('writes nothing while the feature is off', async () => {
		const h = makePlugin({ featureFlags: {} });
		expect(await saveConnectorFiles(h.plugin, '1.2.3')).toEqual({ ok: false, error: 'connector-feature-off' });
		expect(h.files.size).toBe(0);
	});
});

describe('findExistingConnectorFiles', () => {
	it('finds the files a finished setup left, so a reopened guide shows the install steps', async () => {
		const h = makePlugin();
		expect(await findExistingConnectorFiles(h.plugin)).toEqual({ ok: true, value: null });
		await saveConnectorFiles(h.plugin, '1.2.3');
		expect(await findExistingConnectorFiles(h.plugin)).toEqual({ ok: true, value: { bundle: BUNDLE, server: SERVER } });
		expect(h.files.size).toBe(2); // reading wrote nothing
	});

	it('reports nothing for a foreign file, an older server, a half-made set, no folder or the feature off', async () => {
		const bundle = buildZip([{ name: 'x', data: new Uint8Array() }], 'ai-organiser/connector-bundle v1');
		expect((await findExistingConnectorFiles(makePlugin({}, { [SERVER]: 'console.log(1)', [BUNDLE]: bundle }).plugin))).toEqual({ ok: true, value: null });
		expect((await findExistingConnectorFiles(makePlugin({}, { [SERVER]: '// ai-organiser/connector-server v1 protocol 2026-07-28,2025-11-25\nold', [BUNDLE]: bundle }).plugin))).toEqual({ ok: true, value: null });
		expect((await findExistingConnectorFiles(makePlugin({}, { [SERVER]: CONNECTOR_SERVER_SOURCE }).plugin))).toEqual({ ok: true, value: null });
		const done = makePlugin({}, { [SERVER]: CONNECTOR_SERVER_SOURCE, [BUNDLE]: bundle });
		expect((await findExistingConnectorFiles(makePlugin({ agentConnectorFolder: '' }, { [SERVER]: CONNECTOR_SERVER_SOURCE, [BUNDLE]: bundle }).plugin))).toEqual({ ok: true, value: null });
		expect((await findExistingConnectorFiles(makePlugin({ featureFlags: { 'agent-index': true, 'agent-connectors': false } }, { [SERVER]: CONNECTOR_SERVER_SOURCE, [BUNDLE]: bundle }).plugin))).toEqual({ ok: true, value: null });
		expect((await findExistingConnectorFiles(done.plugin))).toEqual({ ok: true, value: { bundle: BUNDLE, server: SERVER } });
	});
});

describe('savePluginPackage', () => {
	const PKG = `AI connectors/${CLAUDE_PLUGIN_FILE}`;
	const ours = buildZip([{ name: 'x', data: new Uint8Array() }], 'ai-organiser/claude-plugin v0');

	it('creates the package, replaces its own earlier one, and leaves the connector files alone', async () => {
		const h = makePlugin({}, { [PKG]: ours, [SERVER]: 'untouched' });
		expect(await savePluginPackage(h.plugin, '1.2.3', '/vault')).toEqual({ ok: true, value: PKG });
		expect(isOwnPluginPackage(h.files.get(PKG) as Uint8Array)).toBe(true);
		expect(h.files.get(PKG)).not.toBe(ours);
		expect(h.files.get(SERVER)).toBe('untouched');
		expect([...h.files.keys()].filter((k) => k.endsWith('.tmp') || k.endsWith('.aio-prev'))).toEqual([]);
		const empty = makePlugin();
		expect((await savePluginPackage(empty.plugin, '1.2.3', '/vault')).ok).toBe(true);
		expect([...empty.files.keys()]).toEqual([PKG]);
	});

	it('refuses a foreign file at that path, a protected folder, a missing folder, the feature off and a bad vault path, writing nothing', async () => {
		const foreign = makePlugin({}, { [PKG]: new Uint8Array([1, 2, 3]) });
		expect(await savePluginPackage(foreign.plugin, '1.2.3', '/vault')).toEqual({ ok: false, error: 'connector-file-not-ours' });
		expect([...(foreign.files.get(PKG) as Uint8Array)]).toEqual([1, 2, 3]);
		for (const [over, error] of [[{ protectedFolders: ['AI connectors'] }, 'protected-path'], [{ agentConnectorFolder: '' }, 'connector-folder-missing'], [{ featureFlags: {} }, 'connector-feature-off']] as const) {
			const h = makePlugin(over as never);
			expect(await savePluginPackage(h.plugin, '1.2.3', '/vault')).toEqual({ ok: false, error });
			expect(h.files.size).toBe(0);
		}
		const bad = makePlugin();
		expect(await savePluginPackage(bad.plugin, '1.2.3', 'relative')).toEqual({ ok: false, error: 'connector-plugin-package-failed' });
		expect(bad.files.size).toBe(0);
	});

	it('puts the previous package back and removes the temporary file when the write fails', async () => {
		const h = makePlugin({}, { [PKG]: ours });
		const adapter = (h.plugin as unknown as { app: { vault: { adapter: { writeBinary(p: string, d: ArrayBuffer): Promise<void> } } } }).app.vault.adapter;
		adapter.writeBinary = async () => { throw new Error('disk full'); };
		expect(await savePluginPackage(h.plugin, '1.2.3', '/vault')).toEqual({ ok: false, error: 'connector-plugin-package-failed' });
		expect(h.files.get(PKG)).toBe(ours);
		expect([...h.files.keys()]).toEqual([PKG]);
	});
});
