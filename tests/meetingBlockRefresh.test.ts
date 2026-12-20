// @vitest-environment happy-dom
/** Last met redraws: only open person notes whose block would show something else; never a note that is not a person's. */
import { describe, expect, it, vi } from 'vitest';
import { MarkdownView } from './mocks/obsidian';
import { refreshMeetingBlocksNow, renderMeetingsBlock, type MeetingsBlockDeps } from '../src/ui/personMeetingsBlock';
import type { MeetingOf } from '../src/services/rhythm/personMeetings';
import { installObsidianDomShims } from './helpers/obsidianDom';

const m = (path: string, day: string): MeetingOf => ({ path, title: path, day, meetingId: path });
function world(initial: Record<string, MeetingOf[]>) {
    const meetings = { ...initial };
    const deps: MeetingsBlockDeps = {
        isPerson: (p) => p.startsWith('5 People/'), meetings: (p) => meetings[p] ?? [], today: () => '2026-12-20', describe: (d) => d, open: () => undefined,
        text: { lastMet: 'Last met {date}:', all: 'All {n} meetings', more: 'more' },
    };
    const leaves = ['5 People/Anna.md', '0 Inbox/Plain.md'].map((path) => {
        const view = new MarkdownView() as unknown as { file: { path: string }; editor: unknown; previewMode: { rerender: ReturnType<typeof vi.fn> } };
        view.file = { path };
        view.editor = { cm: { dispatch: vi.fn() } };
        view.previewMode = { rerender: vi.fn() };
        return { view };
    });
    const app = { workspace: { getLeavesOfType: () => leaves } } as never;
    return { meetings, deps, leaves, app, rerenders: (i: number) => leaves[i].view.previewMode.rerender.mock.calls.length };
}

describe('refreshing the blocks', () => {
    it('a leaf that is not a person\'s note is never redrawn, and a person\'s note only when its meetings changed, then once', () => {
        installObsidianDomShims();
        const w = world({ '5 People/Anna.md': [m('a.md', '2026-12-01')] });
        renderMeetingsBlock(document, w.deps, '5 People/Anna.md');
        // nothing changed: no leaf is redrawn
        expect(refreshMeetingBlocksNow(w.app, w.deps)).toBe(0);
        // an unrelated change (every other note was edited): still nothing
        expect(w.rerenders(0) + w.rerenders(1)).toBe(0);
        // the person's meetings change: that note once, the plain note never
        w.meetings['5 People/Anna.md'] = [m('a.md', '2026-12-01'), m('b.md', '2026-12-16')];
        expect(refreshMeetingBlocksNow(w.app, w.deps)).toBe(1);
        expect([w.rerenders(0), w.rerenders(1)]).toEqual([1, 0]);
        // drawn again with the new data, then asking again changes nothing
        renderMeetingsBlock(document, w.deps, '5 People/Anna.md');
        expect(refreshMeetingBlocksNow(w.app, w.deps)).toBe(0);
        expect(w.rerenders(0)).toBe(1);
        expect((w.leaves[1].view.editor as { cm: { dispatch: ReturnType<typeof vi.fn> } }).cm.dispatch).not.toHaveBeenCalled();
    });
});
