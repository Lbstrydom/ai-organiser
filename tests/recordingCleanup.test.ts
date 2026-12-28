/**
 * The recording clean-up: a meeting's recording goes to the bin only when every condition holds. One case per condition, each keeping the
 * recording; the happy path; Undo; and what the person is asked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { binRecording, checkRecording, silencesIn, MAX_RECORDING_BYTES, type CleanupPorts, type KeepReason } from '../src/services/meetingPipeline/recordingCleanup/cleanup';
import { sha256Hex } from '../src/services/attachmentDuplicateService';
import { cleanAfterFiling, cleanAfterNaming } from '../src/ui/recordingCleanupFlow';
import { en } from '../src/i18n/en';
import type { JournalEntry } from '../src/services/meetingPipeline/processingJournal';

const said = vi.hoisted((): string[] => []);
vi.mock('../src/ui/components/doneNotice', () => ({ doneNotice: (text: string) => { said.push(text); } }));
const answers = vi.hoisted(() => ({ queue: [] as string[], asked: [] as string[], labels: [] as unknown[] }));
vi.mock('../src/ui/modals/ConfirmationModal', () => ({
    answerWithModal: vi.fn(async (_p: unknown, title: string, _b: string, labels: unknown) => { answers.asked.push(title); answers.labels.push(labels); return answers.queue.shift() ?? 'closed'; }),
}));

const AUDIO = 'Meetings audio/standup.m4a';
const NOTE = 'Projects/Alpha/Standup.md';
const BYTES = new Uint8Array([1, 2, 3, 4]);
const note = (extra = ''): string => `---\naio-meeting-id: m1\n${extra}---\n\n# Standup\n\n![[${AUDIO}]]\n\n## Summary\n\nDone.\n\nTranscript: [[t]]\n`;
const transcript = (ats: string[] = ['00:05', '04:00', '08:00', '09:30'], id = 'm1'): string =>
    `---\naio-transcript-of: ${id}\naio-transcript-op: op\n---\n\n${ats.map((a) => `[${a}] **Speaker 1:** words`).join('\n')}\n`;

interface World {
    ports: CleanupPorts;
    files: Map<string, Uint8Array>;
    notes: Map<string, string>;
    entry: JournalEntry;
    trash: ReturnType<typeof vi.fn>;
    set: Partial<{ entries: JournalEntry[]; notYetFiled: boolean; settled: boolean; duration: number | null; mayRemove: boolean; forGood: boolean; onlyNote: boolean; editFails: boolean; size: number }>;
}

async function world(): Promise<World> {
    const files = new Map<string, Uint8Array>([[AUDIO, BYTES]]);
    const notes = new Map([[NOTE, note()], ['t.md', transcript()]]);
    const entry = { plaudId: 'p1', meetingId: 'm1', kind: 'meeting', notePath: NOTE, audioPath: AUDIO, audioSha256: await sha256Hex(BYTES.slice().buffer), stage: 'written', transcriptPath: 't.md' } as JournalEntry;
    const set: World['set'] = {};
    const handle = {};
    const trash = vi.fn(async (p: string) => files.delete(p));
    const ports: CleanupPorts = {
        noteText: async (p) => notes.get(p) ?? null,
        readText: async (p) => notes.get(p) ?? null,
        entries: () => set.entries ?? [entry],
        notYetFiled: () => set.notYetFiled ?? false,
        speakersSettled: async () => set.settled ?? true,
        stat: (p) => (files.has(p) ? { size: set.size ?? BYTES.length, mtime: 1, handle } : null),
        readBytes: async (p) => files.get(p) ?? null,
        durationSec: async () => (set.duration === undefined ? 600 : set.duration),
        mayRemove: () => set.mayRemove ?? true,
        deletesForGood: () => set.forGood ?? false,
        onlyThisNoteUses: async () => set.onlyNote ?? true,
        replaceEmbed: (text, _n, audio, line) => (text.includes(`![[${audio}]]`) ? { next: text.replace(`![[${audio}]]`, line), embed: `![[${audio}]]` } : null),
        trash,
        editNote: async (p, baseline, next) => { if (set.editFails || notes.get(p) !== baseline) return false; notes.set(p, next); return true; },
        restore: async (p, bytes) => { if (files.has(p)) return false; files.set(p, bytes); return true; },
    };
    return { ports, files, notes, entry, trash, set };
}

let w: World;
beforeEach(async () => { w = await world(); answers.queue = []; answers.asked = []; answers.labels = []; said.length = 0; });

describe('binRecording', () => {
    it('bins the recording and takes its player out of the note; Undo puts both back', async () => {
        const r = await binRecording(w.ports, NOTE);
        expect(r.ok && r.value.kind).toBe('binned');
        expect(w.files.has(AUDIO)).toBe(false);
        expect(w.notes.get(NOTE)).not.toContain(AUDIO);
        expect(w.notes.get(NOTE)).not.toMatch(/bin|\n\n\n/);
        if (r.ok && r.value.kind === 'binned') expect(await r.value.undo()).toEqual({ file: true, line: true });
        expect(w.files.get(AUDIO)).toEqual(BYTES);
        expect(w.notes.get(NOTE)).toBe(note());
    });

    it('Undo finds the note where the filing Undo put it back', async () => {
        const r = await binRecording(w.ports, NOTE);
        const back = '0 Inbox/Standup.md';
        // The filing Undo may leave the note a little changed: the player still goes back, under the title
        w.notes.set(back, `${w.notes.get(NOTE)!}\nAdded since.\n`);
        w.notes.delete(NOTE);
        if (r.ok && r.value.kind === 'binned') expect(await r.value.undo(back)).toEqual({ file: true, line: true });
        expect(w.notes.get(back)).toContain(`![[${AUDIO}]]`);
        expect(w.notes.get(back)).toContain('Added since.');
    });

    it('bins the recording of a voice note in which two people speak', async () => {
        w.entry.kind = 'voice';
        w.notes.set('t.md', transcript().replace('[00:05] **Speaker 1:**', '[00:05] **Speaker 2:**'));
        const r = await binRecording(w.ports, NOTE);
        expect(r.ok && r.value.kind).toBe('binned');
    });

    const keeps: Array<[string, KeepReason, (x: World) => void]> = [
        ['the note is not a meeting', 'not-a-meeting', (x) => x.notes.set(NOTE, '# plain\n')],
        ['a transcript import', 'no-recording', (x) => { (x.entry as { source: unknown }).source = {}; }],
        ['a voice note with one speaker', 'no-recording', (x) => { x.entry.kind = 'voice'; }],
        ['an unfiled voice note with one speaker, without a word about filing', 'no-recording', (x) => { x.entry.kind = 'voice'; x.set.notYetFiled = true; }],
        ['the recording is gone', 'no-recording', (x) => x.files.delete(AUDIO)],
        ['the person chose to keep it', 'marked', (x) => x.notes.set(NOTE, note('aio-keep-recording: "true"\n'))],
        ['the meeting is not finished', 'not-finished', (x) => { x.entry.stage = 'generated'; }],
        ['the note is still in a waiting folder', 'not-filed', (x) => { x.set.notYetFiled = true; }],
        ['the note is set aside', 'not-filed', (x) => x.notes.set(NOTE, note('aio-later: 2027-01-01\n'))],
        ['the note has no embed line', 'no-embed', (x) => x.notes.set(NOTE, note().replace(`![[${AUDIO}]]`, ''))],
        ['the minutes were taken out of the note', 'no-summary', (x) => x.notes.set(NOTE, note().replace('## Summary', ''))],
        ['its sections are empty', 'no-summary', (x) => x.notes.set(NOTE, note().replace('Done.\n\nTranscript: [[t]]\n', '\n## Actions\n'))],
        ['a length that is no number', 'length-unknown', (x) => { x.set.duration = NaN; }],
        ['a protected folder', 'protected', (x) => { x.set.mayRemove = false; }],
        ['permanent delete is set', 'bin-off', (x) => { x.set.forGood = true; }],
        ['another meeting uses the file', 'in-use', (x) => { x.set.entries = [x.entry, { ...x.entry, plaudId: 'p2', meetingId: 'm2' }]; }],
        ['no transcript', 'no-transcript', (x) => x.notes.delete('t.md')],
        ['the transcript of another meeting', 'transcript-mismatch', (x) => x.notes.set('t.md', transcript(['00:05'], 'other'))],
        ['a speaker without a name', 'unnamed-speakers', (x) => { x.set.settled = false; }],
        ['too large to check', 'too-large', (x) => { x.set.size = MAX_RECORDING_BYTES + 1; }],
        ['not the file that was transcribed', 'other-file', (x) => x.files.set(AUDIO, new Uint8Array([9, 9]))],
        ['the length cannot be read', 'length-unknown', (x) => { x.set.duration = null; }],
        ['the transcript runs past the recording', 'transcript-mismatch', (x) => { x.set.duration = 300; }],
        ['something else refers to it', 'in-use', (x) => { x.set.onlyNote = false; }],
    ];
    it.each(keeps)('keeps it when %s', async (_name, why, arrange) => {
        arrange(w);
        const before = new Map(w.notes);
        expect(await binRecording(w.ports, NOTE)).toEqual({ ok: true, value: { kind: 'keep', why } });
        expect(w.trash).not.toHaveBeenCalled();
        expect(w.notes).toEqual(before);
    });

    it('keeps it when the file changes during the checks', async () => {
        let n = 0;
        w.ports.stat = () => ({ size: 4, mtime: n++, handle: w });
        expect(await binRecording(w.ports, NOTE)).toEqual({ ok: true, value: { kind: 'keep', why: 'changed' } });
        expect(w.trash).not.toHaveBeenCalled();
    });

    it('leaves the note alone when the trash fails', async () => {
        w.ports.trash = async () => false;
        expect(await binRecording(w.ports, NOTE)).toEqual({ ok: true, value: { kind: 'keep', why: 'trash-failed' } });
        expect(w.notes.get(NOTE)).toBe(note());
    });

    it('writes the file back when the note cannot be changed', async () => {
        w.set.editFails = true;
        expect(await binRecording(w.ports, NOTE)).toEqual({ ok: true, value: { kind: 'restored' } });
        expect(w.files.get(AUDIO)).toEqual(BYTES);
    });

    it('asks about a long silent end and bins only with a yes for exactly that', async () => {
        w.set.duration = 2400;
        const first = await binRecording(w.ports, NOTE);
        expect(first.ok && first.value.kind).toBe('ask');
        expect(w.trash).not.toHaveBeenCalled();
        const silences = first.ok && first.value.kind === 'ask' ? first.value.silences : [];
        expect((await binRecording(w.ports, NOTE, [{ ...silences[0], lengthSec: 1 }])).ok && w.trash.mock.calls.length).toBe(0);
        const done = await binRecording(w.ports, NOTE, silences);
        expect(done.ok && done.value.kind).toBe('binned');
    });
});

describe('cleanAfterNaming', () => {
    type P = Parameters<typeof cleanAfterNaming>[0];
    const plugin = { settings: { recordingCleanup: 'on' }, saveSettings: async () => {}, t: en } as unknown as P;

    it('bins the recording of a note that was filed before its speakers were named', async () => {
        await cleanAfterNaming(plugin, () => NOTE, w.ports);
        expect(w.notes.get(NOTE)).not.toContain(AUDIO);
        expect(said).toEqual([en.recordingCleanup.binned]);
    });

    it('leaves a note that still waits to be filed, and one that cannot be found', async () => {
        w.set.notYetFiled = true;
        await cleanAfterNaming(plugin, () => NOTE, w.ports);
        await cleanAfterNaming(plugin, () => null, w.ports);
        expect(w.notes.get(NOTE)).toContain(AUDIO);
    });
});

describe('silencesIn', () => {
    const lines = (...at: number[]) => at.map((a) => ({ at: a, text: 'x' }));
    it('finds a long start, hole or end and passes ordinary pauses', () => {
        expect(silencesIn(lines(10, 200, 400, 500), 600)).toEqual([]);
        expect(silencesIn(lines(400), 420).map((s) => [s.end, s.fromSec])).toEqual([[false, 0]]);
        expect(silencesIn(lines(10, 900), 920).map((s) => [s.end, s.fromSec])).toEqual([[false, 10]]);
        expect(silencesIn(lines(10, 300, 500), 2400).map((s) => [s.end, s.fromSec])).toEqual([[true, 500]]);
    });
});

describe('cleanAfterFiling', () => {
    const plugin = (setting: 'unset' | 'on' | 'off') => ({ settings: { recordingCleanup: setting }, saveSettings: vi.fn(async () => {}), t: en });
    type P = Parameters<typeof cleanAfterFiling>[0];
    const run = (p: ReturnType<typeof plugin>) => cleanAfterFiling(p as unknown as P, NOTE, w.ports);

    it('does nothing at all while off', async () => {
        const read = vi.spyOn(w.ports, 'noteText');
        expect(await run(plugin('off'))).toBeNull();
        expect(read).not.toHaveBeenCalled();
        expect(w.trash).not.toHaveBeenCalled();
    });

    it('asks once, and a yes switches it on', async () => {
        const p = plugin('unset');
        answers.queue = ['yes'];
        expect((await run(p))?.text).toBe(en.recordingCleanup.binned);
        expect(p.settings.recordingCleanup).toBe('on');
        expect(p.saveSettings).toHaveBeenCalled();
    });

    it('a no switches it off and keeps the recording', async () => {
        const p = plugin('unset');
        answers.queue = ['no'];
        expect((await run(p))?.text).toBe(en.recordingCleanup.keptNow);
        expect(p.settings.recordingCleanup).toBe('off');
        expect(w.files.has(AUDIO)).toBe(true);
    });

    it('closing the question keeps the recording and asks again another time', async () => {
        const p = plugin('unset');
        await run(p);
        expect(p.settings.recordingCleanup).toBe('unset');
        expect(w.trash).not.toHaveBeenCalled();
    });

    it('a silent end is its own question; closing it keeps the recording', async () => {
        w.set.duration = 2400;
        expect((await run(plugin('on')))?.text).toBe(en.recordingCleanup.keptNow);
        expect(answers.asked).toEqual([en.recordingCleanup.silentTitle]);
        expect(w.trash).not.toHaveBeenCalled();
    });

    it('on a silent end only "Bin it" bins; the highlighted "Keep it" keeps', async () => {
        w.set.duration = 2400;
        answers.queue = ['yes'];
        expect((await run(plugin('on')))?.text).toBe(en.recordingCleanup.keptNow);
        expect(w.trash).not.toHaveBeenCalled();
        answers.queue = ['no'];
        expect((await run(plugin('on')))?.text).toBe(en.recordingCleanup.binned);
    });

    it('says why it kept one, and says nothing where there is no recording to speak of', async () => {
        w.set.settled = false;
        expect((await run(plugin('on')))?.text).toBe('Recording kept: not every speaker is named.');
        w.notes.set(NOTE, '# plain\n');
        expect(await run(plugin('on'))).toBeNull();
    });
});

describe('the same conditions where they are checked twice, and what cannot be read', () => {
    it('keeps it when the note or the recording cannot be read', async () => {
        w.ports.readBytes = async () => null;
        expect(await checkRecording(w.ports, NOTE)).toEqual({ kind: 'keep', why: 'other-file' });
        w.ports.noteText = async () => null;
        expect(await checkRecording(w.ports, NOTE)).toEqual({ kind: 'keep', why: 'not-a-meeting' });
    });
    it('reads no byte of a recording it may not remove', async () => {
        const read = vi.spyOn(w.ports, 'readBytes');
        w.set.mayRemove = false;
        expect(await checkRecording(w.ports, NOTE)).toEqual({ kind: 'keep', why: 'protected' });
        w.set.mayRemove = true;
        w.set.forGood = true;
        expect(await checkRecording(w.ports, NOTE)).toEqual({ kind: 'keep', why: 'bin-off' });
        expect(read).not.toHaveBeenCalled();
    });
    it.each([['protected', 'mayRemove', false], ['bin-off', 'deletesForGood', true]] as const)('looks again before the trash: %s', async (why, port, later) => {
        let calls = 0;
        w.ports[port] = () => (calls++ === 0 ? !later : later);
        expect(await binRecording(w.ports, NOTE)).toEqual({ ok: true, value: { kind: 'keep', why } });
        expect(w.trash).not.toHaveBeenCalled();
    });
});

describe('"Keep the recording" on the note', () => {
    it('replaces whatever the property said before, and takes it off again', async () => {
        const { setKeepRecording } = await import('../src/services/meetingPipeline/recordingCleanup/keepMark');
        let text = '---\naio-keep-recording: false\n---\nBody\n';
        const file = { path: NOTE, extension: 'md' };
        vi.spyOn(await import('../src/services/filing/liveText'), 'readLive').mockImplementation(async () => text);
        vi.spyOn(await import('../src/services/noteEdit/applyNoteEdit'), 'applyNoteEdit').mockImplementation(async (_p, target) => {
            const r = target.kind === 'composite' ? target.recompute(text) : null;
            if (r?.ok) text = r.value.content;
            return { ok: true, value: undefined };
        });
        expect(await setKeepRecording({} as never, file as never, true)).toBe(true);
        expect(text).toContain('aio-keep-recording: "true"');
        expect(await setKeepRecording({} as never, file as never, false)).toBe(true);
        expect(text).not.toContain('aio-keep-recording');
        vi.restoreAllMocks();
    });
});

describe('the silent-end question and the keyboard', () => {
    it('asks for the focus on the button that keeps', async () => {
        w.set.duration = 2400;
        await cleanAfterFiling({ settings: { recordingCleanup: 'on' }, saveSettings: async () => {}, t: en } as unknown as Parameters<typeof cleanAfterFiling>[0], NOTE, w.ports);
        expect(answers.labels.at(-1)).toMatchObject({ confirm: en.recordingCleanup.silentNo, focusConfirm: true });
    });
});
