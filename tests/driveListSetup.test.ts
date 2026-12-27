/**
 * The Drive list setup: type names a person knows, a check that reports Drive changes only, a refresh that takes over the
 * preview's read, and a guided window that stays open when a click lands beside it.
 */
import { describe, it, expect, vi } from 'vitest';
import { fileTypeName, renderBlock } from '../src/services/cloudInventory/inventoryBlock';
import { checkPair, refreshPair, renderLabels } from '../src/services/cloudInventory/cloudInventoryService';
import type { TreeListing } from '../src/services/cloudInventory/driveListClient';
import { keepOpenOnOutsideClick } from '../src/ui/utils/domUtils';
import { DEFAULT_SETTINGS, type CloudInventoryPair } from '../src/core/settings';
import { en } from '../src/i18n/en';
import { TFile } from './mocks/obsidian';
import { runRefresh } from '../src/commands/cloudInventoryCommands';
import { listingKey, startListingJob } from '../src/services/cloudInventory/listingJob';

const requestUrlCalls = vi.hoisted(() => vi.fn());
vi.mock('obsidian', async (original) => ({ ...(await original<Record<string, unknown>>()), requestUrl: requestUrlCalls }));

const words = renderLabels(en).types;

describe('fileTypeName', () => {
	const cases: Array<[string, string, string]> = [
		['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'a.docx', 'Word'],
		['application/msword', 'a.doc', 'Word'],
		['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'a.xlsx', 'Excel'],
		['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'a.pptx', 'PowerPoint'],
		['application/vnd.ms-powerpoint', 'a.ppt', 'PowerPoint'],
		['application/x-zip-compressed', 'a.zip', 'Zip'],
		['application/pdf', 'a.pdf', 'PDF'],
		['application/vnd.google-apps.document', 'a', 'Google Docs'],
		['application/vnd.google-apps.spreadsheet', 'a', 'Google Sheets'],
		['image/jpeg', 'a.jpg', 'Image'],
		['application/vnd.google-apps.constructor', 'a', 'File'],
		['application/octet-stream', 'a.gpx', 'GPX'],
		['application/octet-stream', 'noending', 'File'],
	];
	for (const [mime, name, want] of cases) it(`${mime} is ${want}`, () => expect(fileTypeName(mime, name, words)).toBe(want));
});

const pair: CloudInventoryPair = { id: 'p1', vaultFolder: 'Garden', driveFolderId: 'F1', placement: 'beside' };
const listing: TreeListing = {
	status: 'complete', foldersVisited: 1,
	files: [{ id: 'id1', name: 'plan.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 10, modifiedTime: '2026-01-02T00:00:00Z', path: '' }],
};

function makePlugin() {
	const vault = new Map<string, string>();
	const app = {
		vault: {
			getAbstractFileByPath: (p: string) => { if (!vault.has(p)) return null; const f = new TFile(); f.path = p; return f; },
			read: async (f: { path: string }) => vault.get(f.path) ?? '',
			create: async (p: string, c: string) => { vault.set(p, c); },
		},
	};
	return { plugin: { app, t: en, settings: structuredClone(DEFAULT_SETTINGS) } as never, vault };
}

describe('a note written with the old type names', () => {
	it('is not reported as a change in Drive', async () => {
		const { plugin, vault } = makePlugin();
		const list = async () => listing;
		await refreshPair(plugin, pair, { list });
		const path = [...vault.keys()][0];
		vault.set(path, vault.get(path)!.replace('| Word |', '| vnd.openxmlformats-officedocument.wordprocessingml.document |'));
		const checked = await checkPair(plugin, pair, { list });
		expect(checked).toMatchObject({ ok: true, value: { changed: false } });
		const other = await checkPair(plugin, pair, { list: async () => ({ ...listing, files: [] }) });
		expect(other).toMatchObject({ ok: true, value: { changed: true } });
	});

	it('keeps the same markers', () => {
		const block = renderBlock({ pairId: 'p1', folderId: 'F1', listing: { files: listing.files, completeness: 'complete' }, meta: { hash: 'a1', status: 'complete', listed: 'x' }, labels: renderLabels(en) });
		expect(block.split('\n')[0]).toBe('<!-- aio:drive-inventory pair=p1 folder=F1 -->');
		expect(block).toContain('| Word |');
	});
});

describe('keepOpenOnOutsideClick', () => {
	function click(onBackground: boolean): { stopped: boolean } {
		let handler: (e: unknown) => void = () => undefined;
		const container = { addEventListener: (_t: string, fn: (e: unknown) => void, capture: boolean) => { expect(capture).toBe(true); handler = fn; } };
		keepOpenOnOutsideClick({ containerEl: container as never });
		const stop = vi.fn();
		handler({ target: { classList: { contains: (c: string) => onBackground && c === 'modal-bg' } }, preventDefault: () => undefined, stopImmediatePropagation: stop });
		return { stopped: stop.mock.calls.length > 0 };
	}
	it('swallows a click on the dimmed background and nothing else', () => {
		expect(click(true).stopped).toBe(true);
		expect(click(false).stopped).toBe(false);
	});
});

describe('words on screen', () => {
	it('has no "hub note", "pair" or "inventory" in the Drive list texts', () => {
		const texts = Object.entries(en.cloudInventory).map(([, v]) => String(v).replace('aio:drive-inventory', '').replace(/\{\w+\}/g, ''));
		expect(texts.filter((v) => /hub note|\bpair(ed|s)?\b|inventor/i.test(v))).toEqual([]);
	});
});

describe('a refresh handed the preview read', () => {
	vi.stubGlobal('window', globalThis);
	vi.stubGlobal('MutationObserver', class { observe(): void {} disconnect(): void {} });
	async function run(url: string) {
		const { plugin, vault } = makePlugin();
		const settings = (plugin as { settings: typeof DEFAULT_SETTINGS }).settings;
		settings.cloudInventoryScriptUrl = url;
		settings.cloudInventoryPairs = [pair];
		(plugin as Record<string, unknown>).secretStorageService = { getSecret: async () => 's', setSecret: async () => undefined };
		(plugin as Record<string, unknown>).saveSettings = async () => undefined;
		(plugin as { app: Record<string, unknown> }).app.workspace = { getActiveFile: () => null };
		return { plugin, vault };
	}
	const URL_OK = 'https://script.google.com/macros/s/abc/exec';

	it('uses it and reads Drive no further', async () => {
		const { plugin, vault } = await run(URL_OK);
		const job = startListingJob(listingKey(URL_OK, 'F1'), async () => listing);
		await job.result;
		expect(await runRefresh(plugin, ['p1'], job)).toBe(true);
		expect([...vault.values()][0]).toContain('plan.docx');
		expect(requestUrlCalls).not.toHaveBeenCalled();
	});

	it('stops it when there is nothing to refresh', async () => {
		const { plugin } = await run(URL_OK);
		(plugin as { settings: typeof DEFAULT_SETTINGS }).settings.cloudInventoryPairs = [];
		const job = startListingJob(listingKey(URL_OK, 'F1'), () => new Promise<TreeListing>(() => undefined));
		await runRefresh(plugin, ['p1'], job);
		expect(job.state()).toBe('cancelled');
	});
});

describe('Cancel after the folder was read', () => {
	it('writes nothing', async () => {
		const { plugin, vault } = makePlugin();
		const res = await refreshPair(plugin, pair, { list: async () => listing, stopped: () => true });
		expect(res).toEqual({ ok: false, error: 'cancelled' });
		expect(vault.size).toBe(0);
	});
});
