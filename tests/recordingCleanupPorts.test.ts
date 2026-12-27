/** The real vault side of the recording clean-up: who counts as named, what counts as filed, the embed line and the bin setting. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));
const state = vi.hoisted(() => ({ answer: { state: 'none' } as unknown, missing: [] as string[] }));
vi.mock('../src/services/meetingPipeline/people/meetingPeople', () => ({
    answerState: () => state.answer,
    missingAnswers: () => state.missing,
    nameNow: (_c: unknown, l: { name?: string; label: string }) => l.name ?? l.label,
}));

import { cleanupPorts } from '../src/services/meetingPipeline/recordingCleanup/ports';
import { migrateOldSettings, DEFAULT_SETTINGS } from '../src/core/settings';

const AUDIO = 'audio/a.m4a';
const plugin = (over: Record<string, unknown> = {}, config: unknown = 'system') => ({
    settings: { sweepInboxFolders: ['0 Inbox'], sweepExcludedFolders: [], sweepExcludedTags: [], sweepExcludedProperties: [], sweepExcludedTerms: [], sweepSkipFolders: [], meetingInboxFolder: 'Meeting inbox', plaudImportFolder: 'Recordings', laterFolder: '6 Later', protectedFolders: ['Test recordings'], ...over },
    plaudImport: { names: { store: { refresh: async () => {}, get: () => ({}) } }, processing: { entries: () => [] } },
    app: { vault: { getConfig: () => config }, metadataCache: { getFirstLinkpathDest: (t: string) => (t === 'a.m4a' || t === AUDIO ? { path: AUDIO } : null) }, fileManager: {} },
});
const ports = (p = plugin()) => cleanupPorts(p as never);
const lines = (...speakers: string[]) => speakers.map((speaker, i) => ({ at: i, speaker, text: 'x' }));
const settled = (...s: string[]) => ports().speakersSettled('m1', lines(...s));
const answer = (kind: string, labels: Array<{ label: string; name?: string }>) => ({ state: 'one', answer: { kind, labels } });

describe('speakers', () => {
    it('are settled when every label is a name already', async () => expect(await settled('Ann', 'Ben')).toBe(true));
    it('are not when the transcript has no labels', async () => expect(await ports().speakersSettled('m1', [{ at: 0, text: 'x' }])).toBe(false));
    it('are not with a number nobody answered for', async () => { state.answer = { state: 'none' }; expect(await settled('Speaker 1')).toBe(false); });
    it('are not with two differing answers', async () => { state.answer = { state: 'two', answers: [] }; expect(await settled('Speaker 1')).toBe(false); });
    it('are not while an answer is unreadable', async () => {
        state.answer = answer('named', []); state.missing = ['x'];
        expect(await settled('Speaker 1')).toBe(false);
        state.missing = [];
    });
    it('are after Confirm or Skip: the person said what they know', async () => {
        for (const kind of ['named', 'labels']) { state.answer = answer(kind, []); expect(await settled('Speaker 1')).toBe(true); }
    });
    it('are not when taken suggestions leave one out', async () => {
        state.answer = answer('suggested', [{ label: 'Speaker 1', name: 'Ann' }]);
        expect(await settled('Speaker 1', 'Speaker 2')).toBe(false);
        expect(await settled('Speaker 1')).toBe(true);
    });
});

describe('where things are', () => {
    it('counts the waiting folders as not filed', () => {
        for (const path of ['0 Inbox/n.md', 'Meeting inbox/n.md', 'Recordings/n.md', '6 Later/n.md']) expect(ports().notYetFiled(path)).toBe(true);
        expect(ports().notYetFiled('1 Projects/n.md')).toBe(false);
    });
    it('never removes from a protected folder', () => {
        expect(ports().mayRemove('Test recordings/a.m4a')).toBe(false);
        expect(ports().mayRemove(AUDIO)).toBe(true);
    });
    it('knows when a delete would be for good', () => {
        expect(ports(plugin({}, 'none')).deletesForGood()).toBe(true);
        expect(ports(plugin({}, null)).deletesForGood()).toBe(true);
        for (const kind of ['system', 'local', undefined]) expect(ports(plugin({}, kind)).deletesForGood()).toBe(false);
    });
    it('replaces only a line that is the embed of this recording', () => {
        const replace = (text: string) => ports().replaceEmbed(text, 'n.md', AUDIO, 'GONE');
        expect(replace('a\r\n![[a.m4a]]\r\nb')).toEqual({ next: 'a\r\nGONE\r\nb', embed: '![[a.m4a]]' });
        expect(replace('see ![[a.m4a]] here')).toBeNull();
        expect(replace('![[other.m4a]]')).toBeNull();
        expect(replace('```\n![[a.m4a]]\n```\n![[a.m4a]]')).toEqual({ next: '```\n![[a.m4a]]\n```\nGONE', embed: '![[a.m4a]]' });
        expect(replace('~~~\n```\n![[a.m4a]]\n~~~')).toBeNull();
    });
});

describe('the setting', () => {
    it('starts at asking, and anything unknown asks', () => {
        expect(DEFAULT_SETTINGS.recordingCleanup).toBe('unset');
        for (const stored of [undefined, true, 'yes']) {
            const s: Record<string, unknown> = { recordingCleanup: stored };
            migrateOldSettings(s as never);
            expect(s.recordingCleanup).toBe('unset');
        }
    });
});
