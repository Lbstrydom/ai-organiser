// @vitest-environment happy-dom
/**
 * Find embeds results window: no action that cannot succeed, no dead-end row, and the window stays open.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

const modals: Array<{ contentEl: HTMLElement }> = [];
vi.mock('obsidian', async () => {
	const base = await import('./mocks/obsidian');
	class DomModal {
		app: unknown;
		contentEl: HTMLElement;
		modalEl = document.createElement('div');
		titleEl = document.createElement('div');
		closes = 0;
		constructor(app: unknown) { this.app = app; this.contentEl = document.createElement('div'); modals.push(this); }
		open() { (this as unknown as { onOpen?: () => void }).onOpen?.(); }
		close() { this.closes++; (this as unknown as { onClose?: () => void }).onClose?.(); }
	}
	return { ...base, Modal: DomModal };
});

vi.mock('../src/services/attachmentEligibility', async (orig) => ({
	...(await orig<typeof import('../src/services/attachmentEligibility')>()),
	revalidate: vi.fn(),
	createAppVaultPort: vi.fn(() => ({})),
}));
vi.mock('../src/services/attachmentHomeService', async (orig) => ({
	...(await orig<typeof import('../src/services/attachmentHomeService')>()),
	createHomeContext: vi.fn(() => ({})),
	suggestHomes: vi.fn(),
	linkToNote: vi.fn(),
}));
const offload = vi.fn();
vi.mock('../src/commands/offloadCommands', () => ({ openOffloadForFile: (...a: unknown[]) => offload(...a) }));
vi.mock('../src/services/offload/offloadRuntime', () => ({ isOffloadAvailable: () => true }));

import { installObsidianDomShims } from './helpers/obsidianDom';
import { createTFile, mockNotices } from './mocks/obsidian';
import { EmbedScanResultsModal, resetEgressChoice } from '../src/ui/modals/EmbedScanResultsModal';
import { revalidate, type Eligibility } from '../src/services/attachmentEligibility';
import { suggestHomes, linkToNote } from '../src/services/attachmentHomeService';
import { scanNotes, type EmbedScanResult } from '../src/services/embedScanService';
import { en } from '../src/i18n/en';

beforeAll(() => installObsidianDomShims());
beforeEach(() => { resetEgressChoice(); vi.mocked(revalidate).mockReset(); offload.mockReset(); modals.length = 0; mockNotices.length = 0; });

const MB = 1024 * 1024;
const file = (path: string, sizeMB = 1) => {
	const f = createTFile(path);
	f.stat = { mtime: 1, ctime: 1, size: sizeMB * MB };
	return f;
};
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };

function setup(over: Partial<EmbedScanResult> = {}, noteText = '![[a.png]]\n') {
	const orphan = file('Att/a.png');
	const used = file('Att/big.m4a', 30);
	const note = createTFile('Notes/n.md');
	const files = new Map([orphan, used, note].map((f) => [f.path, f]));
	const events = new Map<string, (f: unknown) => void>();
	const openLinkText = vi.fn(async () => {});
	const app = {
		vault: { on: (name: string, cb: (f: unknown) => void) => { events.set(name, cb); return {}; }, offref: () => {}, getAbstractFileByPath: (p: string) => files.get(p) ?? null, read: vi.fn(async () => noteText) },
		workspace: { openLinkText },
		metadataCache: { getFirstLinkpathDest: (l: string) => (l === 'a.png' ? orphan : null) },
		fileManager: { trashFile: vi.fn(async () => {}) },
	};
	const settings = { protectedFolders: [], featureFlags: { 'embed-scan': true }, attachmentAllowLinkRemoval: true, attachmentLargeFileMB: 20, attachmentLinkHeading: 'Attachments' };
	const res: EmbedScanResult = {
		targets: [{ file: used, path: used.path, type: 'audio', sizeBytes: used.stat.size, references: [{ sourceFile: note, lineNumber: 1, isEmbedded: true, originalText: '![[big.m4a]]' }] }],
		possiblyOrphaned: [orphan], notesScanned: 1, cancelled: false, coverageFailures: [], ambiguousPaths: [], scanStartedAt: 1, occurrences: [], scannedReferrers: [], orphansChecked: true, ...over,
	};
	const modal = new EmbedScanResultsModal(app as never, en, res, { plugin: { settings, t: en, saveSettings: vi.fn() } as never });
	modal.open();
	const self = modal as unknown as { contentEl: HTMLElement; modalEl: HTMLElement; closes: number };
	return { modal: self, el: self.contentEl, app, openLinkText, events, orphan, used, note };
}

const row = (el: HTMLElement) => el.querySelector('.ai-organiser-embed-scan-orphan-row') as HTMLElement;
const button = (root: Element, text: string) => Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;

async function selectAndDelete(el: HTMLElement) {
	const box = row(el).querySelector('input[type="checkbox"]') as HTMLInputElement;
	box.checked = true;
	box.dispatchEvent(new Event('change'));
	(el.querySelector('.ai-organiser-embed-scan-delete-btn') as HTMLElement).click();
	await flush();
}

const referenced = (): Eligibility => ({ eligible: false, reasons: ['still-referenced'], referenceCount: 2, blockers: { referrers: [{ path: 'Notes/n.md', extension: 'md', lineNumber: 2, linktext: 'a.png' }], sameNameFiles: [], unreadable: [] } });

describe('Kept card offers only what the unlink service will do', () => {
	it.each([
		['the note properties', '---\ncover: "[[a.png]]"\n---\n', /properties/],
		['a code block', '```\n![[a.png]]\n```\n', /code/],
		['a plain link plus a code mention', '![[a.png]]\n\n`![[a.png]]`\n', /code/],
	])('no remove button for %s, and the card says why', async (_label, text, why) => {
		const h = setup({}, text);
		vi.mocked(revalidate).mockResolvedValue({ ok: true, value: new Map([[h.orphan.path, referenced()]]) });
		await selectAndDelete(h.el);
		const panel = h.el.querySelector('[role="region"]')!;
		expect(button(panel, en.embedScan.removeLinkAndDelete)).toBeUndefined();
		const note = panel.querySelector('.ai-organiser-embed-scan-kept-note')!;
		expect(note.textContent).toMatch(why);
	});
});

describe('opening a file', () => {
	it('says it could not open it, not that it did, when navigation fails', async () => {
		const h = setup();
		h.openLinkText.mockRejectedValue(new Error('nope'));
		(row(h.el).querySelector('button.ai-organiser-embed-scan-filename') as HTMLElement).click();
		await flush();
		expect(mockNotices.some((n) => n.includes('Opened'))).toBe(false);
		expect(mockNotices.length).toBe(1);
	});
});

describe('delete confirmation', () => {
	it('does not warn about broken links when the re-check just found none', async () => {
		const h = setup();
		vi.mocked(revalidate).mockResolvedValue({ ok: true, value: new Map([[h.orphan.path, { eligible: true, reasons: [], referenceCount: 0 }]]) });
		await selectAndDelete(h.el);
		const confirm = modals[modals.length - 1].contentEl;
		expect(confirm.textContent).toContain(h.orphan.name);
		expect(confirm.textContent).not.toMatch(/broken links/i);
		expect(confirm.textContent).toContain('your trash');
	});
});

describe('ambiguous orphan row', () => {
	it('names the other file and the note, says what to do, and opens that note', () => {
		const h = setup({ ambiguousPaths: ['Att/a.png'], ambiguity: { 'Att/a.png': { others: ['Old/a.png'], notes: ['Notes/n.md'] } } });
		const next = row(h.el).querySelector('.ai-organiser-embed-scan-next-step')!;
		expect(next.textContent).toContain('Old/a.png');
		expect(next.textContent).toContain('n');
		expect(next.textContent).toMatch(/scan again/i);
		button(row(h.el), en.embedScan.keptOpenNote)!.click();
		expect(h.openLinkText).toHaveBeenCalledWith('Notes/n.md', '', 'tab', { active: false });
		expect(h.modal.closes).toBe(0);
	});

	it('the scan records which files and notes made a name ambiguous', async () => {
		const a = file('A/img.png');
		const b = file('B/img.png');
		const note = createTFile('Notes/n.md');
		const app = { vault: { getFiles: () => [a, b, note], cachedRead: async () => '![[img.png]]', getAbstractFileByPath: () => null }, metadataCache: { getFirstLinkpathDest: () => a, resolvedLinks: {}, getFileCache: () => null } };
		const res = await scanNotes(app as never, [note], { includeOrphans: true });
		expect(res.ambiguity?.['B/img.png']).toEqual({ others: ['A/img.png'], notes: ['Notes/n.md'] });
		expect(res.orphansChecked).toBe(true);
		expect((await scanNotes(app as never, [note])).orphansChecked).toBe(false);
	});
});

describe('the window stays open', () => {
	it('opening an orphan, a referring note or the file itself opens a background tab', async () => {
		const h = setup();
		(row(h.el).querySelector('button.ai-organiser-embed-scan-filename') as HTMLElement).click();
		expect(h.openLinkText).toHaveBeenLastCalledWith('Att/a.png', '', 'tab', { active: false });
		(h.el.querySelector('.ai-organiser-embed-scan-row-header') as HTMLElement).click();
		(h.el.querySelector('.ai-organiser-embed-scan-ref-row') as HTMLElement).click();
		expect(h.openLinkText).toHaveBeenLastCalledWith('Notes/n.md', '', 'tab', { active: false });
		button(h.el, en.embedScan.openFile)!.click();
		expect(h.openLinkText).toHaveBeenLastCalledWith('Att/big.m4a', '', 'tab', { active: false });
		expect(h.modal.closes).toBe(0);
		await flush();
		expect(mockNotices.length).toBeGreaterThan(0);
	});

	it('Offload to Drive leaves the window open, and a file that then leaves the vault drops off the list', () => {
		const h = setup();
		(h.el.querySelector('.ai-organiser-embed-scan-row-header') as HTMLElement).click();
		button(h.el, en.offload.offloadAction)!.click();
		expect(offload).toHaveBeenCalledTimes(1);
		expect(h.modal.closes).toBe(0);
		h.events.get('delete')!(h.used);
		expect(h.el.querySelector('.ai-organiser-embed-scan-row-header')).toBeNull();
	});

	it('the kept card names the other file on its button and keeps the window open', async () => {
		const h = setup();
		vi.mocked(revalidate).mockResolvedValue({ ok: true, value: new Map([[h.orphan.path, { eligible: false, reasons: ['ambiguous-reference'], referenceCount: 0, blockers: { referrers: [], sameNameFiles: ['Old/a.png'], unreadable: [] } }]]) });
		await selectAndDelete(h.el);
		const panel = h.el.querySelector('[role="region"]')!;
		button(panel, 'Open Old/a.png')!.click();
		expect(h.openLinkText).toHaveBeenCalledWith('Old/a.png', '', 'tab', { active: false });
		expect(h.modal.closes).toBe(0);
		expect(panel.textContent).toMatch(/then scan again/i);
	});
});

describe('after Link', () => {
	it('shows the row as linked and no longer lets it be selected', async () => {
		const h = setup();
		vi.mocked(suggestHomes).mockResolvedValue({ ok: true, value: { candidates: [{ path: 'Notes/n.md', title: 'n', method: 'basic', protected: false }], egressDeclined: false } as never });
		vi.mocked(linkToNote).mockResolvedValue({ ok: true, value: { changed: true } });
		const box = row(h.el).querySelector('input') as HTMLInputElement;
		box.checked = true;
		box.dispatchEvent(new Event('change'));
		button(row(h.el), en.embedScan.suggestHome)!.click();
		await flush();
		button(h.el.querySelector('.ai-organiser-embed-scan-suggestion')!, en.embedScan.linkButton)!.click();
		await flush();
		expect(row(h.el).textContent).toContain('Linked from n');
		expect((row(h.el).querySelector('input') as HTMLInputElement).disabled).toBe(true);
		expect((row(h.el).querySelector('input') as HTMLInputElement).checked).toBe(false);
		expect(button(h.el.querySelector('.ai-organiser-embed-scan-suggestion')!, en.embedScan.linkedButton)!.disabled).toBe(true);
		expect(h.el.querySelector('.ai-organiser-embed-scan-selection-toolbar')!.classList.contains('hidden')).toBe(true);
	});
});

describe('polish', () => {
	it('a note or folder scan says why there is no unused-files list', () => {
		const h = setup({ possiblyOrphaned: [], orphansChecked: false });
		expect(h.el.textContent).toContain(en.embedScan.orphansNotChecked);
		expect(setup().el.textContent).not.toContain(en.embedScan.orphansNotChecked);
	});

	it('is a labelled dialog', () => {
		const h = setup();
		expect(h.modal.modalEl.getAttribute('role')).toBe('dialog');
		const id = h.modal.modalEl.getAttribute('aria-labelledby')!;
		expect(h.el.querySelector(`#${id}`)?.textContent).toBe(en.embedScan.resultsTitle);
	});

	it('an orphan row is not itself a link wrapped around its controls', () => {
		const h = setup();
		expect(row(h.el).getAttribute('role')).toBeNull();
		expect(row(h.el).getAttribute('tabindex')).toBeNull();
	});

	it('in-use reasons are not warnings, and their disabled checkbox says why', () => {
		const h = setup();
		const header = h.el.querySelector('.ai-organiser-embed-scan-row-header')!;
		expect(header.querySelector('.ai-organiser-embed-scan-reason')!.classList.contains('is-in-use')).toBe(true);
		expect(header.querySelector('input')!.getAttribute('title')).toBe('Used by 1 note or canvas');
		const css = readFileSync('styles.css', 'utf8');
		expect(css).toMatch(/\.ai-organiser-embed-scan-reason\.is-in-use\s*\{[^}]*--text-muted/);
		expect(css).toMatch(/\.ai-organiser-embed-scan-banner\.hidden\s*\{[^}]*display:\s*none/);
	});

	it('shows the large-file threshold', () => {
		const h = setup();
		expect(h.el.querySelector('.ai-organiser-embed-scan-type-chips')!.textContent).toContain('20 MB');
	});

	it('the Features description says what it can delete', () => {
		expect(en.features['embed-scan'].desc).toMatch(/trash/i);
		expect(en.features['embed-scan'].desc).not.toMatch(/hygiene|assets/i);
	});
});
