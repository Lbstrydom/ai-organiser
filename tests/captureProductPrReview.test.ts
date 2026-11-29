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
import { CaptureReviewModal } from '../src/ui/modals/CaptureReviewModal';
import { upsertEntry } from '../src/services/captureInbox/captureJournal';
import { emptyJournal, type CaptureEntry } from '../src/services/captureInbox/captureTypes';
import { en } from '../src/i18n/en';

beforeAll(() => installObsidianDomShims());

const t = en.captureInbox;
const plugin = { t: en, settings: { sweepMaxChars: 12000 } } as never;

const base: CaptureEntry = {
	id: 'Inbox/Idea.md', state: 'awaiting_review', fingerprint: 'f', processingVersion: 1, attempts: 0, createdAt: 1, updatedAt: 1,
	hasNote: true, source: 'note-text', noteText: 'An idea', attachments: [], proposal: { title: 'Idea', tags: [], folder: 'Areas' },
};

function open(entry: CaptureEntry) {
	const journal = upsertEntry(emptyJournal(), entry);
	const ctl = {
		store: { get: () => journal, subscribe: () => () => undefined },
		folderOptions: () => ['Areas'], sweepAvailable: () => false, sweepFeatureOn: () => false,
		organise: vi.fn(async () => 'Areas/Idea.md'),
		accept: vi.fn(async () => true), openNote: vi.fn(),
	};
	const modal = new CaptureReviewModal({} as never, plugin, ctl as never, entry.id);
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

describe('spoken tasks in the review window', () => {
	const area = (el: HTMLElement) => el.querySelector<HTMLTextAreaElement>('#ai-organiser-capture-tasks');

	it('lists what was found, editable, and Accept writes the edited list', async () => {
		const { el, button, ctl } = open(spoken);
		expect(area(el)!.value).toBe('Task: call the plumber.');
		area(el)!.value = 'Ring the plumber\nBuy tape';
		area(el)!.dispatchEvent(new Event('input'));
		button(t.acceptText)!.click();
		await settle();
		expect(ctl.accept).toHaveBeenCalledWith('Inbox/Idea.md', expect.objectContaining({ tasks: ['Ring the plumber', 'Buy tape'] }));
	});

	it('follows an edit of the transcript until the list itself is edited', () => {
		const { el } = open(spoken);
		const machine = el.querySelector<HTMLTextAreaElement>('#ai-organiser-capture-machine')!;
		machine.value = 'Remind me to buy tape.';
		machine.dispatchEvent(new Event('input'));
		expect(area(el)!.value).toBe('Remind me to buy tape.');
	});

	it('shows the written list read-only after Accept, and none for a note without audio', () => {
		const done = open({ ...spoken, state: 'accepted', tasks: ['Call the plumber'] });
		expect(area(done.el)!.readOnly).toBe(true);
		expect(area(open(base).el)).toBeNull();
	});
});
