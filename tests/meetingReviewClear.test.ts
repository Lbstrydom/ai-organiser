// @vitest-environment happy-dom
/** The review window when a meeting needs no tracking: one button, Undo, the next meeting opens, and unassigned actions need no claim first. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => ({ openNote: vi.fn(async () => true) }));
vi.mock('obsidian', async (orig) => {
    const real = await orig<typeof import('./mocks/obsidian')>();
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        constructor(public app: unknown) {}
        setTitle(): void { /* not looked at */ }
        onOpen(): void { /* the window's own */ }
        onClose(): void { /* the window's own */ }
        open(): void { document.body.append(this.modalEl); this.modalEl.append(this.contentEl); this.onOpen(); }
        close(): void { this.modalEl.remove(); this.onClose(); }
    }
    return { ...real, Modal: DomModal };
});
vi.mock('../src/commands/inboxSweepCommands', () => ({ runSendApproved: vi.fn(async () => undefined) }));
vi.mock('../src/ui/utils/openExistingNote', () => ({ openExistingNote: sent.openNote, openLinkedNote: vi.fn() }));

import { en } from '../src/i18n/en';
import { ok, err } from '../src/core/result';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { appendRevision, emptyLedger } from '../src/services/meetingPipeline/meetingActionsLedger';
import type { Dismissed, Selection } from '../src/services/meetingPipeline/meetingActionsService';
import { buildReviewModel } from '../src/services/meetingPipeline/reviewModel';
import { MeetingActionsReviewModal } from '../src/ui/modals/MeetingActionsReviewModal';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { flush } from './helpers/testUtils';

const t = en.meetingPipeline;
const NOTE = ['# Plan', '', '## Actions', '', '### Owen', '- [ ] Draft the plan ^aio-aaaaaa', '', '### Anna', '- [ ] Book the hall ^aio-bbbbbb', '', '### Unassigned', '- [ ] Invite the guests ^aio-dddddd', ''].join('\n');

function world(fail = false) {
    let ledger = emptyLedger();
    let seq = 0;
    const calls = { send: [] as Selection[][], held: [] as string[], released: [] as string[][] };
    const service = {
        open: async () => ok(await buildReviewModel([0, 1].map((i) => ({
            notePath: `m${i}.md`, title: `Meeting ${i}`, recorded: '2027-01-12', meetingId: `11111111-2222-4333-8444-00000000000${i}`, voice: false, parsed: parseMeetingActions(NOTE, ['Owen'], false), actionsStatus: 'pending',
        })), ledger, [])),
        reviewer: () => 'this', canSend: () => true, hasSecret: async () => true, files: { unreadable: 0, unshared: null }, afterSend: async () => undefined,
        send: async (sel: Selection[]) => { calls.send.push(sel); return ok({ sent: sel.length }); },
        holdReviewed: (p: string) => { calls.held.push(p); },
        releaseReviewed: async (p: string[]) => { calls.released.push(p); return ok(undefined); },
        dismissAll: async (sels: Selection[]) => {
            if (fail) return err('write-failed');
            return ok(sels.map((sel): Dismissed => {
                ledger = appendRevision(ledger, sel.row.key, { fingerprint: sel.row.fingerprint, text: sel.row.line.text, decision: 'dismiss', state: 'dismissed', kind: 'next_action', at: '2027-01-12T10:00:00Z' }, ++seq);
                return { sel, receipt: { blockId: sel.row.line.blockId!, rev: 1, fingerprint: sel.row.fingerprint } };
            }));
        },
        undoDismissed: async () => { ledger = emptyLedger(); return ok(undefined); },
    };
    const modal = new MeetingActionsReviewModal({} as never, { t: en, settings: DEFAULT_SETTINGS } as never, service as never, 'm0.md');
    return { modal, calls };
}
const groups = (): HTMLDetailsElement[] => Array.from(document.querySelectorAll<HTMLDetailsElement>('details.ai-organiser-meeting-group'));
const doneFold = (): HTMLDetailsElement | null => document.querySelector('details.ai-organiser-meeting-done');
const heading = (): string => document.querySelector('.ai-organiser-meeting-heading')!.textContent!;
const button = (text: string, within: ParentNode = document): HTMLButtonElement => Array.from(within.querySelectorAll('button')).find((b) => b.textContent === text)!;
const click = async (b: HTMLButtonElement): Promise<void> => { b.click(); await flush(20); };

beforeEach(() => { installObsidianDomShims(); sent.openNote.mockClear(); });
afterEach(() => { document.body.replaceChildren(); });

describe('a meeting with nothing to track', () => {
    it('leaves the list in one click, the next meeting opens, and Undo brings it back', async () => {
        const { modal, calls } = world();
        modal.open(); await flush(20);
        expect(groups()).toHaveLength(2);
        await click(button(t.nothingToTrack, groups()[0]));
        expect(groups().map((g) => [g.querySelector('summary')!.textContent!.includes('Meeting 1'), g.open])).toEqual([[true, true], [false, false]]);
        expect(heading()).toBe(t.toReviewHeading.replace('{count}', '1'));
        expect(doneFold()!.open).toBe(false);
        expect(doneFold()!.querySelector('summary')!.textContent).toBe(t.doneHeading.replace('{count}', '1'));
        // At once: the window holds nothing back
        expect(calls.held).toEqual([]);
        await click(button(t.clearedUndo));
        expect(groups()).toHaveLength(2);
        expect(groups()[0].open).toBe(true);
        expect(doneFold()).toBeNull();
    });

    it('stays on the list when it could not be saved', async () => {
        const { modal } = world(true);
        modal.open(); await flush(20);
        await click(button(t.nothingToTrack, groups()[0]));
        expect(groups()).toHaveLength(2);
        expect(doneFold()).toBeNull();
    });

    it('an unassigned action can be ticked, and sending it records it as the person\'s own', async () => {
        const { modal, calls } = world();
        modal.open(); await flush(20);
        const group = groups()[0];
        expect(group.querySelectorAll('li input[type=checkbox]')).toHaveLength(2);
        expect(group.textContent).toContain(t.groupNoOwner.replace('{count}', '1'));
        // Folded below the person's own, so it is opened first.
        group.querySelector<HTMLDetailsElement>('.ai-organiser-meeting-fold')!.open = true;
        const box = group.querySelector<HTMLInputElement>('.ai-organiser-meeting-fold li input')!;
        box.checked = true; box.dispatchEvent(new Event('change')); await flush(5);
        await click(button(t.sendSelected.replace('{count}', '2')));
        expect(calls.send[0].map((s) => [s.row.line.text, s.claimed === true])).toEqual([['Draft the plan', false], ['Invite the guests', true]]);
    });

    it('Open note opens the note and closes the window', async () => {
        const { modal } = world();
        modal.open(); await flush(20);
        await click(button(t.openNote, groups()[0]));
        expect(sent.openNote).toHaveBeenCalledWith(expect.anything(), 'm0.md', en.process.noteMissing);
        expect(groups()).toHaveLength(0);
    });
});
