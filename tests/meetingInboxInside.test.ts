/** A meeting inbox inside the inbox: one file there belongs to the meeting reader alone, and the folder list leaves it out. */
import { listedFolder } from '../src/services/filing/listedFolders';
import { describe, expect, it, vi } from 'vitest';
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import { PlaudRuntime } from '../src/services/plaudImport/plaudRuntime';
import { inInbox, isMeetingInboxFile } from '../src/core/inboxScope';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { captureLinkEligibilitySync } from '../src/services/captureInbox/captureEligibility';
import { scanInbox } from '../src/services/filing/inboxScan';
import { readCaptureConfig } from '../src/services/captureInbox/captureConfig';


const on = { ...DEFAULT_SETTINGS, sweepInboxFolders: ['0 Inbox'], meetingInboxEnabled: true, meetingInboxFolder: '0 Inbox/Recordings' };
const inside = '0 Inbox/Recordings/call.md';

describe('meeting inbox inside an inbox folder', () => {
    it('is not an inbox file for any other reader, and everything else still is', () => {
        expect(isMeetingInboxFile(on, inside)).toBe(true);
        expect(inInbox(on, inside)).toBe(false);
        expect(inInbox(on, '0 Inbox/note.md')).toBe(true);
        expect(inInbox(on, '0 Inbox/Recordings old/x.md')).toBe(true);
        expect(readCaptureConfig(on).leftAlone).toEqual(['0 Inbox/Recordings']);
    });

    it('changes nothing while the meeting inbox is off or stands outside the inbox', () => {
        for (const s of [{ ...on, meetingInboxEnabled: false }, { ...on, meetingInboxFolder: 'Meeting inbox' }]) {
            expect(isMeetingInboxFile(s, inside)).toBe(false);
            expect(inInbox(s, inside)).toBe(true);
            expect(readCaptureConfig(s).leftAlone).toBeUndefined();
        }
    });
});

describe('each reader of inbox files', () => {
    const other = '0 Inbox/note.md';

    it('notes to file leaves it alone', () => {
        const files = [inside, other].map((path) => ({ path, basename: 'n', ctime: 1, mtime: 1, frontmatter: undefined, hasHandoff: false }));
        const found = scanInbox(files as never, { inboxFolders: on.sweepInboxFolders, now: 1, filingOn: true, claimed: new Set(), excluded: (p: string) => isMeetingInboxFile(on, p) });
        expect(found.toFile.length).toBe(1);
    });

    it('the capture inbox does not offer it for a link', () => {
        const deps = { config: readCaptureConfig(on), policy: { excludedFolders: [], protectedFolders: [], excludedTags: [], excludedTerms: [] }, journal: { entries: {}, tombstones: {} } };
        expect(captureLinkEligibilitySync(inside, 'text', deps as never)).toEqual({ ok: false, error: 'plaud-note-not-in-inbox' });
        expect(captureLinkEligibilitySync(other, 'text', deps as never)).not.toEqual({ ok: false, error: 'plaud-note-not-in-inbox' });
    });
});

describe('the folder list', () => {
    it('leaves out the own, meeting inbox, brand, Later and chosen folders, not the AI keep-out ones', () => {
        const listed = listedFolder({ ...on, brandFolderPath: 'Brand', laterFolder: 'Later', filingLeftOutFolders: ['98 Plugins'], sweepExcludedFolders: ['Private'] });
        const folders = ['1 Projects', 'AI-Organiser/Config', '0 Inbox/Recordings', 'Brand/icons', 'Later', '98 Plugins', 'Private'];
        expect(folders.filter(listed)).toEqual(['1 Projects', 'Private']);
    });
});

describe('moving the meeting inbox folder', () => {
    it('carries the setting and the recorded paths, and leaves the switch as it was', async () => {
        const settings = { ...on };
        const journal = { entries: { a: { audioPath: '0 Inbox/Recordings/a.m4a' }, b: { audioPath: 'Elsewhere/b.m4a' } } };
        const save = vi.fn(async () => ({ ok: true }));
        const processing = { filesMoved: (o: string, n: string) => ProcessingRuntime.prototype.filesMoved.call({ store: { get: () => journal, save } } as never, o, n) };
        const self = { plugin: { settings, saveSettings: vi.fn(async () => {}) }, processing, inboxTouched: vi.fn() };
        await PlaudRuntime.prototype.folderMoved.call(self as never, '0 Inbox/Recordings', '0 Inbox/Calls');
        expect(settings.meetingInboxFolder).toBe('0 Inbox/Calls');
        expect(settings.meetingInboxEnabled).toBe(true);
        expect(journal.entries.a.audioPath).toBe('0 Inbox/Calls/a.m4a');
        expect(journal.entries.b.audioPath).toBe('Elsewhere/b.m4a');
    });
});
