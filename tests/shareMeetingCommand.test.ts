/** "Share this meeting…": the note is read once, the window gets it, and each way out does what it says and nothing to the note. */
import type { TFile } from 'obsidian';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTFile, mockNotices } from './mocks/obsidian';

const seen = vi.hoisted(() => ({ windows: [] as ShareMeetingOptions[], wrote: [] as Array<{ html: string; plain: string }>, answer: 'rich' as 'rich' | 'plain' | 'failed' | 'throws' }));
vi.mock('../src/ui/modals/ShareMeetingModal', () => ({ ShareMeetingModal: class { constructor(_app: unknown, private readonly o: ShareMeetingOptions) {} open(): void { seen.windows.push(this.o); } } }));
vi.mock('../src/ui/utils/richClipboard', () => ({ writeRichClipboard: (c: { html: string; plain: string }) => { seen.wrote.push(c); return seen.answer === 'throws' ? Promise.reject(new Error('x')) : Promise.resolve(seen.answer); } }));

import { openShareMeeting } from '../src/commands/shareMeetingCommand';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { en } from '../src/i18n/en';
import type AIOrganiserPlugin from '../src/main';
import { selected } from '../src/services/meetingPipeline/shareVersion';
import type { ShareMeetingOptions } from '../src/ui/modals/ShareMeetingModal';
import { MINE, levelsNote } from './helpers/levelsNote';

const t = en.meetingPipeline;
function world(text: string, path = 'Inbox/M.md') {
    const reads = { n: 0 };
    const file = createTFile(path) as unknown as TFile;
    // No write API at all: a write would fail the test
    const plugin = {
        t: en, settings: { ...structuredClone(DEFAULT_SETTINGS), meetingMyNames: MINE },
        app: { workspace: { getActiveFile: () => file, getLeavesOfType: () => [] }, vault: { cachedRead: () => { reads.n++; return Promise.resolve(text); } } },
    } as unknown as AIOrganiserPlugin;
    return { plugin, file, reads };
}
const all = (o: ShareMeetingOptions) => selected(o.snapshot, { details: false, out: new Set<string>() });

describe('Share this meeting', () => {
    beforeEach(() => { seen.windows = []; seen.wrote = []; seen.answer = 'rich'; mockNotices.length = 0; });

    it('opens the window with the note, its day and what is left out, and copies nothing by itself', async () => {
        const w = world(`${levelsNote()}\n## My notes\n\nx\n`);
        await openShareMeeting(w.plugin, 'copy', w.file);
        expect(seen.windows).toHaveLength(1);
        const o = seen.windows[0];
        expect([o.main, o.day, o.leftOut]).toEqual(['copy', '10 December 2026', 'Left out, as it is not part of the meeting sections: "My notes".']);
        expect([seen.wrote, mockNotices]).toEqual([[], []]);
    });

    it('copies what the window hands over, from the one reading of the note', async () => {
        const w = world(levelsNote());
        await openShareMeeting(w.plugin, 'copy');
        const o = seen.windows[0];
        expect(await o.run('copy', all(o))).toBe(true);
        expect(await o.run('actions', all(o))).toBe(true);
        expect(seen.wrote[0].plain).toContain('In short');
        expect(seen.wrote[1].plain.startsWith('Anna Berg\n- Order the hedge plants')).toBe(true);
        expect(seen.wrote[1].plain).not.toContain('In short');
        expect([w.reads.n, mockNotices]).toEqual([1, [t.shareCopied, t.shareCopied]]);
    });

    it('says when only plain text was copied, and a failed copy keeps the window with what to do next', async () => {
        const w = world(levelsNote());
        await openShareMeeting(w.plugin, 'copy');
        const o = seen.windows[0];
        seen.answer = 'plain';
        expect(await o.run('copy', all(o))).toBe(true);
        seen.answer = 'failed';
        expect(await o.run('copy', all(o))).toBe(false);
        expect(mockNotices[0]).toBe(t.shareCopiedPlain);
        seen.answer = 'throws';
        expect(await o.run('actions', all(o))).toBe(false);
        expect(mockNotices[1]).toContain('Nothing was copied.');
        expect(mockNotices[2]).toBe(mockNotices[1]);
    });

    it('opens no window for a note that is no meeting, for another file, or for a meeting not processed yet', async () => {
        for (const [text, path, said] of [['# plain', 'a.md', t.wordNotMeeting], ['x', 'a.canvas', t.wordNotMeeting], [levelsNote().split('![[')[0], 'a.md', 'no summary, actions or minutes']] as const) {
            mockNotices.length = 0;
            await openShareMeeting(world(text, path).plugin, 'copy');
            expect(mockNotices).toHaveLength(1);
            expect(mockNotices[0]).toContain(said);
        }
        expect(seen.windows).toHaveLength(0);
    });
});
