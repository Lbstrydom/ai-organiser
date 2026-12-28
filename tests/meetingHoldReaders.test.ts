/** A note made during a meeting is left alone by every reader of the inbox until the person decides; off, nothing changes. Invented notes. */
import { describe, expect, it, vi } from 'vitest';
import { Platform } from 'obsidian';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { getTranslations } from '../src/i18n';
import { sweepPolicy, sweepRunPolicy } from '../src/services/inboxSweep/sweepCommit';
import { exclusionReason } from '../src/services/inboxSweep/sweepGuard';
import { answerText } from '../src/services/meetingPipeline/join/answerText';
import { heldForMeeting, readPlaceholders } from '../src/services/meetingPipeline/join/meetingHold';
import { readWaiting } from '../src/services/process/waitingSources';
import { createTFile } from './mocks/obsidian';
import { uuidEndingIn as ID } from './helpers/testUtils';

const DAY = '2026-12-23';
const at = (h: number, m = 0): number => new Date(2026, 11, 23, h, m).getTime();
vi.useFakeTimers({ toFake: ['Date'], now: at(13) });

interface N { fm?: Record<string, unknown>; embeds?: string[]; ctime?: number; text?: string }
const MEETING: N = { fm: { 'aio-meeting-id': ID(1), 'aio-note-type': 'meeting', 'aio-actions': 'pending', recorded: DAY }, embeds: [`${DAY} 11-02 Garden.m4a`], ctime: at(12) };
const NOTES: Record<string, N> = {
    'Inbox/Garden.md': MEETING,
    'Inbox/Untitled.md': { ctime: at(11, 5), embeds: ['Pasted image 20261223111500.png'], text: 'Ask about the hedge' },
    'Inbox/Shopping.md': { ctime: at(7), text: 'Milk' },
};

function plugin(notes: Record<string, N> = NOTES, over: Record<string, unknown> = {}) {
    const files = Object.entries(notes).map(([path, n]) => { const f = createTFile(path); f.stat = { ctime: n.ctime ?? 0, mtime: n.ctime ?? 0, size: 10 }; return f; });
    const byPath = (p: string) => files.find((f) => f.path === p) ?? null;
    const cache = (f: { path: string }) => ({ frontmatter: notes[f.path]?.fm, embeds: (notes[f.path]?.embeds ?? []).map((link) => ({ link })), headings: [] });
    return {
        t: getTranslations('en'),
        settings: { ...structuredClone(DEFAULT_SETTINGS), featureFlags: { 'plaud-import': true, 'inbox-sweep': true }, sweepInboxFolders: ['Inbox'], meetingDocuments: true, ...over },
        plaudImport: {
            checkStatus: () => ({ at: 1, newCount: 0, code: null, state: 'idle' }), subscribe: () => () => undefined, store: { get: () => ({ entries: {} }) },
            names: { isStarted: () => true, missing: () => [], stale: () => [], list: () => [] }, processing: { entries: () => [] },
        },
        app: {
            vault: { getMarkdownFiles: () => files, getFileByPath: byPath, getAbstractFileByPath: byPath, cachedRead: async (f: { path: string }) => notes[f.path].text ?? '', read: async (f: { path: string }) => notes[f.path].text ?? '' },
            metadataCache: { getFileCache: cache },
        },
    };
}
type P = ReturnType<typeof plugin>;
const held = (p: P): string[] => [...heldForMeeting(p as never)];
const reason = (p: P, path: string): string | null => exclusionReason(path, 'words', sweepRunPolicy(p as never));

describe('the hold', () => {
    it('covers the note made during the meeting, and no other', () => {
        const p = plugin();
        expect(held(p)).toEqual(['Inbox/Untitled.md']);
        expect(reason(p, 'Inbox/Untitled.md')).toBe('folder');
        expect(reason(p, 'Inbox/Shopping.md')).toBeNull();
        expect(reason(p, 'Inbox/Garden.md')).toBeNull();
    });
    it('holds a note the person marked before any recording is there', () => {
        expect(held(plugin({ 'Inbox/Later.md': { fm: { 'aio-for-meeting': true }, ctime: at(9) } }))).toEqual(['Inbox/Later.md']);
    });
    it('ends when the person says it belongs to no meeting', () => {
        expect(held(plugin({ ...NOTES, 'Inbox/Untitled.md': { ...NOTES['Inbox/Untitled.md'], fm: { 'aio-for-meeting': false } } }))).toEqual([]);
    });
    it('off, or without the feature: nothing is held and the sweep reads by the same rules as before', () => {
        for (const over of [{ meetingDocuments: false }, { featureFlags: { 'inbox-sweep': true } }]) {
            const p = plugin(NOTES, over);
            expect(held(p)).toEqual([]);
            expect(sweepRunPolicy(p as never)).toEqual(sweepPolicy(p as never));
        }
    });
    it('leaves a protected folder, a left-out one and another folder alone', () => {
        const elsewhere = { 'Inbox/Garden.md': MEETING, 'Areas/Untitled.md': NOTES['Inbox/Untitled.md'] };
        expect(held(plugin(elsewhere))).toEqual([]);
        expect(held(plugin(NOTES, { protectedFolders: ['Inbox'] }))).toEqual([]);
        expect(held(plugin(NOTES, { sweepExcludedFolders: ['Inbox'] }))).toEqual([]);
    });
});

describe('the waiting page', () => {
    const meetings = async (p: P) => (await readWaiting(p as never)).groups.find((g) => g.group === 'meetings')?.items ?? [];
    it('shows the note under its meeting, not as a second thing to do, and says which meeting', async () => {
        const rows = await meetings(plugin());
        expect(rows.map((r) => [r.sourceId, r.uncounted === true])).toEqual([[ID(1), false], ['note:Inbox/Untitled.md', true]]);
        expect(rows[1].detail).toContain('Garden');
        expect(rows[1].actions).toEqual(['join', 'notMeeting', 'open']);
    });
    it('neither shows nor holds a note the keep-out words cover', async () => {
        const p = plugin(NOTES, { sweepExcludedTerms: ['hedge'] });
        expect((await meetings(p)).map((r) => r.sourceId)).toEqual([ID(1)]);
        expect(readPlaceholders(p as never).suggested).toEqual([]);
    });
    it('on a phone the held note can be opened or let go, never joined', async () => {
        const was = Platform.isMobile;
        Platform.isMobile = true;
        try {
            // The recordings are handled on the desktop: a phone has no runtime for them
            const rows = await meetings({ ...plugin(), plaudImport: null } as never);
            const note = rows.find((r) => r.sourceId === 'note:Inbox/Untitled.md');
            expect(note?.actions).toEqual(['notMeeting', 'open']);
            expect(note?.detail).toContain('Garden');
        } finally { Platform.isMobile = was; }
    });
});

describe('the answer', () => {
    it('is one property; the rest of the note stays as it is', () => {
        const next = answerText('Ask about the hedge\n', false);
        expect(next.ok && next.value.endsWith('Ask about the hedge\n')).toBe(true);
        expect(next.ok && next.value).toMatch(/^---\naio-for-meeting: "?false"?\n---\n/);
    });
});
