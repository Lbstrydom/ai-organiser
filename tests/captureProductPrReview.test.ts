// @vitest-environment happy-dom
/**
 * The capture review window: Create note for a plain note, its label, and "Move originals to the archive".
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

function open(entry: CaptureEntry, pending = 0) {
	const journal = upsertEntry(emptyJournal(), entry);
	const ctl = {
		store: { get: () => journal, subscribe: () => () => undefined },
		folderOptions: () => ['Areas'], sweepAvailable: () => false, sweepFeatureOn: () => false,
		organise: vi.fn(async () => 'Areas/Idea.md'), archive: vi.fn(async () => 'Archive/Idea.md'),
		accept: vi.fn(async () => true), openNote: vi.fn(), archiveFolder: () => 'Archive', pendingTasks: vi.fn(async () => pending),
	};
	const modal = new CaptureReviewModal({} as never, plugin, ctl as never, entry.id);
	modal.open();
	const el = (modal as unknown as { contentEl: HTMLElement }).contentEl;
	const button = (text: string) => Array.from(el.querySelectorAll('button')).find((b) => b.textContent === text);
	const archiveBox = () => el.querySelector<HTMLInputElement>('#ai-organiser-capture-archive');
	return { el, ctl, button, archiveBox };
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

	it('offers the archive move, ticked, and runs it after the note is created', async () => {
		const { button, archiveBox, ctl } = open(base);
		expect(archiveBox()!.checked).toBe(true);
		button(createLabel)!.click();
		await settle();
		expect(ctl.organise).toHaveBeenCalledOnce();
		expect(ctl.archive).toHaveBeenCalledWith('Inbox/Idea.md');
	});

	it('unticked: only creates the note', async () => {
		const { button, archiveBox, ctl } = open(base);
		const box = archiveBox()!;
		box.checked = false;
		box.dispatchEvent(new Event('change'));
		button(createLabel)!.click();
		await settle();
		expect(ctl.organise).toHaveBeenCalledOnce();
		expect(ctl.archive).not.toHaveBeenCalled();
	});

	it('does not move anything when the note was not created', async () => {
		const { button, ctl } = open(base);
		ctl.organise.mockResolvedValueOnce(null as never);
		button(createLabel)!.click();
		await settle();
		expect(ctl.archive).not.toHaveBeenCalled();
	});

	it('offers the move again on an organised capture whose originals are still in the inbox', async () => {
		const { button, ctl, archiveBox } = open({ ...base, state: 'organised', unwritten: true, organise: { targetPath: 'Areas/Idea.md', createdPath: 'Areas/Idea.md' } });
		expect(archiveBox()).toBeNull();
		button(t.archiveNow)!.click();
		await settle();
		expect(ctl.archive).toHaveBeenCalledWith('Inbox/Idea.md');
	});

	it('says so once they are archived, and offers nothing more', () => {
		const { button, el } = open({ ...base, state: 'organised', unwritten: true, archivedAt: 5, organise: { targetPath: 'Areas/Idea.md', createdPath: 'Areas/Idea.md' } });
		expect(el.textContent).toContain(t.archivedLine);
		expect(button(t.archiveNow)).toBeUndefined();
		expect(button(t.markProcessed)).toBeUndefined();
	});
});

const spoken: CaptureEntry = {
	...base, source: 'transcript', text: 'Task: call the plumber.', noteText: '', attachments: [{ path: 'Inbox/a.m4a', size: 1, kind: 'audio' }],
};

describe('spoken tasks in the review window', () => {
	const area = (el: HTMLElement) => el.querySelector<HTMLTextAreaElement>('#ai-organiser-capture-tasks');

	it('lists what was found, editable, and Accept writes the edited list', async () => {
		const { el, button, ctl } = open(spoken);
		expect(area(el)!.value).toBe('Call the plumber');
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
		expect(area(el)!.value).toBe('Buy tape');
	});

	it('shows the written list read-only after Accept, and none for a note without audio', () => {
		const done = open({ ...spoken, state: 'accepted', tasks: ['Call the plumber'] });
		expect(area(done.el)!.readOnly).toBe(true);
		expect(area(open(base).el)).toBeNull();
	});
});

describe('a task count that fails', () => {
	it('leaves the box unticked and says the note could not be checked', async () => {
		const { el, archiveBox } = open(base, Promise.reject(new Error('x')) as never);
		await settle();
		expect(archiveBox()!.checked).toBe(false);
		expect(el.textContent).toContain(t.archiveTasksUnknown);
	});
});

describe('archiving while the sweep has not processed the tasks', () => {
	const accepted: CaptureEntry = { ...spoken, state: 'accepted', tasks: ['Call the plumber'] };
	const warning = t.archiveTasksWarning.replace('{count}', '1').replace('[it|them]', 'it').replace('task[s]', 'task');

	it('warns, unticks the box and does not move on its own', async () => {
		const { el, button, archiveBox, ctl } = open(accepted, 1);
		await settle();
		expect(el.textContent).toContain(warning);
		expect(archiveBox()!.checked).toBe(false);
		button(createLabel)!.click();
		await settle();
		expect(ctl.organise).toHaveBeenCalledOnce();
		expect(ctl.archive).not.toHaveBeenCalled();
	});

	it('does not move even when Create is pressed before the count arrived', async () => {
		const { button, ctl } = open(accepted, 1);
		button(createLabel)!.click();
		await settle();
		expect(ctl.archive).not.toHaveBeenCalled();
	});

	it('moves when the person ticks the box', async () => {
		const { button, archiveBox, ctl } = open(accepted, 1);
		await settle();
		const box = archiveBox()!;
		box.checked = true;
		box.dispatchEvent(new Event('change'));
		button(createLabel)!.click();
		await settle();
		expect(ctl.archive).toHaveBeenCalledOnce();
	});

	it('says it beside the later button too', async () => {
		const { el, button } = open({ ...accepted, state: 'organised', organise: { targetPath: 'Areas/x.md', createdPath: 'Areas/x.md' } }, 1);
		await settle();
		expect(el.textContent).toContain(t.archiveTasksWarningNow.replace('{count}', '1').replace('[it|them]', 'it').replace('task[s]', 'task'));
		expect(button(t.archiveNow)!.disabled).toBe(false);
	});
});
