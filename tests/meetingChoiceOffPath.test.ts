// @vitest-environment happy-dom
/**
 * The unused path of the Someday and Project choices: what the window shows and what is stored and frozen for sending, with lists, routing
 * rule, projects folder and project all set up. The snapshot was recorded before the choices existed.
 */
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

import { MeetingActionsReviewModal } from '../src/ui/modals/MeetingActionsReviewModal';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { flush } from './helpers/testUtils';
import { ChoiceWorld, MEETING_PATH, PROJECT_PATH, projectText } from './helpers/choiceWorld';

/** Ids, times and hashes differ from run to run; they are named in the order they appear. */
function steady(value: unknown): string {
    const seen = new Map<string, string>();
    return JSON.stringify(value, null, 2)
        .replace(/[0-9a-f]{64}|aio-[0-9a-z]{8,}(?:-[0-9a-z]+)*|\d{4}-\d\d-\d\dT[\d:.]+Z|(?<="(?:at|approvedAt|createdAt|runId|seq)": )\d{10,}/g, (m) => {
            if (!seen.has(m)) seen.set(m, `<${seen.size + 1}>`);
            return seen.get(m)!;
        });
}

beforeEach(() => { installObsidianDomShims(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2027-01-05T10:00:00Z')); });
afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

async function world() {
    const w = new ChoiceWorld();
    const { plugin, service } = w.build();
    const opened = await service.open();
    if (!opened.ok) throw new Error(opened.error);
    const meeting = opened.value.meetings[0];
    const row = (text: string) => meeting.rows.find((r) => r.line.text.startsWith(text))!;
    return { w, plugin, service, meeting, row };
}

const stored = (w: ChoiceWorld) => steady({ record: w.data['meeting-actions'], tasks: w.settings.sweepApprovals.map((a) => a.tasks) });

describe('the unused path', () => {
    it('the window', async () => {
        const { plugin, service } = await world();
        const modal = new MeetingActionsReviewModal({} as never, plugin, service, MEETING_PATH);
        modal.open();
        await flush(50);
        expect(Array.from(document.querySelectorAll('li')).map((li) => li.outerHTML)).toMatchSnapshot();
        expect(document.querySelector('.ai-organiser-meeting-footer')?.innerHTML).toMatchSnapshot();
    });

    it('send, waiting and dismiss', async () => {
        const { w, service, meeting, row } = await world();
        const sent = await service.send([{ meeting, row: row('Run'), kind: 'next_action' }, { meeting, row: { ...row('Send'), selectable: true }, kind: 'waiting_for' }], '2027-01-05');
        expect(sent).toEqual({ ok: true, value: { sent: 2 } });
        expect((await service.dismissAll([{ meeting, row: row('Book') }])).ok).toBe(true);
        expect(stored(w)).toMatchSnapshot();
        expect(w.disk.get(PROJECT_PATH)).toBe(projectText());
    });
});
