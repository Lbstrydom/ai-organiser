import { describe, it, expect } from 'vitest';
import { en } from '../src/i18n/en';
import type { NamesRow } from '../src/services/meetingPipeline/people/meetingNamesService';
import { buildSnapshot, collectMeetingNotes, meetingItems, moveToFiling, foldNotes, recordingItems, sliceRows, WAITING_PAGE_SIZE, type MeetingNote } from '../src/services/process/waitingModel';
import type { ProcessGroupResult, ProcessItem } from '../src/services/process/processProjection';
import { uuidEndingIn as ID } from './helpers/testUtils';

const t = en.process;
const note = (n: number, over: Partial<MeetingNote> = {}): MeetingNote => ({ path: `Inbox/m${n}.md`, meetingId: ID(n), recorded: `2026-12-${String(10 + (n % 9)).padStart(2, '0')}`, title: `Meeting ${n}`, actionsPending: true, ...over });
const names = (n: number, state: NamesRow['state'] = 'waiting'): NamesRow => ({ meetingId: ID(n), state, title: `Meeting ${n}`, recorded: '2026-12-10', notePath: `Inbox/m${n}.md`, here: true, basis: { answerIds: [], speakersSha256: '' } } as unknown as NamesRow);
const text = { states: en.meetingNames.states, actionsWaiting: t.meetingActionsWaiting, sharedId: t.meetingSharedId };
const item = (group: ProcessItem['group'], id: string): ProcessItem => ({ sourceId: id, group, title: id, actions: ['review'], route: { type: 'command', id: 'x' } });

describe('meetings: one row each, one main next step', () => {
    it('a meeting that waits for names, has undecided actions and sits in the inbox is listed once, with Name speakers first', () => {
        const rows = meetingItems({ notes: [note(1)], names: [names(1)], text });
        expect(rows).toHaveLength(1);
        expect(rows[0].actions[0]).toBe('name');
        expect(rows[0].route).toEqual({ type: 'names', meetingId: ID(1) });
        // The next step only: the review is said once the names are in
        expect(rows[0].detail).not.toContain(t.meetingActionsWaiting);
    });

    it('with no names to give, the main step is Review actions and opens the note\'s review', () => {
        const rows = meetingItems({ notes: [note(2)], names: [], text });
        expect(rows).toHaveLength(1);
        expect(rows[0].actions).toEqual(['reviewActions', 'open']);
        expect(rows[0].route).toEqual({ type: 'meeting-review', path: 'Inbox/m2.md' });
    });

    it('a meeting with decided actions and no names to give is not listed', () => {
        expect(meetingItems({ notes: [note(3, { actionsPending: false })], names: [], text })).toEqual([]);
    });

    it('a meeting known only to the names service is still listed; one without a transcript has no main button', () => {
        const rows = meetingItems({ notes: [], names: [names(4), names(5, 'no-transcript')], text });
        expect(rows.map((r) => r.actions[0])).toEqual(['name', 'open']);
        expect(rows.find((r) => r.sourceId === ID(5))?.actions).toEqual(['open']);
    });

    it('two notes with one id are two rows, each with Open only and the explanation', () => {
        const rows = meetingItems({ notes: [note(6), note(6, { path: 'Inbox/copy.md' })], names: [names(6)], text });
        expect(rows).toHaveLength(2);
        for (const r of rows) { expect(r.actions).toEqual(['open']); expect(r.detail).toContain(t.meetingSharedId); }
        expect(new Set(rows.map((r) => r.sourceId)).size).toBe(2);
    });

    it('newest first', () => {
        const rows = meetingItems({ notes: [note(1, { recorded: '2026-12-01' }), note(2, { recorded: '2026-12-09' })], names: [], text });
        expect(rows.map((r) => r.sourceId)).toEqual([ID(2), ID(1)]);
    });
});

describe('collecting meeting notes from the metadata cache only', () => {
    const fm = (id: string, extra: Record<string, unknown> = {}) => ({ 'aio-meeting-id': id, 'aio-note-type': 'meeting', ...extra });

    it('uses the strict identity test and the pending status; a malformed id or a plain note is not a meeting', () => {
        const files = [
            { path: 'a.md', basename: 'a', ctime: 1 }, { path: 'b.md', basename: 'b', ctime: 1 }, { path: 'c.md', basename: 'c', ctime: 1 }, { path: 'd.md', basename: 'd', ctime: 1 },
        ];
        const cache: Record<string, Record<string, unknown> | undefined> = {
            'a.md': fm(ID(1), { 'aio-actions': 'pending', recorded: '2026-12-02' }),
            'b.md': fm('not-an-id', { 'aio-actions': 'pending' }),
            'c.md': { 'aio-actions': 'pending' },
            'd.md': fm(ID(2), { 'aio-actions': 'reviewed' }),
        };
        const out = collectMeetingNotes(files, (f) => cache[f.path], () => false);
        expect(out.map((n) => [n.path, n.actionsPending])).toEqual([['a.md', true], ['d.md', false]]);
        expect(out[0].recorded).toBe('2026-12-02');
    });

    it('leaves out a note in a folder the review leaves out', () => {
        const files = [{ path: 'Private/a.md', basename: 'a', ctime: 1 }];
        expect(collectMeetingNotes(files, () => fm(ID(1), { 'aio-actions': 'pending' }), (p) => p.startsWith('Private/'))).toEqual([]);
    });

    it('large vault: 5,000 notes, one cache lookup each and no file read', () => {
        const files = Array.from({ length: 5000 }, (_, i) => ({ path: `n${i}.md`, basename: `n${i}`, ctime: 1 }));
        let lookups = 0;
        const out = collectMeetingNotes(files, (f) => { lookups++; return Number(f.path.slice(1, -3)) % 100 === 0 ? fm(ID(Number(f.path.slice(1, -3))), { 'aio-actions': 'pending' }) : undefined; }, () => false);
        expect(lookups).toBe(5000);
        expect(out).toHaveLength(50);
    });
});

describe('recordings', () => {
    it('one row for any number of new recordings, with Choose', () => {
        const rows = recordingItems({ newCount: 12, signedOut: false, text: { newRecordings: t.recordingsNew, signedOut: t.recordingsSignedOut } });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ title: 'Choose which to bring in', actions: ['choose'], route: { type: 'recordings' } });
        expect(recordingItems({ newCount: 1, signedOut: false, text: { newRecordings: t.recordingsNew, signedOut: t.recordingsSignedOut } })[0].title).toBe('Choose which to bring in');
    });

    it('signed out says so and opens the setup; nothing new is no row', () => {
        const rows = recordingItems({ newCount: 3, signedOut: true, text: { newRecordings: t.recordingsNew, signedOut: t.recordingsSignedOut } });
        expect(rows[0]).toMatchObject({ actions: ['setup'], route: { type: 'plaud-setup' } });
        expect(recordingItems({ newCount: 0, signedOut: false, text: { newRecordings: t.recordingsNew, signedOut: t.recordingsSignedOut } })).toEqual([]);
    });
});

describe('the snapshot: one count for the page and the status item', () => {
    const base = { processing: 0, reading: 0, signedOut: false };

    it('count = every row plus every new recording, and the parts add up to it', () => {
        const groups: ProcessGroupResult[] = [
            { group: 'recordings', items: recordingItems({ newCount: 3, signedOut: false, text: { newRecordings: t.recordingsNew, signedOut: t.recordingsSignedOut } }) },
            { group: 'meetings', items: [item('meetings', 'a'), item('meetings', 'b')] },
            { group: 'captures', items: [item('captures', 'c')] },
            { group: 'handbacks', items: [] },
        ];
        const s = buildSnapshot(1, groups, { ...base, newRecordings: 3 });
        expect(s.count).toBe(6);
        expect(Object.values(s.parts).reduce((a, b) => a + b, 0)).toBe(s.count);
        expect(s.parts).toMatchObject({ recordings: 3, meetings: 2, captures: 1 });
        expect(s.complete).toBe(true);
    });

    it('a failing group is carried as an error, the count covers the rest and the snapshot is incomplete', () => {
        const s = buildSnapshot(2, [{ group: 'meetings', items: [item('meetings', 'a')] }, { group: 'captures', items: [], error: 'unknown' }], { ...base, newRecordings: 0 });
        expect(s.count).toBe(1);
        expect(s.complete).toBe(false);
        expect(s.groups.find((g) => g.group === 'captures')?.error).toBe('unknown');
    });

    it('signed out counts no recordings', () => {
        const s = buildSnapshot(3, [{ group: 'recordings', items: recordingItems({ newCount: 4, signedOut: true, text: { newRecordings: t.recordingsNew, signedOut: t.recordingsSignedOut } }) }], { ...base, newRecordings: 4, signedOut: true });
        expect(s.count).toBe(0);
    });
});

describe('every row can be reached', () => {
    it('120 meetings are drawn 50 at a time, the last one included', () => {
        const rows = Array.from({ length: 120 }, (_, i) => item('meetings', `m${i}`));
        let shown = sliceRows(rows, WAITING_PAGE_SIZE);
        expect([shown.shown.length, shown.more]).toEqual([50, 70]);
        shown = sliceRows(rows, WAITING_PAGE_SIZE * 2);
        expect([shown.shown.length, shown.more]).toEqual([100, 20]);
        shown = sliceRows(rows, WAITING_PAGE_SIZE * 3);
        expect([shown.shown.length, shown.more, shown.shown.at(-1)?.sourceId]).toEqual([120, 0, 'm119']);
    });
});

describe('audit follow-ups', () => {
    it('names rows are filtered by the same folder guard as notes (a meeting the review would skip is not listed)', async () => {
        const { readWaiting } = await import('../src/services/process/waitingSources');
        const { DEFAULT_SETTINGS } = await import('../src/core/settings');
        const { getTranslations } = await import('../src/i18n');
        const plugin = {
            t: getTranslations('en'),
            settings: { ...DEFAULT_SETTINGS, featureFlags: { 'plaud-import': true }, plaudAutoCheck: true, meetingNamesFirst: true, protectedFolders: ['Private'] },
            plaudImport: { checkStatus: () => ({ newCount: 0, code: null }), names: { isStarted: () => true, missing: () => [], stale: () => [], list: () => [names(1), { ...names(2), notePath: 'Private/m2.md' }] }, processing: { entries: () => [] } },
            app: { vault: { getMarkdownFiles: () => [], getAbstractFileByPath: () => null }, metadataCache: { getFileCache: () => null } },
        };
        const r = await readWaiting(plugin as never);
        expect(r.groups.find((g) => g.group === 'meetings')?.items.map((i) => i.sourceId)).toEqual([ID(1)]);
    }, 20_000); // the first import of the sources is slow on a loaded machine

    it('1,000 notes sharing ids stay linear: buckets are built once', () => {
        const notes = Array.from({ length: 6000 }, (_, i) => note(i % 3, { path: `Inbox/${i}.md` }));
        const t0 = Date.now();
        expect(meetingItems({ notes, names: [], text })).toHaveLength(6000);
        expect(Date.now() - t0).toBeLessThan(2000);
    });
});

describe('meetings without names, and filing', () => {
    const missing = (n: number, over: Record<string, unknown> = {}) => ({ meetingId: ID(n), title: `2026-12-14 2026-12-14 09 -30 -4${n} (transcript)`, recorded: '2026-12-14', notePath: `P/m${n}.md`, count: 2, ...over });
    const text = { states: en.meetingNames.states, actionsWaiting: en.process.meetingActionsWaiting, sharedId: en.process.meetingSharedId, unnamed: en.meetingNames.missingLine, noNote: en.process.meetingNoNote };

    it('lists a filed meeting with unnamed speakers, with its title said once', () => {
        const [row] = meetingItems({ notes: [], names: [], missing: [missing(1)], text });
        expect(row).toMatchObject({ title: '2026-12-14 09 -30 -41', actions: ['name', 'open'], route: { type: 'names', meetingId: ID(1) } });
        expect(row.detail).toContain('2 speakers without a name');
    });

    it.each([
        ['deleted', ['makeNote', 'remove'], en.process.meetingNoteDeleted, 'T/t.md'],
        ['none', ['makeNote', 'remove'], en.process.meetingNoNote, 'T/t.md'],
        ['making', [], en.process.meetingNoteMaking, 'T/t.md'],
        ['elsewhere', ['remove'], en.process.meetingNoteElsewhere, 'T/t.md'],
        ['deleted', ['remove'], en.process.meetingNoTranscript, null],
    ] as const)('a meeting whose note is gone (%s): what can be done, said plainly, not counted', (make, actions, says, transcriptPath) => {
        const gone = new Map([[ID(2), { make, title: 'Budget', recorded: '2026-12-14', transcriptPath }]]);
        const [row] = meetingItems({ notes: [], names: [], gone, text: { ...text, noteDeleted: en.process.meetingNoteDeleted, noteElsewhere: en.process.meetingNoteElsewhere, noteMaking: en.process.meetingNoteMaking, noTranscript: en.process.meetingNoTranscript } });
        expect(row).toMatchObject({ actions, uncounted: true, ...(transcriptPath ? { transcript: transcriptPath } : {}) });
        expect(row.detail).toContain(says);
    });

    it('a finished note with speaker labels left offers to put the names in', () => {
        const stale = [{ meetingId: ID(3), title: 'Budget', recorded: '2026-12-14', notePath: 'P/m3.md' }];
        const [row] = meetingItems({ notes: [], names: [], stale, text: { ...text, labelsLeft: en.process.meetingLabelsLeft } });
        expect(row).toMatchObject({ actions: ['putNames', 'open'], route: { type: 'put-names', path: 'P/m3.md' }, detail: `2026-12-14 · ${en.process.meetingLabelsLeft}` });
    });

    it('a meeting that only needs filing is a note to file, listed once', () => {
        const file = { sourceId: 'a', group: 'meetings' as const, title: 'A', actions: ['file' as const], route: { type: 'file-note' as const, path: 'I/a.md' }, path: 'I/a.md' };
        const moved = moveToFiling([{ group: 'meetings', items: [file] }, { group: 'filing', items: [{ ...file, sourceId: 'file:I/a.md', group: 'filing' }] }]);
        expect(moved.map((g) => g.items.map((i) => i.sourceId))).toEqual([[], ['a']]);
    });
});

describe('a busy day on the page', () => {
    const row = (id: string, type: 'names' | 'file-note') => ({ sourceId: id, group: 'meetings' as const, title: id, actions: ['open' as const], route: type === 'names' ? { type, meetingId: id } : { type, path: `I/${id}.md` }, path: `I/${id}.md` });
    const note = (n: number) => ({ sourceId: `note:n${n}`, group: 'meetings' as const, title: `n${n}`, actions: ['join' as const], route: { type: 'join' as const, path: `I/n${n}.md`, meetingId: 'a' }, path: `I/n${n}.md`, uncounted: true });

    it('folds forty notes under their meeting, and takes them along to the notes to file', () => {
        const items = [row('a', 'file-note'), ...Array.from({ length: 40 }, (_, i) => note(i)), row('b', 'names')];
        const [meetings, filing] = moveToFiling([{ group: 'meetings', items }, { group: 'filing', items: [] }]);
        expect(meetings.items.map((i) => i.sourceId)).toEqual(['b']);
        const folded = foldNotes(filing.items);
        expect(folded.rows.map((i) => i.sourceId)).toEqual(['a']);
        expect(folded.under.get('a')).toHaveLength(40);
    });

    it('leaves a single note as a row of its own', () => {
        expect(foldNotes([row('a', 'names'), note(1)]).rows).toHaveLength(2);
    });
});
