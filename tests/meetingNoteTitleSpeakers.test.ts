/**
 * The meeting-note fixes from the live Plaud run of 2026-12-14: a generated title (heading and file name, crash-safe rename), named
 * speakers filed under their names, the transcript link, the picker's size warning for a claimed recording, and the no-speech code.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { err, ok, type Result } from '../src/core/result';
import { parseGlance, parseVoice, generateMeetingContent, type GenerateMeetingPorts } from '../src/services/meetingPipeline/generateMeetingContent';
import { buildMeetingGlancePrompt } from '../src/services/prompts/meetingGlancePrompts';
import { buildVoiceNotePrompt } from '../src/services/prompts/voiceNotePrompts';
import { cleanTitle, ownerHeading, renderActions, renderNoteBody, transcriptLinkLine, type MeetingContent } from '../src/services/meetingPipeline/meetingNoteFormat';
import { planWrite, replaceOwnedBlocks } from '../src/services/meetingPipeline/meetingNoteWriter';
import { isImporterName, renameAfterWrite as renameWith, renameTarget, settleRenameIntent, type RenamePorts } from '../src/services/meetingPipeline/meetingNoteRename';
import { decodeJournal, type JournalEntry } from '../src/services/meetingPipeline/processingJournal';
import { isNoteContent } from '../src/services/meetingPipeline/processingRuntime';
import { applySpeakerNames, nameSpeakersInLines, namedParticipants, transcriptPeople, type NamingPorts } from '../src/services/meetingPipeline/speakerLabels';
import { transcribeRecording, type TranscribePorts } from '../src/services/meetingPipeline/transcribeRecording';
import { GUIDANCE_CODES } from '../src/core/friendlyErrors';
import { en } from '../src/i18n/en';
import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';
import { PlaudService, type ImportHooks } from '../src/services/plaudImport/plaudService';
import { makeRig, OGG, REC_A, type Rig } from './helpers/plaudFakes';
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const NOTE = '0 Inbox/2026-12-14 Recording 09-30.md';
const TRANSCRIPT = 'AI-Organiser/Plaud transcripts/2026-12-14 Recording 09-30 (transcript).md';
const entry = (over: Partial<JournalEntry> = {}): JournalEntry => ({
    plaudId: 'p1', meetingId: ID, kind: 'meeting', kindSource: 'guessed', notePath: NOTE, audioPath: 'rec/a.ogg', audioSha256: 'x', stage: 'written',
    attempts: 0, at: '2026-12-14T10:00:00.000Z', writeId: 'w1', transcriptPath: TRANSCRIPT, ...over,
});
const imported = `---\nsource: plaud\naio-meeting-id: ${ID}\naio-note-type: meeting\n---\n\n# Recording 09:30\n\n![[rec/a.ogg]]\n`;
const content: MeetingContent = {
    kind: 'meeting', title: 'Budget review with finance', glance: { purpose: 'Plan', keyFacts: [], options: [], nextSteps: [] },
    actions: [{ text: 'Send the deck', owner: 'Kenneth (Speaker 6)' }, { text: 'Book the room', owner: 'Louis (Speaker 1)' }, { text: 'Chase it', owner: 'Speaker 3' }],
    minutes: '## Minutes\n- text',
};
const opts = { writeId: 'w1', myNames: ['Louis'], transcriptPath: TRANSCRIPT, importedHeadings: ['Recording 09:30', '2026-12-14 09:30:49'], newId: (() => { let n = 0; return () => `id${(n++).toString(36).padStart(4, '0')}`; })() };

describe('generated title', () => {
    it('both prompts ask for a short title without a date', () => {
        expect(buildMeetingGlancePrompt('[00:01] x', 'English')).toMatch(/"title": a short title.*3 to 8 words.*No date/);
        expect(buildVoiceNotePrompt('[00:01] x', 'English')).toMatch(/"title": a short title.*3 to 8 words.*No date/);
    });
    it('the parser keeps a clean title and degrades a bad one to none', () => {
        const lines: TranscriptLine[] = [{ at: 1, text: 'hi' }];
        expect(parseGlance('{"title":"Budget review with finance","key_facts":[]}', lines)?.title).toBe('Budget review with finance');
        expect(parseGlance('{"key_facts":[]}', lines)?.title).toBeUndefined();
        expect(parseGlance('{"title":42,"key_facts":[]}', lines)?.title).toBeUndefined();
        expect(parseVoice('{"title":"2026-12-14 Ideas for the garden.","summary":"s"}')?.title).toBe('Ideas for the garden');
    });
    it('cleanTitle strips markup, a leading date and time, and refuses what is not a title', () => {
        expect(cleanTitle('[[Kickoff]] `x` <b>plan</b> #tag', 80)).toBe('Kickoff x b plan b tag');
        expect(cleanTitle('2026-12-14 09:30 - Team sync', 80)).toBe('Team sync');
        expect(cleanTitle('12/14/2026: Team sync', 80)).toBe('Team sync');
        expect(cleanTitle('', 80)).toBeUndefined();
        expect(cleanTitle('2026-12-14 09:30:49', 80)).toBeUndefined();
        expect(cleanTitle('one two three four five six seven eight nine ten eleven twelve thirteen', 80)).toBeUndefined();
        expect(cleanTitle('a'.repeat(200), 80)?.length).toBe(80);
    });
    it('generateMeetingContent carries the title into the content', async () => {
        const ports: GenerateMeetingPorts = {
            callLlm: async () => ok({ text: '{"title":"Budget review","key_facts":[],"options":[],"next_steps":[]}', truncated: false }),
            minutes: async () => ok({ actions: [], markdown: 'm' }),
            spokenTasks: () => [], language: 'English', inputBudgetChars: 10_000, log: () => undefined,
        };
        const made = await generateMeetingContent([{ at: 1, text: 'hi' }], ports, new AbortController().signal);
        expect(made.ok && made.value.title).toBe('Budget review');
    });
    it('a stored sidecar from before titles is still accepted; a non-string title is not', () => {
        const old = { kind: 'meeting', glance: { keyFacts: [], options: [], nextSteps: [] }, actions: [], minutes: 'm' };
        expect(isNoteContent(old)).toBe(true);
        expect(isNoteContent({ ...old, title: 'T' })).toBe(true);
        expect(isNoteContent({ ...old, title: 7 })).toBe(false);
        expect(isNoteContent({ kind: 'voice', summary: 's', ideas: [], actions: [] })).toBe(true);
    });
});

describe('the write: heading and transcript link', () => {
    it('an untouched import gets the title as its heading and a transcript link under the embed', () => {
        const plan = planWrite(imported, { meetingId: ID, kind: 'meeting' }, content, opts);
        if (plan.kind !== 'write') throw new Error(plan.kind);
        expect(plan.text).toContain('\n# Budget review with finance\n');
        expect(plan.text).not.toContain('# Recording 09:30');
        const embed = plan.text.indexOf('![[rec/a.ogg]]');
        const link = plan.text.indexOf('Transcript: [[AI-Organiser/Plaud transcripts/2026-12-14 Recording 09-30 (transcript)|Full transcript]]');
        expect(embed).toBeGreaterThan(0);
        expect(link).toBeGreaterThan(embed);
        expect(link).toBeLessThan(plan.text.indexOf('aio:meeting-glance'));
    });
    it('without a title the heading stays; an edited note keeps its heading', () => {
        const noTitle = planWrite(imported, { meetingId: ID, kind: 'meeting' }, { ...content, title: undefined }, opts);
        expect(noTitle.kind === 'write' && noTitle.text.includes('# Recording 09:30')).toBe(true);
        const edited = planWrite(`${imported}\nMy own notes.\n`, { meetingId: ID, kind: 'meeting' }, content, opts);
        expect(edited.kind === 'write' && edited.text.includes('# Recording 09:30') && !edited.text.includes('# Budget review')).toBe(true);
    });
    it('a heading the person retyped stays, and an unknown imported heading is never replaced', () => {
        const retyped = planWrite(imported.replace('# Recording 09:30', '# Kenneth one-to-one'), { meetingId: ID, kind: 'meeting' }, content, opts);
        expect(retyped.kind === 'write' && retyped.text.includes('# Kenneth one-to-one') && !retyped.text.includes('# Budget review')).toBe(true);
        const legacy = `---\nsource: plaud\naio-meeting-id: ${ID}\naio-note-type: meeting\n---\n\n# 2026-12-14 09:30:49\n\n![[rec/a.ogg]]\n`;
        const old = planWrite(legacy, { meetingId: ID, kind: 'meeting' }, content, opts);
        expect(old.kind === 'write' && old.text.includes('\n# Budget review with finance\n')).toBe(true);
        const unknown = planWrite(imported, { meetingId: ID, kind: 'meeting' }, content, { ...opts, importedHeadings: undefined });
        expect(unknown.kind === 'write' && unknown.text.includes('# Recording 09:30')).toBe(true);
    });
    it('Regenerate keeps the link line and the heading (only owned blocks change)', () => {
        const first = planWrite(imported, { meetingId: ID, kind: 'meeting' }, content, opts);
        if (first.kind !== 'write') throw new Error('plan');
        const fresh = renderNoteBody({ ...content, title: 'Something else', glance: { ...content.glance, purpose: 'NEW' } }, { ...opts, writeId: 'w2' });
        const out = replaceOwnedBlocks(first.text, fresh) ?? '';
        expect(out).toContain('NEW');
        expect(out.match(/Transcript: \[\[/g)).toHaveLength(1);
        expect(out).toContain('# Budget review with finance');
    });
    it('a path that cannot be written as a link gives no line; no transcript gives no line', () => {
        expect(transcriptLinkLine('a]b.md')).toBe('');
        expect(transcriptLinkLine('a|b.md')).toBe('');
        expect(transcriptLinkLine(undefined)).toBe('');
        expect(renderNoteBody(content, { ...opts, transcriptPath: undefined })).not.toContain('Transcript:');
    });
});

class RenameWorld implements RenamePorts {
    files = new Map<string, string>();
    unreadable = new Set<string>();
    ledgerThrows = false;
    saved: JournalEntry[] = [];
    moved: Array<[string, string, string]> = [];
    renameFails: string | null = null;
    saveFailsAt = -1;
    allowed = (_p: string): boolean => true;
    async exists(path: string): Promise<boolean> { return this.files.has(path); }
    async readText(path: string): Promise<Result<string | null>> { return this.unreadable.has(path) ? err('plaud-note-unreadable') : ok(this.files.get(path) ?? null); }
    pathAllowed(path: string): boolean { return this.allowed(path); }
    async rename(from: string, to: string): Promise<Result<void>> {
        if (this.renameFails) return err(this.renameFails);
        const t = this.files.get(from);
        if (t === undefined || this.files.has(to)) return err('exists');
        this.files.delete(from);
        this.files.set(to, t);
        return ok(undefined);
    }
    async saveEntry(e: JournalEntry): Promise<Result<void>> {
        if (this.saved.length === this.saveFailsAt) { this.saveFailsAt = -1; return err('plaud-process-journal-unsaved'); }
        this.saved.push(e);
        return ok(undefined);
    }
    async notePathMoved(id: string, from: string, to: string): Promise<void> { if (this.ledgerThrows) throw new Error('ledger'); this.moved.push([id, from, to]); }
    log(): void { /* quiet */ }
}

const IMPORTED = { recorded: '2026-12-14', title: '2026-12-14 09:30:49', plaudId: 'f_s_abcdef123456' };
const renameAfterWrite = (e: JournalEntry, t: string | undefined, id: string, p: RenamePorts) => renameWith(e, t, id, p, IMPORTED);

const writtenNote = (): string => {
    const plan = planWrite(imported, { meetingId: ID, kind: 'meeting' }, content, opts);
    if (plan.kind !== 'write') throw new Error('plan');
    return plan.text;
};

describe('rename to the generated title', () => {
    let w: RenameWorld;
    beforeEach(() => { w = new RenameWorld(); w.files.set(NOTE, writtenNote()); });

    it('names the target from the date and the title, unique within the folder', async () => {
        const taken = async (p: string) => w.files.has(p);
        expect(await renameTarget(NOTE, 'Budget: review', taken)).toBe('0 Inbox/2026-12-14 Budget - review.md');
        w.files.set('0 Inbox/2026-12-14 Budget - review.md', 'x');
        expect(await renameTarget(NOTE, 'Budget: review', taken)).toBe('0 Inbox/2026-12-14 Budget - review (2).md');
        expect(await renameTarget('0 Inbox/My own name.md', 'Budget', taken)).toBeNull();
        expect(await renameTarget('0 Inbox/2026-12-14 Budget.md', 'Budget', taken)).toBeNull();
    });
    it('renames the note this write produced, records the intent first, and moves the import record', async () => {
        const out = await renameAfterWrite(entry(), content.title, 'w1', w);
        const to = '0 Inbox/2026-12-14 Budget review with finance.md';
        expect(out.notePath).toBe(to);
        expect(out.renameIntent).toBeUndefined();
        expect(w.files.has(to)).toBe(true);
        expect(w.files.has(NOTE)).toBe(false);
        expect(w.saved[0].renameIntent).toEqual({ from: NOTE, to });
        expect(w.saved[1]).toMatchObject({ notePath: to });
        expect(w.moved).toEqual([['p1', NOTE, to]]);
        // The transcript link is a vault path: renaming the note does not touch it.
        expect(w.files.get(to)).toContain(`[[${TRANSCRIPT.replace(/\.md$/, '')}|Full transcript]]`);
    });
    it('leaves the name alone: no title, another write, another meeting, a name the person chose, a protected target', async () => {
        expect((await renameAfterWrite(entry(), undefined, 'w1', w)).notePath).toBe(NOTE);
        expect((await renameAfterWrite(entry(), content.title, 'w-other', w)).notePath).toBe(NOTE);
        expect((await renameAfterWrite(entry({ meetingId: '00000000-0000-4000-8000-000000000000' }), content.title, 'w1', w)).notePath).toBe(NOTE);
        w.files.set('0 Inbox/Kenneth sync.md', writtenNote());
        expect((await renameAfterWrite(entry({ notePath: '0 Inbox/Kenneth sync.md' }), content.title, 'w1', w)).notePath).toBe('0 Inbox/Kenneth sync.md');
        w.allowed = () => false;
        expect((await renameAfterWrite(entry(), content.title, 'w1', w)).notePath).toBe(NOTE);
        expect(w.saved).toEqual([]);
    });
    it('renames only a note that still carries the importer\'s exact name, and never without the import record', async () => {
        expect(isImporterName(NOTE, IMPORTED)).toBe(true);
        expect(isImporterName('0 Inbox/2026-12-14 Recording 09-30 (2).md', IMPORTED)).toBe(true);
        expect(isImporterName('0 Inbox/2026-12-14 Recording 09-30 123456.md', IMPORTED)).toBe(true);
        // A note imported before 2026-12-14 carries the old rendering of a bare timestamp, and is still the importer's.
        expect(isImporterName('0 Inbox/2026-12-14 2026-12-14 09 -30 -49.md', IMPORTED)).toBe(true);
        expect(isImporterName('0 Inbox/2026-12-14 Client-approved minutes.md', IMPORTED)).toBe(false);
        expect(isImporterName('0 Inbox/2026-12-14 Recording 09-30 Final1.md', IMPORTED)).toBe(false);
        const chosen = '0 Inbox/2026-12-14 Client-approved minutes.md';
        w.files.set(chosen, writtenNote());
        expect((await renameAfterWrite(entry({ notePath: chosen }), content.title, 'w1', w)).notePath).toBe(chosen);
        expect((await renameWith(entry(), content.title, 'w1', w, undefined)).notePath).toBe(NOTE);
        expect(w.saved).toEqual([]);
    });
    it('fails open: a failed rename keeps the written note and clears the intent', async () => {
        w.renameFails = 'plaud-import-failed';
        const out = await renameAfterWrite(entry(), content.title, 'w1', w);
        expect(out.notePath).toBe(NOTE);
        expect(out.renameIntent).toBeUndefined();
        expect(w.files.get(NOTE)).toContain('# Budget review with finance');
        expect(w.saved.at(-1)?.renameIntent).toBeUndefined();
    });
    it('an intent that cannot be saved means no rename at all', async () => {
        w.saveFailsAt = 0;
        const out = await renameAfterWrite(entry(), content.title, 'w1', w);
        expect(out).toEqual(entry());
        expect(w.files.has(NOTE)).toBe(true);
    });
    it('a done record that cannot be saved after the file moved gives the new location, with the intent kept for the next start', async () => {
        const to = '0 Inbox/2026-12-14 Budget review with finance.md';
        for (const how of ['error', 'throw'] as const) {
            w = new RenameWorld();
            w.files.set(NOTE, writtenNote());
            const save = w.saveEntry.bind(w);
            w.saveEntry = async (e: JournalEntry) => {
                if (e.renameIntent === undefined && e.notePath === to) { if (how === 'throw') throw new Error('disk'); return err('plaud-process-journal-unsaved'); }
                return save(e);
            };
            const out = await renameAfterWrite(entry(), content.title, 'w1', w);
            expect(w.files.has(to)).toBe(true);
            expect(out.notePath).toBe(to);
            expect(out.renameIntent).toEqual({ from: NOTE, to });
        }
    });
    it('a rename port that throws after the intent was saved keeps the saved intent, never the bare entry', async () => {
        w.rename = async () => { throw new Error('vault'); };
        const out = await renameAfterWrite(entry(), content.title, 'w1', w);
        expect(out.renameIntent).toEqual({ from: NOTE, to: '0 Inbox/2026-12-14 Budget review with finance.md' });
    });
    it('a crash after the rename is settled from the vault on the next start', async () => {
        const to = '0 Inbox/2026-12-14 Budget review with finance.md';
        w.files.set(to, w.files.get(NOTE) ?? '');
        w.files.delete(NOTE);
        const settled = await settleRenameIntent(entry({ renameIntent: { from: NOTE, to } }), w);
        expect(settled).toMatchObject({ notePath: to });
        expect(settled?.renameIntent).toBeUndefined();
        expect(w.moved).toEqual([['p1', NOTE, to]]);
    });
    it('a failing import-record update never undoes a committed rename', async () => {
        w.ledgerThrows = true;
        const out = await renameAfterWrite(entry(), content.title, 'w1', w);
        expect(out.notePath).toBe('0 Inbox/2026-12-14 Budget review with finance.md');
    });
    it('an undecided vault keeps the intent: a read that fails, or both paths holding the meeting', async () => {
        const to = '0 Inbox/2026-12-14 Budget review with finance.md';
        const pending = entry({ renameIntent: { from: NOTE, to } });
        w.unreadable.add(to);
        expect(await settleRenameIntent(pending, w)).toBe(pending);
        w.unreadable.clear();
        w.files.set(to, w.files.get(NOTE) ?? '');
        expect(await settleRenameIntent(pending, w)).toBe(pending);
        expect(w.saved).toEqual([]);
        // The person reused the old path for a note of their own: the meeting is at the target, so the rename finished.
        w.files.set(NOTE, '# my own note');
        expect(await settleRenameIntent(pending, w)).toMatchObject({ notePath: to });
    });
    it('a crash before the rename keeps the old path', async () => {
        const settled = await settleRenameIntent(entry({ renameIntent: { from: NOTE, to: '0 Inbox/2026-12-14 X.md' } }), w);
        expect(settled).toMatchObject({ notePath: NOTE });
        expect(settled?.renameIntent).toBeUndefined();
        expect(w.moved).toEqual([]);
        expect(await settleRenameIntent(entry(), w)).toBeNull();
    });
    it('the journal decodes a rename intent and refuses a malformed one', () => {
        const raw = (r: unknown) => ({ v: 1, entries: { p1: { ...entry(), renameIntent: r } } });
        expect(decodeJournal(raw({ from: 'a.md', to: 'b.md' }))).toMatchObject({ status: 'ok' });
        expect(decodeJournal(raw({ from: 'a.md' })).status).toBe('corrupt');
    });
});

describe('speaker names', () => {
    const lines: TranscriptLine[] = [
        { at: 1, speaker: 'Speaker 1', text: 'Hi, I am Louis.' }, { at: 5, speaker: 'Speaker 6', text: "I'm Kenneth." }, { at: 9, speaker: 'Speaker 3', text: 'ok' }, { at: 12, text: 'no label' },
    ];
    it('names the labels the suggestions cover and keeps the label in brackets', () => {
        const named = applySpeakerNames(lines, [{ label: 'Speaker 1', name: 'Louis' }, { label: 'Speaker 6', name: 'Ken:ne*th' }]);
        expect(named.map((l) => l.speaker)).toEqual(['Louis (Speaker 1)', 'Kenneth (Speaker 6)', 'Speaker 3', undefined]);
        expect(applySpeakerNames(lines, [])).toEqual(lines);
    });
    it('the named speakers become the minutes participants', () => {
        const named = applySpeakerNames(lines, [{ label: 'Speaker 1', name: 'Louis' }, { label: 'Speaker 6', name: 'Kenneth' }]);
        expect(namedParticipants(named)).toBe('Louis\nKenneth');
        expect(namedParticipants(lines)).toBe('');
    });
    it('speakers that are already people (a Teams transcript) are the participants and are never sent to be named', async () => {
        const teams: TranscriptLine[] = [{ at: 1, speaker: 'Alice Jones', text: 'Hi.' }, { at: 4, speaker: 'van der Berg, Jan', text: 'Hallo.' }, { at: 6, speaker: 'Alice Jones', text: 'Bye.' }];
        expect(namedParticipants(teams)).toBe('Alice Jones\nvan der Berg, Jan');
        expect(namedParticipants([...lines, ...teams])).toBe('Alice Jones\nvan der Berg, Jan');
        const p = ports();
        expect(await nameSpeakersInLines(teams, p)).toBe(teams);
        expect(p.calls).toBe(0);
        // A mixed transcript: only the Speaker N labels may be renamed, whatever the suggester returns.
        const mixed: TranscriptLine[] = [{ at: 1, speaker: 'Alice Jones', text: 'Hi.' }, { at: 4, speaker: 'Speaker 6', text: "I'm Kenneth." }];
        const out = await nameSpeakersInLines(mixed, ports({ suggest: async () => ok([{ label: 'Alice Jones', name: 'Bob' }, { label: 'Speaker 6', name: 'Kenneth' }]) }));
        expect(out.map((l) => l.speaker)).toEqual(['Alice Jones', 'Kenneth (Speaker 6)']);
    });
    it('the people an imported transcript names are remembered; labels, addresses and dial-ins are not', () => {
        expect(transcriptPeople(['Alice Jones', 'Speaker 2', 'jane.doe@contoso.com', '+44 20 7946 0000', 'van der Berg, Jan'])).toEqual(['Alice Jones', 'van der Berg, Jan']);
    });
    it('a named label files under the name; my names map to my section; a bare label stays unassigned', () => {
        expect(ownerHeading('Kenneth (Speaker 6)', ['Louis'])).toBe('Kenneth');
        expect(ownerHeading('Louis (Speaker 1)', ['Louis'])).toBe('Louis');
        expect(ownerHeading('louis strydom', ['Louis'])).toBe('Louis');
        expect(ownerHeading('Speaker 3', ['Louis'])).toBe('Unassigned');
        const md = renderActions(content.actions, { ...opts, grouped: true });
        expect(md).toMatch(/### Louis\n- \[ \] Book the room/);
        expect(md).toMatch(/### Kenneth\n- \[ \] Send the deck/);
        expect(md).toMatch(/### Unassigned\n- \[ \] Chase it/);
    });
    const ports = (over: Partial<NamingPorts> = {}): NamingPorts & { calls: number } => {
        const p = {
            calls: 0,
            enabled: () => true,
            egressAllowed: async () => ok(undefined) as Result<void>,
            suggest: async () => { p.calls++; return ok([{ label: 'Speaker 6', name: 'Kenneth' }]); },
            aborted: () => false,
            log: () => undefined,
            ...over,
        };
        return p;
    };
    it('the pipeline names speakers through the grounded suggester', async () => {
        const p = ports();
        const named = await nameSpeakersInLines(lines, p);
        expect(p.calls).toBe(1);
        expect(named[1].speaker).toBe('Kenneth (Speaker 6)');
    });
    it('sends nothing while its setting is off, without consent, with one speaker, or once cancelled', async () => {
        for (const over of [{ enabled: () => false }, { egressAllowed: async () => err('plaud-process-consent-stale') as Result<void> }, { aborted: () => true }]) {
            const p = ports(over);
            expect(await nameSpeakersInLines(lines, p)).toBe(lines);
            expect(p.calls).toBe(0);
        }
        const p = ports();
        const one = lines.map((l) => ({ ...l, speaker: l.speaker ? 'Speaker 1' : undefined }));
        expect(await nameSpeakersInLines(one, p)).toBe(one);
        expect(p.calls).toBe(0);
    });
    it('fails open on a suggester error or throw', async () => {
        expect(await nameSpeakersInLines(lines, ports({ suggest: async () => err('unparseable-response') }))).toBe(lines);
        expect(await nameSpeakersInLines(lines, ports({ suggest: async () => { throw new Error('boom'); } }))).toBe(lines);
    });
    it('has its own pipeline setting, on by default and kept through migration', () => {
        expect(DEFAULT_SETTINGS.meetingNameSpeakers).toBe(true);
        const o = { meetingNameSpeakers: 'yes' } as unknown as Parameters<typeof migrateOldSettings>[0];
        migrateOldSettings(o);
        expect((o as unknown as { meetingNameSpeakers: boolean }).meetingNameSpeakers).toBe(true);
        const off = { meetingNameSpeakers: false } as unknown as Parameters<typeof migrateOldSettings>[0];
        migrateOldSettings(off);
        expect((off as unknown as { meetingNameSpeakers: boolean }).meetingNameSpeakers).toBe(false);
    });
});

describe('a recording with no speech', () => {
    it('has its own guidance code with a two-sentence message', () => {
        expect(GUIDANCE_CODES).toContain('plaud-process-no-speech');
        expect(en.guidance['plaud-process-no-speech'].message).toMatch(/no speech/);
    });
    it('a transcription that comes back empty is no-speech, not a provider failure', async () => {
        const saved: JournalEntry[] = [];
        const p: TranscribePorts = {
            notePathAllowed: () => true, readAudio: async () => ok(new Uint8Array([1])), sha256: async () => 'x', hasDiarizer: async () => true, canChunk: () => true,
            transcribe: async () => ok({ lines: [{ at: 0, text: '  ' }] }), egressAllowed: async () => ok(undefined), uuid: () => 'u',
            transcriptPath: async () => ok('t.md'), createTranscript: async () => ok(undefined), readTranscript: async () => ok(null),
            saveEntry: async (e) => { saved.push(e); return ok(undefined); }, now: () => new Date(0),
        };
        const r = await transcribeRecording(entry({ stage: 'queued', transcriptPath: undefined }), p, new AbortController().signal);
        expect(r).toEqual({ ok: false, error: 'plaud-process-no-speech' });
        const none = await transcribeRecording(entry({ stage: 'queued', transcriptPath: undefined }), { ...p, transcribe: async () => ok({ lines: [] }) }, new AbortController().signal);
        expect(none).toEqual({ ok: false, error: 'plaud-process-no-speech' });
    });
});

describe('the picker size warning', () => {
    let rig: Rig;
    beforeEach(() => {
        rig = makeRig();
        rig.settings.importAs = 'audio';
        rig.cli.recordings = [REC_A];
        rig.settings.captureLimit = 50;
        rig.audio.next = OGG(100);
    });
    it('is not shown for a recording the meeting pipeline claimed', async () => {
        const hooks: ImportHooks = { onImporting: async () => ok({ meetingId: ID }), onImported: async () => undefined, onImportAbandoned: async () => undefined };
        rig.env.processingReady = () => true;
        rig.env.hooks = () => hooks;
        const svc = new PlaudService(rig.env);
        const r = await svc.importMany([REC_A], { kinds: { [REC_A.id]: { kind: 'meeting', source: 'guessed' } } });
        expect(r.ok && r.value.items[0]).toMatchObject({ status: 'imported' });
        expect(r.ok && r.value.items[0].notice).toBeUndefined();
    });
    it('is still shown when the capture inbox will transcribe it', async () => {
        const svc = new PlaudService(rig.env);
        const r = await svc.importMany([REC_A]);
        expect(r.ok && r.value.items[0].notice).toBe('plaud-audio-over-capture-limit');
    });
});

describe('the import record follows a renamed note', () => {
    it('moves only an imported entry that still names the old path', async () => {
        const rig = makeRig();
        rig.settings.importAs = 'audio';
        rig.cli.recordings = [REC_A];
        const svc = new PlaudService(rig.env);
        const r = await svc.importMany([REC_A]);
        const path = r.ok ? r.value.items[0].path ?? '' : '';
        expect((await svc.moveNotePath(REC_A.id, 'elsewhere.md', 'x.md')).ok).toBe(true);
        expect(rig.store.ledger.entries[REC_A.id]).toMatchObject({ path });
        expect((await svc.moveNotePath(REC_A.id, path, '0 Inbox/2026-12-04 Titled.md')).ok).toBe(true);
        expect(rig.store.ledger.entries[REC_A.id]).toMatchObject({ path: '0 Inbox/2026-12-04 Titled.md' });
    });
});

describe('the pipeline\'s own rename and the rename listener (filing) run together', () => {
    it('leave the journal and the import record right, with no lost write', async () => {
        const w = new RenameWorld();
        w.files.set(NOTE, writtenNote());
        const journal: { v: number; entries: Record<string, Record<string, unknown>> } = { v: 1, entries: { p1: entry() as unknown as Record<string, unknown> } };
        const ledger = { entries: { p1: { state: 'imported', path: NOTE } } as Record<string, { state: string; path: string }> };
        const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
        const store = { get: () => journal, save: async () => { await tick(); return ok(undefined); } };
        const listeners: Array<Promise<void>> = [];
        const proto = ProcessingRuntime.prototype as unknown as { followNoteMove(this: unknown, f: string, t: string): Promise<void>; renamePorts(this: unknown): RenamePorts };
        const self: Record<string, unknown> = {
            store, ownRenames: new Set<string>(),
            deps: { emit: () => undefined, plaudLedger: () => ledger, notePathMoved: async (id: string, from: string, to: string) => { await tick(); if (ledger.entries[id]?.path === from) ledger.entries[id] = { ...ledger.entries[id], path: to }; } },
            vault: {
                exists: (p: string) => w.exists(p), readText: (p: string) => w.readText(p),
                renameNote: async (from: string, to: string) => { const r = await w.rename(from, to); listeners.push(proto.followNoteMove.call(self, from, to)); return r; },
            },
            notePathAllowed: () => true,
            transcribePorts: () => ({ saveEntry: async (e: JournalEntry) => { journal.entries[e.plaudId] = e as unknown as Record<string, unknown>; return store.save(); } }),
        };
        const out = await renameAfterWrite(entry(), content.title, 'w1', proto.renamePorts.call(self));
        await Promise.all(listeners);
        const to = '0 Inbox/2026-12-14 Budget review with finance.md';
        const stored = journal.entries.p1 as { notePath: string; renameIntent?: unknown };
        expect(stored.notePath).toBe(to);
        expect(stored.renameIntent).toBeUndefined();
        expect(out.notePath).toBe(to);
        expect(ledger.entries.p1.path).toBe(to);
    });
});
