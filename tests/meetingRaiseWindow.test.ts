// @vitest-environment happy-dom
/** "Raise with…" in the Review meeting actions window: where the button exists, the raised row, Undo, and the review mark that waits for the close. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => {
    const real = await orig<typeof import('./mocks/obsidian')>();
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        constructor(public app: unknown) {}
        setTitle(): void { /* not looked at */ }
        onOpen(): void { /* the window's own */ }
        open(): void { document.body.append(this.modalEl); this.modalEl.append(this.contentEl); this.onOpen(); }
        close(): void { (this as unknown as { onClose(): void }).onClose(); this.modalEl.remove(); }
    }
    return { ...real, Modal: DomModal };
});
vi.mock('../src/commands/inboxSweepCommands', () => ({ runSendApproved: vi.fn(async () => undefined) }));

import { en } from '../src/i18n/en';
import { err, ok } from '../src/core/result';
import { createTFolder } from './mocks/obsidian';
import { World } from './helpers/raiseWorld';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { MeetingActionsReviewModal } from '../src/ui/modals/MeetingActionsReviewModal';
import type { ReviewMeeting, ReviewModel, ReviewRow } from '../src/services/meetingPipeline/reviewModel';

const flush = async (): Promise<void> => { for (let i = 0; i < 25; i++) await new Promise((r) => setTimeout(r, 0)); };
const row = (key: string, text: string, state: string, ownerKind: string, heading = 'Louis'): ReviewRow => ({ key, line: { text, heading, blockId: key } as never, fingerprint: key, state: state as never, ownerKind: ownerKind as never, selectable: state === 'open' });
const MEETING = '11111111-2222-4333-8444-555555555555';

let w: World;
let model: ReviewModel;
const calls = { dismiss: 0, undo: 0, hold: [] as string[], release: [] as string[] };
let failDismiss = false;

function setup(over: Record<string, unknown> = {}, present: string[] = ['Anna Berg']) {
    const meeting: ReviewMeeting = { notePath: '0 Inbox/Meeting.md', title: 'Plan', recorded: '2026-12-18', meetingId: MEETING, rows: [row('k1', 'Agree the budget', 'open', 'mine'), row('k2', 'Find a venue', 'open', 'unassigned'), row('k3', 'Send the deck', 'other-person', 'other', 'Ben Olsen')], pending: 2, needsId: false };
    model = { meetings: [meeting], pending: 2 };
    const service = {
        open: async () => ok(structuredClone(model)), reviewer: () => 'this', claimReviewer: async () => undefined, canSend: () => false,
        dismissForRaise: async (sel: { row: { key: string } }) => { calls.dismiss++; if (failDismiss) return err('write-failed'); model.meetings[0].rows = model.meetings[0].rows.filter((r) => r.key !== sel.row.key); model.pending--; return ok({ blockId: sel.row.key, rev: 1, fingerprint: 'f' }); },
        undoRaise: async () => { calls.undo++; model.meetings[0].rows.unshift(row('k1', 'Agree the budget', 'open', 'mine')); model.pending++; return ok(undefined); },
        holdReviewed: (p: string) => { calls.hold.push(p); },
        releaseReviewed: async (p: string[]) => { calls.release.push(...p); return ok(model); },
    };
    const base = w.plugin({ weeklyRhythm: true, featureFlags: { 'inbox-sweep': true }, meetingMyNames: ['Louis'], ...over }) as Record<string, unknown>;
    const plugin = { ...base, plaudImport: { names: { presentNames: () => present } } };
    const modal = new MeetingActionsReviewModal({} as never, plugin as never, service as never, '0 Inbox/Meeting.md');
    modal.open();
    return { modal, service };
}
const buttons = (): string[] => Array.from(document.querySelectorAll('li button')).map((b) => b.textContent ?? '');
const click = async (label: string): Promise<void> => { (Array.from(document.querySelectorAll('button')).find((b) => b.textContent === label) as HTMLButtonElement).click(); await flush(); };

beforeEach(() => {
    installObsidianDomShims();
    w = new World();
    w.files.set('5 People', createTFolder('5 People'));
    w.files.set('0 Inbox', createTFolder('0 Inbox'));
    w.add('0 Inbox/Meeting.md', 'meeting');
    w.add('5 People/Anna Berg.md', '# Anna\n\n## Agenda\n\n- [ ] Old\n');
    Object.assign(calls, { dismiss: 0, undo: 0, hold: [], release: [] });
    failDismiss = false;
});
afterEach(() => { document.body.replaceChildren(); });

describe('where Raise with… exists', () => {
    it('on a mine and an unassigned open action, not on another person\'s, which only has Track as waiting for', async () => {
        setup();
        await flush();
        const raise = Array.from(document.querySelectorAll('li')).map((li) => Array.from(li.querySelectorAll('button')).map((b) => b.textContent));
        expect(raise[0]).toContain(en.rhythm.raiseWith);
        expect(raise[1]).toContain(en.rhythm.raiseWith);
        expect(raise[2]).not.toContain(en.rhythm.raiseWith);
        expect(raise[2]).toContain(en.meetingPipeline.trackWaiting);
    });
    it.each([
        ['the switch is off', { weeklyRhythm: false }],
        ['no people folder is set', { peopleNotesFolder: '' }],
        ['no inbox feature is on', { featureFlags: {} }],
    ])('nothing is offered when %s', async (_name, over) => {
        setup(over);
        await flush();
        expect(buttons().join('|')).not.toContain(en.rhythm.raiseWith);
        expect(document.body.textContent).not.toContain(en.rhythm.raisePickerLabel);
    });
});

describe('raise and Undo in the window', () => {
    it('raises with a present name, says where the matter is, holds the review mark, and Undo gives the row back', async () => {
        const { modal } = setup();
        await flush();
        await click(en.rhythm.raiseWith);
        expect(document.querySelector('.ai-organiser-person-picker[aria-labelledby]')).not.toBeNull();
        await click('Anna Berg');
        expect(w.disk.get('5 People/Anna Berg.md')).toContain('- [ ] Agree the budget [[0 Inbox/Meeting]]');
        const status = Array.from(document.querySelectorAll('[role="status"]')).map((e) => e.textContent);
        expect(status).toContain("On Anna Berg's agenda, not sent to Google Tasks");
        expect(calls).toMatchObject({ dismiss: 1, hold: ['0 Inbox/Meeting.md'] });
        expect(buttons()).toContain(en.rhythm.raiseUndo);
        await click(en.rhythm.raiseUndo);
        expect(calls.undo).toBe(1);
        expect(w.disk.get('5 People/Anna Berg.md')).toBe('# Anna\n\n## Agenda\n\n- [ ] Old\n');
        expect(buttons().filter((b) => b === en.rhythm.raiseWith)).toHaveLength(2);
        expect(calls.release).toEqual([]);
        // Closing: the mark may be made now, and not before.
        modal.close();
        await flush();
        expect(calls.release).toEqual(['0 Inbox/Meeting.md']);
    });

    it('the last open action raised: its meeting stays on screen with the raised row and Undo until the window closes', async () => {
        setup();
        model.meetings[0].rows = [model.meetings[0].rows[0]];
        await flush();
        await click(en.rhythm.raiseWith);
        await click('Anna Berg');
        expect(model.meetings[0].rows).toEqual([]);
        expect(document.body.textContent).toContain('Agree the budget');
        expect(document.body.textContent).not.toContain(en.meetingPipeline.reviewEmpty);
        expect(buttons()).toContain(en.rhythm.raiseUndo);
    });

    it('the decision fails: the topic is written, the row is as it was, with the reason said and the picker still open', async () => {
        setup();
        await flush();
        failDismiss = true;
        await click(en.rhythm.raiseWith);
        await click('Anna Berg');
        expect(w.disk.get('5 People/Anna Berg.md')).toContain('Agree the budget');
        expect(buttons().filter((b) => b === en.rhythm.raiseUndo)).toHaveLength(0);
        expect(model.meetings[0].rows).toHaveLength(3);
        // pressing again: still one topic, and now the decision is made
        failDismiss = false;
        await click('Anna Berg');
        expect((w.disk.get('5 People/Anna Berg.md') ?? '').split('Agree the budget').length - 1).toBe(1);
        expect(buttons()).toContain(en.rhythm.raiseUndo);
    });

    it('another person is picked by a name that matches no note: the question, with Make a note', async () => {
        setup({}, ['Eli Strand']);
        await flush();
        await click(en.rhythm.raiseWith);
        await click('Eli Strand');
        expect(document.body.textContent).toContain("Which note is Eli Strand's?");
        await click('Make a note for Eli Strand');
        expect(w.disk.get('5 People/Eli Strand.md')).toBe('## Agenda\n\n- [ ] Agree the budget [[0 Inbox/Meeting]]\n');
    });
});
