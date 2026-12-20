// @vitest-environment happy-dom
/** Last met redraws: only open person notes whose block would show something else; never a note that is not a person's. */
import { describe, expect, it, vi } from 'vitest';
import { MarkdownView } from './mocks/obsidian';
import { refreshMeetingBlocksNow, renderMeetingsBlock, type MeetingsBlockDeps } from '../src/ui/personMeetingsBlock';
import type { MeetingOf } from '../src/services/rhythm/personMeetings';
import { installObsidianDomShims } from './helpers/obsidianDom';

const m = (path: string, day: string): MeetingOf => ({ path, title: path, day, meetingId: path });
type View = { file: { path: string }; editor: unknown; previewMode: { rerender: ReturnType<typeof vi.fn> }; containerEl: HTMLElement };
function world(initial: Record<string, MeetingOf[]>, paths = ['5 People/Anna.md', '0 Inbox/Plain.md']) {
    const meetings = { ...initial };
    const state = { person: true };
    const deps: MeetingsBlockDeps = {
        isPerson: (p) => state.person && p.startsWith('5 People/'), meetings: (p) => meetings[p] ?? [], today: () => '2026-12-20', describe: (d) => d, open: () => undefined,
        text: { lastMet: 'Last met {date}:', all: 'All {n} meetings', more: 'more' },
    };
    const leaves = paths.map((path) => {
        const view = new MarkdownView() as unknown as View;
        view.file = { path };
        view.editor = { cm: { dispatch: vi.fn() } };
        view.previewMode = { rerender: vi.fn() };
        view.containerEl = document.createElement('div');
        return { view };
    });
    const app = { workspace: { getLeavesOfType: () => leaves } } as never;
    /** What the view draws for its note now, in its own page */
    const draw = (i: number): void => {
        leaves[i].view.containerEl.replaceChildren();
        const block = renderMeetingsBlock(document, deps, leaves[i].view.file.path);
        if (block) leaves[i].view.containerEl.append(block);
    };
    return { meetings, deps, state, leaves, app, draw, rerenders: (i: number) => leaves[i].view.previewMode.rerender.mock.calls.length };
}

describe('refreshing the blocks', () => {
    it('a leaf that is not a person\'s note is never redrawn, and a person\'s note only when its meetings changed, then once', () => {
        installObsidianDomShims();
        const w = world({ '5 People/Anna.md': [m('a.md', '2026-12-01')] });
        w.draw(0);
        // nothing changed: no leaf is redrawn
        expect(refreshMeetingBlocksNow(w.app, w.deps)).toBe(0);
        // an unrelated change (every other note was edited): still nothing
        expect(w.rerenders(0) + w.rerenders(1)).toBe(0);
        // the person's meetings change: that note once, the plain note never
        w.meetings['5 People/Anna.md'] = [m('a.md', '2026-12-01'), m('b.md', '2026-12-16')];
        expect(refreshMeetingBlocksNow(w.app, w.deps)).toBe(1);
        expect([w.rerenders(0), w.rerenders(1)]).toEqual([1, 0]);
        // drawn again with the new data, then asking again changes nothing
        w.draw(0);
        expect(refreshMeetingBlocksNow(w.app, w.deps)).toBe(0);
        expect(w.rerenders(0)).toBe(1);
        expect((w.leaves[1].view.editor as { cm: { dispatch: ReturnType<typeof vi.fn> } }).cm.dispatch).not.toHaveBeenCalled();
    });

    it('a block already drawn is taken away when the note stops being a person\'s (the switch goes off, the folder changes)', () => {
        installObsidianDomShims();
        const w = world({ '5 People/Anna.md': [m('a.md', '2026-12-01')] });
        w.draw(0);
        expect(w.leaves[0].view.containerEl.querySelector('.ai-organiser-person-meetings')).not.toBeNull();
        w.state.person = false;
        expect(refreshMeetingBlocksNow(w.app, w.deps)).toBe(1);
        expect(w.rerenders(0)).toBe(1);
        expect((w.leaves[0].view.editor as { cm: { dispatch: ReturnType<typeof vi.fn> } }).cm.dispatch).toHaveBeenCalledTimes(1);
        // The view draws nothing now; asking again changes nothing.
        w.draw(0);
        expect(refreshMeetingBlocksNow(w.app, w.deps)).toBe(0);
    });

    it('two panes on one note are judged each by its own page', () => {
        installObsidianDomShims();
        const w = world({ '5 People/Anna.md': [m('a.md', '2026-12-01')] }, ['5 People/Anna.md', '5 People/Anna.md']);
        w.draw(0);
        w.draw(1);
        w.meetings['5 People/Anna.md'] = [m('a.md', '2026-12-01'), m('b.md', '2026-12-16')];
        // One pane is drawn again by its own doing before the refresh; the other still shows the old data and is redrawn.
        w.draw(0);
        expect(refreshMeetingBlocksNow(w.app, w.deps)).toBe(1);
        expect([w.rerenders(0), w.rerenders(1)]).toEqual([0, 1]);
    });
});
