import { describe, it, expect } from 'vitest';
import { hasMeetingClaim, isMeetingNote } from '../src/services/meetingPipeline/meetingClaim';
import { advance, decodeJournal, emptyJournal, reconcileImports, reconcileOnStart, resumeStage, type JournalEntry } from '../src/services/meetingPipeline/processingJournal';
import { formatClock, linesToPrompt, parseClock, parseTranscriptFile, renderTranscriptFile } from '../src/services/meetingPipeline/transcriptFile';
import { ACTIONS_HEADING, defuseMinutes, lintMeetingNote, renderNoteBody, withoutMinutesTitle, type MeetingContent, type VoiceContent } from '../src/services/meetingPipeline/meetingNoteFormat';
import { isUntouchedImport, planWrite, replaceOwnedBlocks } from '../src/services/meetingPipeline/meetingNoteWriter';
import { admitAudio } from '../src/services/meetingPipeline/transcribeRecording';
import { egressMismatch } from '../src/services/meetingPipeline/meetingEgress';
import { sweepSkipReason } from '../src/services/inboxSweep/sweepScope';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const entry = (over: Partial<JournalEntry> = {}): JournalEntry => ({
    plaudId: 'p1', meetingId: ID, kind: 'meeting', kindSource: 'guessed', notePath: 'Inbox/m.md', audioPath: 'a.mp3', audioSha256: 'x', stage: 'queued', attempts: 0, at: '2026-01-01T00:00:00.000Z', ...over,
});
const imported = `---\naio-meeting-id: ${ID}\n---\n# Meeting\n\n![[a.mp3]]\n`;
const content: MeetingContent = {
    kind: 'meeting', glance: { purpose: 'Plan', keyFacts: [], options: [], nextSteps: ['Ship'] },
    actions: [{ text: 'Send the deck', owner: 'Anna' }, { text: 'Book the room', owner: 'Louis', due: '2026-02-01' }], minutes: '## Minutes\n- [ ] not an action',
};
const opts = { writeId: 'w1', myNames: ['Louis'], newId: (() => { let n = 0; return () => `id${(n++).toString(36).padStart(4, '0')}`; })() };

describe('meeting claim', () => {
    it('the loose claim is key presence; the strict one needs a uuid and a known type', () => {
        expect(hasMeetingClaim(imported)).toBe(true);
        expect(hasMeetingClaim('# plain')).toBe(false);
        expect(hasMeetingClaim('---\ntitle: x\n---\nbody')).toBe(false);
        expect(isMeetingNote(imported)).toBeNull();
        expect(isMeetingNote(imported.replace('---\n#', 'aio-note-type: meeting\n---\n#'))?.kind).toBe('meeting');
        expect(isMeetingNote('---\naio-meeting-id: nope\naio-note-type: meeting\n---\n')).toBeNull();
    });
    it('the sweep leaves a claimed note alone even with no scope', () => {
        expect(sweepSkipReason('a.md', imported, undefined)).toBe('meeting-note');
        expect(sweepSkipReason('a.md', '# x', undefined)).toBeNull();
    });
});

describe('processing journal', () => {
    it('rejects a corrupt shape and keeps a good one', () => {
        expect(decodeJournal({ v: 1, entries: { p1: { nope: 1 } } }).status).toBe('corrupt');
        expect(decodeJournal(undefined).status).toBe('ok');
        expect(decodeJournal({ v: 1, entries: { p1: entry() } }).status).toBe('ok');
    });
    it('a running stage found at start fails with one more attempt', () => {
        const j = { ...emptyJournal(), entries: { p1: entry({ stage: 'generating' }) } };
        const r = reconcileOnStart(j, new Date());
        expect(r.journal.entries.p1.stage).toBe('failed');
        expect(r.journal.entries.p1.attempts).toBe(1);
        expect(r.journal.entries.p1.code).toBe('plaud-process-interrupted');
    });
    it('importing claims settle against the importer record', () => {
        const j = { ...emptyJournal(), entries: { a: entry({ plaudId: 'a', stage: 'importing' }), b: entry({ plaudId: 'b', stage: 'importing' }), c: entry({ plaudId: 'c', stage: 'importing' }) } };
        const r = reconcileImports(j, { entries: { a: {} }, pending: { b: {} } }, new Date());
        expect(r.queued).toEqual(['a']);
        expect(r.dropped).toEqual(['c']);
        expect(r.journal.entries.b.stage).toBe('importing');
    });
    it('a retry resumes after the work already done', () => {
        expect(resumeStage(entry())).toBe('queued');
        expect(resumeStage(entry({ transcriptPath: 't.md', transcriptSha256: 'h' }))).toBe('transcribed');
        expect(resumeStage(entry({ transcriptPath: 't.md', transcriptSha256: 'h', contentSha256: 'c' }))).toBe('generated');
        expect(advance(entry({ stage: 'failed', code: 'x' }), 'queued', new Date()).code).toBeUndefined();
    });
});

describe('transcript file', () => {
    it('round-trips lines and carries the op id, never the meeting key', () => {
        const lines = [{ at: 5, speaker: 'Anna', text: 'Hello: there' }, { at: 3725, text: 'Note: later' }];
        const text = renderTranscriptFile(ID, 'op1', lines);
        expect(hasMeetingClaim(text)).toBe(false);
        const parsed = parseTranscriptFile(text);
        expect(parsed?.lines).toEqual(lines);
        expect(formatClock(3725)).toBe('1:02:05');
        expect(parseClock('1:02:05')).toBe(3725);
        expect(linesToPrompt(lines)).toContain('Anna');
    });
});

describe('note format', () => {
    it('renders actions grouped by owner with block ids, and lints clean', () => {
        const body = renderNoteBody(content, { ...opts, newId: undefined });
        expect(body).toContain(ACTIONS_HEADING);
        expect(body).toMatch(/\^aio-[0-9a-z]{6}/);
        expect(lintMeetingNote(body)).toEqual([]);
    });
    it('defuses checkboxes inside the minutes', () => {
        const body = renderNoteBody(content, opts);
        const minutes = body.slice(body.indexOf('<!-- aio:meeting-minutes -->'));
        expect(minutes).not.toMatch(/- \[ \] not an action/);
    });
    it('voice notes have no owner groups', () => {
        const v: VoiceContent = { kind: 'voice', summary: 'S', ideas: ['i'], actions: [{ text: 'Call Bob', owner: 'Bob' }] };
        expect(renderNoteBody(v, opts)).not.toMatch(/^###? Bob/m);
    });
});

describe('note writer', () => {
    it('replaces the body of an untouched import and keeps the embed', () => {
        expect(isUntouchedImport('# Meeting\n\n![[a.mp3]]\n')).toBe(true);
        const plan = planWrite(imported, { meetingId: ID, kind: 'meeting' }, content, opts);
        expect(plan.kind).toBe('write');
        if (plan.kind === 'write') {
            expect(plan.text).toContain('![[a.mp3]]');
            expect(plan.text).toContain('aio-note-type: meeting');
            // idempotent: the same write id applied again changes nothing
            expect(planWrite(plan.text, { meetingId: ID, kind: 'meeting' }, content, opts).kind).toBe('already');
        }
    });
    it('keeps an edited note and inserts after it', () => {
        const plan = planWrite(`${imported}\nMy own notes.\n`, { meetingId: ID, kind: 'meeting' }, content, opts);
        expect(plan.kind === 'write' && plan.text.indexOf('My own notes.') < plan.text.indexOf('aio:meeting-glance')).toBe(true);
    });
    it('refuses another meeting id and a note with its own Actions heading', () => {
        expect(planWrite(imported, { meetingId: 'other', kind: 'meeting' }, content, opts)).toEqual({ kind: 'refuse', code: 'plaud-process-note-changed' });
        expect(planWrite(`${imported}\n## Actions\n- [ ] mine\n`, { meetingId: ID, kind: 'meeting' }, content, opts)).toEqual({ kind: 'refuse', code: 'plaud-process-note-has-actions' });
    });
    it('the plugin\'s own marker as an example in a code block is the person\'s text, not a summary that is there', () => {
        for (const id of ['w1', 'other']) {
            const note = `${imported}\nHow it looks:\n\n\`\`\`md\n<!-- aio:meeting-glance write=${id} -->\n<!-- aio:voice-summary write=${id} -->\n\`\`\`\n`;
            const plan = planWrite(note, { meetingId: ID, kind: 'meeting' }, content, { ...opts, writeId: 'w1' });
            if (plan.kind !== 'write') throw new Error(`${id}: ${JSON.stringify(plan)}`);
            expect(plan.text).toContain(`<!-- aio:meeting-glance write=${id} -->\n<!-- aio:voice-summary`);
            expect(planWrite(plan.text, { meetingId: ID, kind: 'meeting' }, content, { ...opts, writeId: 'w1' }).kind).toBe('already');
        }
    });
    it.each([['a quote', '> '], ['a list item', '    ']])('the same in a code block inside %s', (_, lead) => {
        for (const id of ['w1', 'other']) {
            const note = `${imported}\n- Example:\n\n${['```md', `<!-- aio:meeting-glance write=${id} -->`, '```'].map((l) => lead + l).join('\n')}\n`;
            const plan = planWrite(note, { meetingId: ID, kind: 'meeting' }, content, { ...opts, writeId: 'w1' });
            if (plan.kind !== 'write') throw new Error(`${id}: ${JSON.stringify(plan)}`);
            expect(planWrite(plan.text, { meetingId: ID, kind: 'meeting' }, content, { ...opts, writeId: 'w1' }).kind).toBe('already');
            expect(planWrite(plan.text, { meetingId: ID, kind: 'meeting' }, content, { ...opts, writeId: 'w2' }).kind).toBe('refuse');
        }
    });
    it('a code block the person never closed does not hide a summary that is there: it is not written twice', () => {
        const plan = planWrite(`${imported}\n\`\`\`\nopen\n`, { meetingId: ID, kind: 'meeting' }, content, opts);
        if (plan.kind !== 'write') throw new Error(plan.kind);
        expect(planWrite(plan.text, { meetingId: ID, kind: 'meeting' }, content, opts).kind).toBe('already');
    });
    it('regenerate replaces only the owned blocks', () => {
        const first = planWrite(imported, { meetingId: ID, kind: 'meeting' }, content, opts);
        const second = planWrite(imported, { meetingId: ID, kind: 'meeting' }, { ...content, glance: { ...content.glance, purpose: 'NEW PURPOSE' } }, { ...opts, writeId: 'w2' });
        if (first.kind !== 'write' || second.kind !== 'write') throw new Error('plan');
        const edited = first.text.replace('Send the deck', 'Send the deck (edited)');
        const out = replaceOwnedBlocks(edited, second.text);
        expect(out).toContain('NEW PURPOSE');
        expect(out).toContain('Send the deck (edited)');
        expect(replaceOwnedBlocks('# nothing owned', second.text)).toBeNull();
    });
});

describe('audio admission and consent', () => {
    it('routes by size and available providers', () => {
        expect(admitAudio(1_000_000, false, false)).toBe('plain');
        expect(admitAudio(60 * 1024 * 1024, false, false)).toBeNull();
        expect(admitAudio(60 * 1024 * 1024, false, true)).toBe('plain-chunked');
        expect(admitAudio(60 * 1024 * 1024, true, false)).toBe('diarized');
    });
    it('a changed recipient is a mismatch; no consent is one too', () => {
        const r = { provider: 'openai', host: 'api.openai.com', deployment: '' };
        const consent = { at: 'x', recipients: { transcription: r, diarization: null, llm: r } };
        expect(egressMismatch(consent, 'transcription', r)).toBeNull();
        expect(egressMismatch(consent, 'transcription', { ...r, host: 'evil.example' })).toBe('transcription');
        expect(egressMismatch(consent, 'transcription', { ...r, deployment: 'other' })).toBe('transcription');
        expect(egressMismatch(null, 'llm', r)).toBe('llm');
        expect(egressMismatch(consent, 'diarization', r)).toBe('diarization');
    });
});

describe('the detailed minutes in a note', () => {
    it('lose the header fields nobody filled in and keep the rest as written', () => {
        const md = ['**Date:** 2026-12-15 | **Time:** TBC–TBC (TBC)', '**Location:** TBC', '**Chair:** TBC', '**Minute taker:** Ann', '', '**Attendees:** Ann, Ben (TBC)', '', '## Summary', '', '**Budget:** TBC'].join('\n');
        expect(defuseMinutes(md)).toBe(['**Date:** 2026-12-15', '**Minute taker:** Ann', '', '**Attendees:** Ann, Ben (TBC)', '', '### Summary', '', '**Budget:** TBC'].join('\n'));
        expect(defuseMinutes('**Location:** Room 331 (TBC)')).toBe('**Location:** Room 331 (TBC)');
        expect(defuseMinutes('# Decisions\n\nApproved.')).toBe('### Decisions\n\nApproved.');
    });
    it('lose only the title they were given, never another opening heading', () => {
        const titles = ['Test A first five minutes', undefined];
        expect(withoutMinutesTitle('# Test A first five minutes\n\n**Date:** 2026-12-15\n\n# Discussion', titles)).toBe('**Date:** 2026-12-15\n\n# Discussion');
        expect(withoutMinutesTitle('# Decisions\n\nApproved.', titles)).toBe('# Decisions\n\nApproved.');
        expect(withoutMinutesTitle('## The big thing\n\nText', titles)).toBe('## The big thing\n\nText');
    });
});
