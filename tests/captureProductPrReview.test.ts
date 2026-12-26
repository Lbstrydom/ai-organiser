// @vitest-environment happy-dom
/**
 * The capture review window: Create note for a plain note, its label.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';

vi.mock('obsidian', async () => {
	const mod = await import('./mocks/obsidian');
	class DomModal {
		contentEl = document.createElement('div');
		containerEl = document.createElement('div');
		constructor(public app: unknown) {}
		open(): void { (this as unknown as { onOpen(): void }).onOpen(); }
		close(): void { (this as unknown as { onClose(): void }).onClose(); }
		onOpen(): void { /* a modal with nothing to set up */ }
		onClose(): void { /* a modal with nothing to clean up */ }
	}
	class DomButton {
		buttonEl: HTMLButtonElement;
		constructor(parent: HTMLElement) { this.buttonEl = parent.appendChild(document.createElement('button')); }
		setButtonText(text: string): this { this.buttonEl.textContent = text; return this; }
		setCta(): this { return this; }
		setDisabled(disabled: boolean): this { this.buttonEl.disabled = disabled; return this; }
		onClick(fn: () => void): this { this.buttonEl.addEventListener('click', fn); return this; }
	}
	return { ...mod, Modal: DomModal, ButtonComponent: DomButton };
});

import { installObsidianDomShims } from './helpers/obsidianDom';
import { mockNotices } from './mocks/obsidian';
import { CaptureReviewModal } from '../src/ui/modals/CaptureReviewModal';
import { upsertEntry } from '../src/services/captureInbox/captureJournal';
import { emptyJournal, type CaptureEntry } from '../src/services/captureInbox/captureTypes';
import { en } from '../src/i18n/en';

beforeAll(() => installObsidianDomShims());

const t = en.captureInbox;
const plugin = { t: en, settings: {} } as never;

const base: CaptureEntry = {
	id: 'Inbox/Idea.md', state: 'awaiting_review', fingerprint: 'f', processingVersion: 1, attempts: 0, createdAt: 1, updatedAt: 1,
	hasNote: true, source: 'note-text', noteText: 'An idea', attachments: [], proposal: { title: 'Idea', tags: [], folder: 'Areas' },
};

function open(entry: CaptureEntry, reach: string | null = null) {
	const journal = upsertEntry(emptyJournal(), entry);
	const ctl = {
		store: { get: () => journal, subscribe: () => () => undefined },
		folderOptions: () => ['Areas'], sweepAvailable: () => false, sweepFeatureOn: () => false,
		organise: vi.fn(async () => 'Areas/Idea.md'),
		accept: vi.fn(async () => true), openNote: vi.fn(), taskReach: vi.fn(async () => reach),
	};
	const modal = new CaptureReviewModal({ vault: { getAbstractFileByPath: () => null } } as never, plugin, ctl as never, entry.id);
	modal.open();
	const el = (modal as unknown as { contentEl: HTMLElement }).contentEl;
	const button = (text: string) => Array.from(el.querySelectorAll('button')).find((b) => b.textContent === text);
	return { el, ctl, button };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const createLabel = t.createNote.replace('{folder}', 'Areas');

describe('Create note in the review window', () => {
	it('no longer says it copies', () => {
		expect(t.createNote).toBe('Create note in {folder}');
	});

	it('is available for a plain note before anything is written to it', () => {
		const { button, el } = open(base);
		expect(button(createLabel)!.disabled).toBe(false);
		expect(el.textContent).not.toContain(t.needsAcceptFirst);
	});

	it('still waits for Accept when there is audio', () => {
		const { button, el } = open({ ...base, source: 'mixed', text: 'spoken', attachments: [{ path: 'Inbox/a.m4a', size: 1, kind: 'audio' }] });
		expect(button(createLabel)!.disabled).toBe(true);
		expect(el.textContent).toContain(t.needsAcceptFirst);
	});

	it('offers no way to move the original', () => {
		const { el } = open({ ...base, state: 'organised', unwritten: true, organise: { targetPath: 'Areas/Idea.md', createdPath: 'Areas/Idea.md' } });
		expect(el.querySelector('input[type="checkbox"]')).toBeNull();
		expect(el.textContent).not.toMatch(/archive/i);
	});
});

const spoken: CaptureEntry = {
	...base, source: 'transcript', text: 'Task: call the plumber.', noteText: '', attachments: [{ path: 'Inbox/a.m4a', size: 1, kind: 'audio' }],
};

describe('found tasks in the review window', () => {
	const rows = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLInputElement>('.ai-organiser-capture-task-text'));
	const type = (input: HTMLInputElement | HTMLTextAreaElement, value: string) => { input.value = value; input.dispatchEvent(new Event('input')); };
	const two: CaptureEntry = { ...spoken, text: 'Task: call the plumber. Remind me to buy tape.' };

	it('lists each with its source sentence, and Accept writes every row not removed, as edited', async () => {
		const { el, button, ctl } = open(two);
		expect(rows(el).map((r) => r.value)).toEqual(['Task: call the plumber.', 'Remind me to buy tape.']);
		expect(el.textContent).toContain('“Task: call the plumber.”');
		type(rows(el)[0], 'Ring the plumber');
		button(t.taskRemove)!.click();
		expect(rows(el).map((r) => r.value)).toEqual(['Remind me to buy tape.']);
		button(t.acceptText)!.click();
		await settle();
		expect(ctl.accept).toHaveBeenCalledWith('Inbox/Idea.md', expect.objectContaining({ tasks: ['Remind me to buy tape.'] }));
	});

	it('keeps an edited row while the transcript is edited, and follows new sentences', () => {
		const { el } = open(two);
		type(rows(el)[0], 'Ring the plumber');
		type(el.querySelector<HTMLTextAreaElement>('#ai-organiser-capture-machine')!, 'Task: call the plumber. Task: pay rent.');
		expect(rows(el).map((r) => r.value)).toEqual(['Ring the plumber', 'Task: pay rent.']);
	});

	it('warns plainly when the sweep will not read them, before and at Accept', async () => {
		const { el, button } = open(spoken, 'sweep-off');
		await settle();
		const warning = t.taskReachWarning.replace('{reason}', t.taskReachReasons['sweep-off']);
		expect(el.textContent).toContain(warning);
		mockNotices.length = 0;
		button(t.acceptText)!.click();
		await settle();
		expect(mockNotices).toContain(warning);
	});

	it('a reach check that fails still lets Accept write, and says the note could not be checked', async () => {
		const { button, ctl } = open(spoken);
		ctl.taskReach.mockRejectedValue(new Error('x'));
		mockNotices.length = 0;
		button(t.acceptText)!.click();
		await settle();
		expect(ctl.accept).toHaveBeenCalled();
		expect(mockNotices).toContain(t.taskReachWarning.replace('{reason}', t.taskReachReasons.unknown));
	});

	it('shows the written list after Accept, and nothing for a note without machine text', () => {
		const done = open({ ...spoken, state: 'accepted', tasks: ['Call the plumber'] });
		expect(rows(done.el)).toEqual([]);
		expect(done.el.querySelector('li')!.textContent).toBe('Call the plumber');
		expect(rows(open(base).el)).toEqual([]);
	});
});
