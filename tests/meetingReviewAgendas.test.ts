// @vitest-environment happy-dom
/** The agendas under the meetings of the review window: every meeting is read, and reading them never redraws the window. */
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
const MEETING = (n: number): string => `${String(n).padStart(8, '0')}-2222-4333-8444-555555555555`;

let w: World;

function setup(count: number) {
    const meetings: ReviewMeeting[] = Array.from({ length: count }, (_, n) => ({ notePath: `0 Inbox/Meeting ${n}.md`, title: `Plan ${n}`, recorded: '2026-12-18', meetingId: MEETING(n), rows: [row(`k${n}`, `Agree the budget ${n}`, 'open', 'mine')], pending: 1, needsId: false }));
    const model: ReviewModel = { meetings, pending: count };
    const service = { open: async () => ok(structuredClone(model)), reviewer: () => 'this', claimReviewer: async () => undefined, canSend: () => false, holdReviewed: () => undefined, releaseReviewed: async () => ok(model) };
    const base = w.plugin({ weeklyRhythm: true, featureFlags: { 'inbox-sweep': true }, meetingMyNames: ['Louis'] }) as Record<string, unknown>;
    const plugin = { ...base, plaudImport: { names: { presentNames: () => ['Anna Berg'] } } };
    const modal = new MeetingActionsReviewModal({} as never, plugin as never, service as never);
    modal.open();
    return modal;
}

beforeEach(() => {
    installObsidianDomShims();
    w = new World();
    w.files.set('5 People', createTFolder('5 People'));
    w.files.set('0 Inbox', createTFolder('0 Inbox'));
    w.add('5 People/Anna Berg.md', '# Anna\n\n## Agenda\n\n- [ ] Old\n');
});
afterEach(() => { document.body.replaceChildren(); });

describe('the agendas of the meetings', () => {
    it('are read for every meeting, not only the first twenty', async () => {
        setup(25);
        await flush();
        const groups = Array.from(document.querySelectorAll('details.ai-organiser-meeting-group'));
        expect(groups).toHaveLength(25);
        expect(groups.filter((g) => g.querySelector(':scope > .ai-organiser-person-agenda'))).toHaveLength(25);
    });

    it('arrive without drawing the window again: an open picker, an unfolded meeting and the focus stay', async () => {
        const modal = setup(25) as unknown as { readAgendas(): Promise<void> };
        await flush();
        const groups = Array.from(document.querySelectorAll('details.ai-organiser-meeting-group')) as HTMLDetailsElement[];
        // The person unfolds a meeting further down and opens the picker on its action.
        groups[3].open = true;
        groups[3].dispatchEvent(new Event('toggle'));
        const raise = Array.from(groups[3].querySelectorAll('button')).find((b) => b.textContent === en.rhythm.raiseWith) as HTMLButtonElement;
        raise.click();
        const nodes = Array.from(document.querySelectorAll('details.ai-organiser-meeting-group'));
        const focused = nodes[3].querySelector('button') as HTMLElement;
        focused.focus();
        expect(document.activeElement).toBe(focused);
        const picker = nodes[3].querySelector('input, select, [role="listbox"]');
        await modal.readAgendas();
        await flush();
        expect(Array.from(document.querySelectorAll('details.ai-organiser-meeting-group'))).toEqual(nodes);
        expect((nodes[3] as HTMLDetailsElement).open).toBe(true);
        expect(document.activeElement).toBe(focused);
        expect(picker).not.toBeNull();
        expect(document.body.contains(picker)).toBe(true);
    });
});
