// @vitest-environment happy-dom
/**
 * The "Agenda check" section of a meeting note: the agenda points the meeting did not cover, one link line per document, after the
 * Next steps. Names, words and files here are invented.
 */
import { describe, expect, it, vi } from 'vitest';
import { codeOnlyBrief, type BriefInput, type ExecBriefV1, type Row } from '../src/services/meetingPipeline/execBrief';
import { layoutGuard, parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import type { BriefMeetingContent } from '../src/services/meetingPipeline/meetingNoteFormat';
import { planWrite, replaceOwnedBlocks } from '../src/services/meetingPipeline/meetingNoteWriter';
import { ALL_COVERED, cleanTitle, documentFileText, documentLabel, readDocumentFile, reflected, reflectedLines } from '../src/services/meetingPipeline/meetingDocs/agendaCheck';
import {
    addPart, convertEarlier, DOCS_OPEN, earlierParts, findBlock, removePart, renderPart, takeDocuments, type DocPart,
} from '../src/services/meetingPipeline/meetingDocs/documentBlock';
import type { AgendaPoint } from '../src/services/meetingPipeline/meetingDocs/agenda';
import { checksum as checksumOf } from '../src/services/meetingPipeline/meetingDocs/ownedBlock';
import { err, ok, type Result } from '../src/core/result';
import { documentKeys, wordsOf, type ContextDocument } from '../src/services/meetingPipeline/meetingDocs/documentContext';
import { saveDocumentFile } from '../src/services/meetingPipeline/meetingDocs/documentFileWriter';
import { en } from '../src/i18n/en';
import { NOTE, signal, world } from './helpers/meetingDocWorld';
import { NOTES, ID, content, options } from './helpers/meetingDocOffCases';

const A = 'aaaaaaaaaaaa';
const B = 'bbbbbbbbbbbb';
const OLD_PAGE = 'On the page: Welcome / Budget review / Parking for visitors';
const FILE = 'Meetings/Agenda (aaaaaa).md';

const agendaPart = (points: AgendaPoint[], over: Partial<DocPart> = {}): DocPart => ({
    id: A, talk: B, kind: 'pdf', name: 'App team meeting agenda (1).pdf', file: FILE,
    coverage: { compared: 2, total: 2, notRead: 0, hiddenLeftOut: 0 }, extracts: [], agenda: { points, leftOut: 0 }, ...over,
});
const pt = (words: string, state: AgendaPoint['state']): AgendaPoint => ({ words, state });
const lines = (part: DocPart, said: string[] = []): string[] => renderPart(part, said).split('\n').slice(1, -1);

describe('what the check says about an agenda', () => {
    it('counts the points settled first, then has one line for each point that was not discussed or not agreed, and none for the others', () => {
        const got = lines(agendaPart([
            pt('Approve the quarterly budget', 'settled'), pt('Parking for visitors', 'not-discussed'), pt('Hiring plan for the autumn', 'open'),
            pt('Book the offsite venue', 'taken-on'), pt('Server migration dates', 'unsure'),
        ]));
        expect(got).toEqual([
            '2 of 5 agenda points settled',
            '- Parking for visitors: not discussed', '- Hiring plan for the autumn: not agreed', '- Server migration dates: not clear',
            '[[Meetings/Agenda (aaaaaa).md|App team meeting agenda (2 pages)]]',
        ]);
    });

    it('leaves a point out only when a line there reads the same, whatever its state', () => {
        const note = '## Decided\n- Budget approved for the quarter\n\n## Still open\n- Hiring plan for the autumn.\n\n## Next steps\n- Parking for visitors: Pat will check\n';
        const said = reflectedLines(note);
        expect(said).toEqual(['- Budget approved for the quarter', '- Hiring plan for the autumn.']);
        const got = lines(agendaPart([pt('hiring PLAN for the  autumn', 'open'), pt('Budget approved for the quarter', 'not-discussed'), pt('Parking for visitors', 'not-discussed')]), said);
        expect(got.slice(0, -1)).toEqual(['0 of 3 agenda points settled', '- Parking for visitors: not discussed']);
    });

    it('is as strict for a point nobody discussed as for any other', () => {
        expect(lines(agendaPart([pt('Parking for visitors', 'not-discussed')]), ['- Parking for visitors'])).not.toContain('- Parking for visitors: not discussed');
        expect(lines(agendaPart([pt('Parking for visitors', 'not-discussed')]), ['- Parking'])).toEqual(['0 of 1 agenda point settled', '- Parking for visitors: not discussed', expect.stringMatching(/^\[\[/)]);
    });

    it('reads a classic callout line as the text it holds, and still only an exact one', () => {
        const classic = '## Actions\n\n> [!aio-decision]\n> - Approve the budget\n> [!aio-risk]\n> Hiring slips to winter\n';
        expect(reflectedLines(classic).map((l) => l.replace(/^>\s*/, ''))).toContain('Hiring slips to winter');
        expect(reflected('Hiring slips to winter', reflectedLines(classic))).toBe(true);
        expect(reflected('Approve the budget', reflectedLines(classic))).toBe(true);
        expect(reflected('Hiring slips', reflectedLines(classic))).toBe(false);
        expect(reflected('Approve the budget', ['> - Approve the budget.'])).toBe(true);
    });

    it('keeps plus, minus, percent and digits, so a different figure is a different point', () => {
        expect(reflected('Range -5 to +5', ['Range +5 to -5'])).toBe(false);
        expect(reflected('Raise price by 5%', ['Raise price by 5'])).toBe(false);
        expect(reflected('Raise price by 5%', ['- Raise price by 5%.'])).toBe(true);
        expect(reflected('Range -5 to +5', ['- Range -5 to +5'])).toBe(true);
    });

    it('never takes a similar line for the point: a word that differs keeps it listed', () => {
        expect(lines(agendaPart([pt('Approve the budget', 'open')]), ['- Reject the budget'])[1]).toBe('- Approve the budget: not agreed');
        expect(lines(agendaPart([pt('Approve production budget', 'open')]), ['- Approve marketing budget'])[1]).toBe('- Approve production budget: not agreed');
        expect(lines(agendaPart([pt('Approve production budget', 'unsure')]), ['- Approve production budget for this year'])[1]).toBe('- Approve production budget: not clear');
        expect(reflected('Approve the budget', ['1. Approve the budget!'])).toBe(true);
        expect(reflected('Budget', ['- Budget approved'])).toBe(false);
    });

    it('says in one line that every point was covered, and does not when one is not clear', () => {
        expect(lines(agendaPart([pt('Approve the quarterly budget', 'settled'), pt('Book the offsite venue', 'taken-on')]))).toEqual([ALL_COVERED, expect.stringMatching(/^\[\[/)]);
        expect(lines(agendaPart([pt('Approve the quarterly budget', 'settled'), pt('Book the offsite venue', 'unsure')])).slice(0, 2)).toEqual(['1 of 2 agenda points settled', '- Book the offsite venue: not clear']);
        // Only points with words of their own count
        expect(lines(agendaPart([pt('Approve the quarterly budget', 'settled'), pt('  ', 'unsure'), pt('Book the offsite venue', 'open')])).slice(0, 2)).toEqual(['1 of 2 agenda points settled', '- Book the offsite venue: not agreed']);
    });

    it('shows a document that is no agenda as its link alone', () => {
        const slides: DocPart = {
            id: B, talk: B, kind: 'pptx', name: 'Quarter results.pptx', file: 'Meetings/Quarter results (bbbbbb).md',
            coverage: { compared: 3, total: 12, notRead: 1, hiddenLeftOut: 0 },
            extracts: [{ place: 2, title: 'Revenue', lines: [{ kind: 'text', text: 'Revenue grew' }], said: [{ at: 760, text: 'revenue grew' }] }],
        };
        expect(lines(slides)).toEqual(['[[Meetings/Quarter results (bbbbbb).md|Quarter results (12 slides)]]']);
    });

    it('cleans the title of a file: no extension and no copy suffix', () => {
        expect(cleanTitle('App team meeting agenda (1).pdf')).toBe('App team meeting agenda');
        expect(cleanTitle('Notes (12).docx')).toBe('Notes');
        expect(cleanTitle('Plan - Copy (2).pptx')).toBe('Plan');
        expect(cleanTitle('Plan (final).pptx')).toBe('Plan (final)');
        expect(cleanTitle('2026 (1).xlsx')).toBe('2026');
        expect(documentLabel('Agenda (1).pdf', 'pdf', 2)).toBe('Agenda (2 pages)');
        expect(documentLabel('Agenda.pdf', 'pdf', 1)).toBe('Agenda (1 page)');
        expect(documentLabel('Board.png', 'image', 1)).toBe('Board (1 picture)');
    });

    it('keeps a name that could break a link harmless', () => {
        const got = lines(agendaPart([], { name: 'a]]![[b|c.pdf', file: undefined }));
        expect(got).toEqual(['a \\! b c (2 pages)']);
    });
});

// ---- where it stands ------------------------------------------------------------------------------------------------------------

const rows: Row[] = [
    { id: 'D1', kind: 'decision', text: 'Ship the pilot in March', at: '04:10', agenda: 1 },
    { id: 'Q1', kind: 'question', text: 'Who signs off the budget', at: '09:30', agenda: 2 },
    { id: 'N1', kind: 'inform-point', text: 'The plant runs at 18 MW', at: '12:00' },
];
const input: BriefInput = { rows, later: [], agenda: ['Pilot', 'Budget'], header: { attendees: ['Louis', 'Anna'], apologies: [], documents: [] }, checks: '', shape: '', reader: ['Louis'] };
const brief = (): ExecBriefV1 => { const b = codeOnlyBrief(input); if (!b.ok) throw new Error(b.error); return b.value; };
const briefContent: BriefMeetingContent = { kind: 'meeting', layout: 'brief', brief: brief(), actions: [{ text: 'Draft the training plan', owner: 'Louis' }] };
const meetingId = 'meet-1';
const fresh = `---\naio-meeting-id: ${meetingId}\n---\n# Meeting\n`;

const write = (note: string, c: unknown, documents: boolean, id = meetingId): string => {
    const r = planWrite(note, { meetingId: id, kind: 'meeting' }, c as never, { writeId: 'w1', myNames: ['Louis'], ...(documents ? { documents: true } : {}) });
    if (r.kind !== 'write') throw new Error(JSON.stringify(r));
    return r.text;
};
const added = (note: string, part: DocPart): string => { const r = addPart(note, renderPart(part), part.id); if (!r.ok) throw new Error(r.error); return r.value; };

describe('where the section stands', () => {
    it('is after Next steps and before the minutes, in the brief layout, also when the summary comes after it', () => {
        const part = agendaPart([pt('Parking for visitors', 'not-discussed')]);
        const summary = write(fresh, briefContent, true);
        const note = added(summary, part);
        const order = ['## Next steps', DOCS_OPEN, '## Agenda check', 'aio:meeting-minutes'].map((s) => note.indexOf(s));
        expect(order.every((i) => i > 0)).toBe(true);
        expect(order).toEqual([...order].sort((a, b) => a - b));
        expect(note).toContain('## Agenda check\n\n<!-- aio:meeting-doc');
        // The actions are still read from their own section
        expect(layoutGuard(note).ok).toBe(true);
        expect(parseMeetingActions(note, ['Louis'], false).lines.map((l) => l.text)).toEqual(['Draft the training plan']);
        // A block added before the summary stands in the same place once the summary is written
        const ids = (t: string): string => t.replace(/\^aio-[a-z0-9]{6}/g, '^aio-id');
        expect(ids(write(added(fresh, part), briefContent, true))).toBe(ids(note));
        // A remake of the glance and the minutes keeps the section where it is
        expect(ids(replaceOwnedBlocks(note, write(fresh, briefContent, false)) ?? '')).toBe(ids(note));
    });

    it('is after the actions and before the minutes in the classic layout', () => {
        const base = write(NOTES.untouched, content(), true, ID);
        const note = added(base, agendaPart([pt('Parking for visitors', 'not-discussed')]));
        const order = ['## Actions', DOCS_OPEN, '## Minutes'].map((s) => note.indexOf(s));
        expect(order.every((i) => i >= 0)).toBe(true);
        expect(order).toEqual([...order].sort((a, b) => a - b));
        expect(options('w').myNames).toEqual(['Louis']);
        expect(ID).toBe('11111111-2222-4333-8444-555555555555');
    });
});

// ---- notes of an earlier version -----------------------------------------------------------------------------------------------

const callouts = (): string => `<!-- aio:meeting-docs -->
## From the documents

Text copied from files. It was not necessarily said in the meeting.

<!-- aio:meeting-doc v=1 id=${A} talk=${B} sum=%SUM% -->
### [[Docs/agenda.pdf|App team meeting agenda (1).pdf]]

Compared on 2026-12-01 with 2 of 2 pages. 1 picture was read by AI.

> [!aio-document] Page 1
> ${OLD_PAGE}
> Possibly meant at 13:59: we start with the budget
<!-- /aio:meeting-doc -->
<!-- /aio:meeting-docs -->`;
/** An earlier note whose part is as that version wrote it (the checksum is the one the engine computes). */
function earlierNote(): string {
    const base = write(fresh, briefContent, false);
    const raw = callouts();
    const sum = findSum(raw);
    const block = raw.replace('%SUM%', sum);
    return base.replace('<!-- aio:meeting-minutes -->', `${block}\n\n<!-- aio:meeting-minutes -->`);
}
function findSum(raw: string): string {
    // The engine's own checksum of the part below its heading
    return checksumOf(raw.slice(raw.indexOf('### [['), raw.indexOf('<!-- /aio:meeting-doc -->')).split('\n').slice(1).join('\n'));
}

describe('a note of an earlier version', () => {
    it('is read as earlier, and today\'s notes are not', () => {
        const note = earlierNote();
        expect(earlierParts(note)?.map((p) => p.id)).toEqual([A]);
        expect(earlierParts(added(write(fresh, briefContent, true), agendaPart([])))).toBeNull();
    });

    it('is converted: the old section is replaced, nothing of its dump remains, and the extracts go to the file', () => {
        const note = earlierNote();
        const got = convertEarlier(note, new Map([[A, FILE]]));
        if (got === null) throw new Error('not converted');
        expect(got).toContain('## Documents');
        expect(got).toContain('[[Meetings/Agenda (aaaaaa).md|App team meeting agenda (2 pages)]]');
        for (const gone of ['From the documents', 'Text copied from files', 'On the page', OLD_PAGE, 'Possibly meant', 'Compared on', 'read by AI', '[!aio-document]', 'Page 1', 'agenda.pdf']) expect(got).not.toContain(gone);
        expect(got.indexOf('## Next steps')).toBeLessThan(got.indexOf(DOCS_OPEN));
        expect(got.indexOf(DOCS_OPEN)).toBeLessThan(got.indexOf('aio:meeting-minutes'));
        expect(findBlock(got.split('\n'))).toMatchObject({ state: 'ok', parts: [{ id: A, changed: false }] });
        expect(convertEarlier(got, new Map())).toBeNull();
    });

    it('turns the points of an earlier agenda check into the lines of today', () => {
        const old = `<!-- aio:meeting-docs -->\n## Documents\n\nFiles that belong to this meeting. What they say was not necessarily said.\n\n<!-- aio:meeting-doc v=1 id=${A} talk=${B} sum=SUM -->\n### [[Docs/agenda.pdf|agenda.pdf]]\n\n**Settled**\n\n- Approve the budget (13:59)\n\n**Still open**\n\n- Hiring plan for the autumn (20:10)\n\n**Not discussed**\n\n- Parking for visitors\n<!-- /aio:meeting-doc -->\n<!-- /aio:meeting-docs -->`;
        const body = old.slice(old.indexOf('### [['), old.indexOf('<!-- /aio:meeting-doc -->')).split('\n').slice(1).join('\n');
        const note = write(fresh, briefContent, false).replace('<!-- aio:meeting-minutes -->', `${old.replace('SUM', checksumOf(body))}\n\n<!-- aio:meeting-minutes -->`);
        const got = convertEarlier(note, new Map([[A, FILE]]));
        expect(got).toContain('- Hiring plan for the autumn: not agreed\n- Parking for visitors: not discussed\n[[Meetings/Agenda (aaaaaa).md|agenda]]');
        expect(got).not.toContain('Approve the budget');
    });

    // An earlier two-document block, each part as that version wrote it
    const C = 'cccccccccccc';
    const twoOld = (): string => {
        const part = (id: string, name: string, points: string): string => {
            const body = `### [[Docs/${name}.pdf|${name}]]\n\n${points}`;
            return `<!-- aio:meeting-doc v=1 id=${id} talk=${B} sum=${checksumOf(body.split('\n').slice(1).join('\n'))} -->\n${body}\n<!-- /aio:meeting-doc -->`;
        };
        const block = `<!-- aio:meeting-docs -->\n## Documents\n\nFiles that belong to this meeting. What they say was not necessarily said.\n\n${part(A, 'Agenda', '**Not discussed**\n\n- Parking for visitors')}\n\n${part(C, 'Budget', '**Still open**\n\n- Hiring plan for the autumn (20:10)')}\n<!-- /aio:meeting-docs -->`;
        return write(fresh, briefContent, false).replace('<!-- aio:meeting-minutes -->', `${block}\n\n<!-- aio:meeting-minutes -->`);
    };

    it('is made today\'s as a whole: both parts, none of them reported changed, and the next update succeeds', () => {
        const note = twoOld();
        expect(earlierParts(note)?.map((p) => [p.id, p.legacy])).toEqual([[A, true], [C, true]]);
        const got = convertEarlier(note, new Map([[A, FILE], [C, 'Meetings/Budget (cccccc).md']]));
        if (got === null) throw new Error('not converted');
        expect(findBlock(got.split('\n'))).toMatchObject({ state: 'ok', parts: [{ id: A, changed: false, legacy: false }, { id: C, changed: false, legacy: false }] });
        expect(got).toContain('- Parking for visitors: not discussed');
        expect(got).toContain('- Hiring plan for the autumn: not agreed');
        expect(got.slice(got.indexOf(DOCS_OPEN), got.indexOf('<!-- /aio:meeting-docs -->'))).not.toContain('### ');
        const next = addPart(got, renderPart(agendaPart([pt('Parking for visitors', 'open')])), A);
        expect(next.ok).toBe(true);
    });

    it('refuses to add or remove a part in an earlier block that cannot be made today\'s, so no block holds two kinds of part', () => {
        const edited = twoOld().replace('- Hiring plan for the autumn (20:10)', '- Hiring plan for the autumn (20:10) mine');
        expect(earlierParts(edited)).toBeNull();
        expect(convertEarlier(edited, new Map())).toBeNull();
        expect(addPart(edited, renderPart(agendaPart([pt('Parking for visitors', 'open')])), A)).toMatchObject({ ok: false, error: 'meeting-docs-block-changed' });
        expect(addPart(edited, renderPart(agendaPart([], { id: 'dddddddddddd' })), 'dddddddddddd')).toMatchObject({ ok: false, error: 'meeting-docs-block-changed' });
        expect(removePart(edited, A)).toMatchObject({ ok: false, error: 'meeting-docs-block-changed' });
        // Text of the person's outside the parts holds it back the same way
        const text = twoOld().replace('<!-- /aio:meeting-docs -->', 'My remark.\n<!-- /aio:meeting-docs -->');
        expect(addPart(text, renderPart(agendaPart([])), A)).toMatchObject({ ok: false, error: 'meeting-docs-block-changed' });
    });

    it('is left as it is when the person changed a part', () => {
        const note = earlierNote().replace('Page 1', 'Page 1 (mine)');
        expect(earlierParts(note)).toBeNull();
        expect(convertEarlier(note, new Map())).toBeNull();
    });

    it('is made today\'s at the next remake, with the extracts kept in the document\'s own file', async () => {
        const w = await world();
        w.state.files.set(NOTE, `---\naio-meeting-id: 11111111-2222-4333-8444-555555555555\naio-note-type: meeting\n---\n# Plan\n\n${callouts().replace('%SUM%', findSum(callouts()))}\n`);
        const before = w.state.files.get(NOTE);
        expect(await w.service.upgradeNote(NOTE)).toEqual({ ok: true, value: { converted: 1 } });
        const note = w.state.files.get(NOTE) ?? '';
        expect(note).toContain('## Documents');
        expect(note).not.toMatch(/Possibly meant|On the page|Compared on|From the documents/);
        const own = [...w.state.files.entries()].find(([path]) => path.startsWith('Transcripts/App team meeting agenda'));
        expect(own?.[1]).toContain(OLD_PAGE);
        expect(own?.[1]).toContain('Possibly meant at 13:59');
        expect(note).toContain(`[[${own?.[0]}|App team meeting agenda (2 pages)]]`);
        // Once is enough: the next remake changes nothing
        const done = note;
        expect(await w.service.upgradeNote(NOTE)).toEqual({ ok: true, value: { converted: 0 } });
        expect(w.state.files.get(NOTE)).toBe(done);
        expect(before).not.toBe(done);
    });

    it('is not touched, and nothing is read, while documents are off', async () => {
        const w = await world();
        w.state.enabled = false;
        const old = `---\naio-meeting-id: 11111111-2222-4333-8444-555555555555\naio-note-type: meeting\n---\n# Plan\n\n${callouts().replace('%SUM%', findSum(callouts()))}\n`;
        w.state.files.set(NOTE, old);
        const size = w.state.files.size;
        expect(await w.service.upgradeNote(NOTE)).toEqual({ ok: true, value: { converted: 0 } });
        expect(w.state.files.get(NOTE)).toBe(old);
        expect(w.state.files.size).toBe(size);
    });

    it('is not rewritten when the document\'s own file cannot be saved', async () => {
        const w = await world();
        const old = `---\naio-meeting-id: 11111111-2222-4333-8444-555555555555\naio-note-type: meeting\n---\n# Plan\n\n${callouts().replace('%SUM%', findSum(callouts()))}\n`;
        w.state.files.set(NOTE, old);
        w.state.failSave = true;
        expect(await w.service.upgradeNote(NOTE)).toMatchObject({ ok: false, error: 'meeting-docs-file-not-saved' });
        expect(w.state.files.get(NOTE)).toBe(old);
    });

    it('is made today\'s when a document is added to it, so the note never holds two kinds of part', async () => {
        const w = await world();
        w.state.files.set(NOTE, `---\naio-meeting-id: 11111111-2222-4333-8444-555555555555\naio-note-type: meeting\n---\n# Plan\n\n${callouts().replace('%SUM%', findSum(callouts()))}\n`);
        const { run } = await w.start();
        expect((await w.service.readPictures(run, signal(), () => {})).ok).toBe(true);
        const found = await w.service.find(run, signal(), () => {});
        if (!found.ok) throw new Error(found.error);
        expect((await w.service.add(run, [0])).ok).toBe(true);
        const note = w.state.files.get(NOTE) ?? '';
        expect(note).toContain('## Documents');
        expect(note).not.toMatch(/Possibly meant|On the page|### |From the documents/);
        expect(findBlock(note.split('\n'))).toMatchObject({ state: 'ok', parts: [{ id: A }, { changed: false }] });
    });
});

describe('the Word export', () => {
    it('still reads the actions and the minutes with the section between them, and names it as the person\'s own text', async () => {
        const { parseMeetingDocument } = await import('../src/services/meetingPipeline/meetingDocument');
        const note = added(write(fresh, briefContent, true), agendaPart([pt('Parking for visitors', 'not-discussed')]));
        const doc = parseMeetingDocument(note, { kind: 'meeting', basename: 'Meeting', myNames: ['Louis'] });
        if (!doc.ok) throw new Error(doc.error);
        expect(doc.value.sections.map((x) => x.id)).toContain('actions');
        expect(doc.value.leftOut.map((l) => l.heading)).toContain('Agenda check');
    });
});

describe('the document\'s own file is never written over', () => {
    const text = (id = A, body = ['- Start 2027'], of = meetingId): string => documentFileText(of, id, 'Agenda', body, 'Docs/agenda.pdf');
    const vault = (initial: Record<string, string> = {}) => {
        const files = new Map(Object.entries(initial));
        const ports = {
            readText: async (path: string) => ok(files.get(path) ?? null),
            create: async (path: string, body: string) => { files.set(path, body); return ok(undefined); },
            rewrite: async (path: string, baseline: string, body: string): Promise<Result<void>> => { if (files.get(path) !== baseline) return err('stale'); files.set(path, body); return ok(undefined); },
        };
        return { files, save: (body: string) => saveDocumentFile(ports, 'Transcripts/plan.md', 'Agenda (aaaaaa).md', body) };
    };
    const P = 'Transcripts/Agenda (aaaaaa).md';

    it('creates it, keeps it when nothing changed, and writes its own earlier text again', async () => {
        const v = vault();
        expect(await v.save(text())).toEqual(ok(P));
        expect(await v.save(text())).toEqual(ok(P));
        expect(await v.save(text(A, ['- Start 2028']))).toEqual(ok(P));
        expect(v.files.get(P)).toContain('Start 2028');
        expect(v.files.size).toBe(1);
    });

    it('uses the next free name for another document, another meeting or an edited file', async () => {
        const other = vault({ [P]: text('cccccccccccc') });
        expect(await other.save(text())).toEqual(ok('Transcripts/Agenda (aaaaaa) (2).md'));
        expect(other.files.get(P)).toBe(text('cccccccccccc'));
        const meeting = vault({ [P]: text(A, ['- x'], 'meet-2') });
        expect(await meeting.save(text())).toEqual(ok('Transcripts/Agenda (aaaaaa) (2).md'));
        const mine = text();
        const edited = vault({ [P]: mine.replace('- Start 2027', '- Start 2027, my remark') });
        expect(await edited.save(text(A, ['- Start 2028']))).toEqual(ok('Transcripts/Agenda (aaaaaa) (2).md'));
        expect(edited.files.get(P)).toContain('my remark');
        // the same again lands on the same name
        expect(await edited.save(text(A, ['- Start 2028']))).toEqual(ok('Transcripts/Agenda (aaaaaa) (2).md'));
        expect(edited.files.size).toBe(2);
    });

    it('does not trust a line of text that only looks like the property', async () => {
        const fake = `# Notes\n\n\`\`\`\naio-document-id: ${A}\naio-document-of: ${meetingId}\n\`\`\`\n`;
        const v = vault({ [P]: fake });
        expect(await v.save(text())).toEqual(ok('Transcripts/Agenda (aaaaaa) (2).md'));
        expect(v.files.get(P)).toBe(fake);
        const inBody = vault({ [P]: `---\ntitle: x\n---\n\naio-document-id: ${A}\naio-document-of: ${meetingId}\naio-document-sum: 000000000000\n` });
        expect(await inBody.save(text())).toEqual(ok('Transcripts/Agenda (aaaaaa) (2).md'));
    });

    it('is not saved when the text is not a document file', async () => {
        expect(await vault().save('plain')).toMatchObject({ ok: false, error: 'meeting-docs-file-not-saved' });
    });
});

describe('when the note cannot be made today\'s', () => {
    const old = (): string => `---\naio-meeting-id: 11111111-2222-4333-8444-555555555555\naio-note-type: meeting\n---\n# Plan\n\n${callouts().replace('%SUM%', findSum(callouts()))}\n`;

    it('changes nothing and says so when the port that saves the file is missing', async () => {
        const w = await world({ saveDocumentFile: undefined });
        w.state.files.set(NOTE, old());
        expect(await w.service.upgradeNote(NOTE)).toMatchObject({ ok: false, error: 'meeting-docs-file-not-saved' });
        expect(w.state.files.get(NOTE)).toBe(old());
        const { run } = await w.start();
        await w.service.readPictures(run, signal(), () => {});
        const found = await w.service.find(run, signal(), () => {});
        if (!found.ok) throw new Error(found.error);
        expect(await w.service.add(run, [0])).toMatchObject({ ok: false, error: 'meeting-docs-file-not-saved' });
        expect(w.state.files.get(NOTE)).toBe(old());
    });

    it('is an error when the note cannot be read', async () => {
        const w = await world();
        expect(await w.service.upgradeNote('Meetings/none.md')).toMatchObject({ ok: false, error: 'meeting-docs-not-meeting' });
        const failing = await world({ readText: async () => err('meeting-docs-unreadable') });
        expect(await failing.service.upgradeNote(NOTE)).toMatchObject({ ok: false, error: 'meeting-docs-unreadable' });
    });

    it('leaves a block alone that holds text of the person outside its parts', () => {
        const base = earlierNote();
        for (const edited of [
            base.replace('<!-- /aio:meeting-docs -->', 'My remark.\n<!-- /aio:meeting-docs -->'),
            base.replace('<!-- aio:meeting-doc v=1', 'My remark.\n\n<!-- aio:meeting-doc v=1'),
            base.replace('<!-- /aio:meeting-doc -->', '<!-- /aio:meeting-doc -->\n\nMy remark between.'),
        ]) {
            expect(earlierParts(edited)).toBeNull();
            expect(convertEarlier(edited, new Map())).toBeNull();
        }
        expect(earlierParts(base)).not.toBeNull();
    });
});

describe('what the person adds to a part', () => {
    it('is noticed, also a heading line, and the part is then left alone', () => {
        const note = added(write(fresh, briefContent, true), agendaPart([pt('Parking for visitors', 'not-discussed')]));
        expect(findBlock(note.split('\n'))).toMatchObject({ state: 'ok', parts: [{ changed: false }] });
        const edited = note.replace('<!-- /aio:meeting-doc -->', '### My notes\n<!-- /aio:meeting-doc -->');
        expect(findBlock(edited.split('\n'))).toMatchObject({ state: 'ok', parts: [{ changed: true }] });
        expect(addPart(edited, renderPart(agendaPart([])), A)).toMatchObject({ ok: false, error: 'meeting-docs-block-changed' });
        expect(removePart(edited, A)).toMatchObject({ ok: false, error: 'meeting-docs-block-changed' });
    });
});

describe('the checksum of a document file', () => {
    it('reads back as whole, and one changed character is not', () => {
        const text = documentFileText(meetingId, A, 'Agenda', ['- Start 2027', '- Next'], 'Docs/agenda.pdf');
        expect(readDocumentFile(text)).toEqual({ id: A, of: meetingId, whole: true });
        expect(readDocumentFile(text.replace(/\r?\n/g, '\r\n'))?.whole).toBe(true);
        expect(readDocumentFile(text.replace('2027', '2028'))?.whole).toBe(false);
        expect(readDocumentFile(`${text}x`)?.whole).toBe(false);
    });

    it('covers the frontmatter too: an added tag or property marks the file as edited', () => {
        const text = documentFileText(meetingId, A, 'Agenda', ['- Start'], 'Docs/agenda.pdf');
        expect(readDocumentFile(text.replace('aio-document-id', 'tags: [x]\naio-document-id'))?.whole).toBe(false);
        expect(readDocumentFile(text.replace('\n---\n\n#', '\nowner: me\n---\n\n#'))?.whole).toBe(false);
        expect(readDocumentFile(text)?.whole).toBe(true);
    });

    it('is then not overwritten: the writer takes the next name', async () => {
        const text = documentFileText(meetingId, A, 'Agenda', ['- Start'], 'Docs/agenda.pdf');
        const files = new Map<string, string>([['Meetings/Agenda (aaaaaa).md', text.replace('aio-document-id', 'tags: [x]\naio-document-id')]]);
        const ports = {
            readText: async (p: string): Promise<Result<string | null>> => ok(files.get(p) ?? null),
            create: async (p: string, t: string): Promise<Result<void>> => { files.set(p, t); return ok(undefined); },
            rewrite: async (p: string, _b: string, t: string): Promise<Result<void>> => { files.set(p, t); return ok(undefined); },
        };
        const saved = await saveDocumentFile(ports, 'Meetings/talk.md', 'Agenda (aaaaaa).md', text);
        expect(saved).toEqual({ ok: true, value: 'Meetings/Agenda (aaaaaa) (2).md' });
        expect(files.get('Meetings/Agenda (aaaaaa).md')).toContain('tags: [x]');
    });
});

describe('the remake command', () => {
    it('on a phone it says that this is done on the computer', async () => {
        vi.resetModules();
        const { Platform, mockNotices } = await import('./mocks/obsidian');
        const { regenerateMeetingSummary } = await import('../src/commands/plaudImportCommands');
        Platform.isMobile = true;
        const regenerate = vi.fn();
        await regenerateMeetingSummary({ t: en, app: { workspace: { getActiveFile: () => ({ path: 'M/a.md' }) } }, plaudImport: { processing: { regenerate } } } as never);
        Platform.isMobile = false;
        expect(regenerate).not.toHaveBeenCalled();
        expect(mockNotices.at(-1)).toBe(en.meetingPipeline.regenerateOnComputer);
    });

    it('makes the note today\'s before the summary, and stops without a remake when that fails', async () => {
        const { DEFAULT_SETTINGS } = await import('../src/core/settings');
        const order: string[] = [];
        let upgraded: { ok: boolean; error?: string } = { ok: true };
        vi.doMock('../src/services/meetingPipeline/meetingDocs/meetingDocumentsPorts', () => ({ meetingDocuments: () => ({ upgradeNote: async () => { order.push('upgrade'); return upgraded; } }) }));
        const file = { path: 'M/a.md', extension: 'md' };
        const regenerate = vi.fn(async () => { order.push('remake'); return { ok: true, value: { newActions: 0 } }; });
        const plugin = { t: en, settings: { ...DEFAULT_SETTINGS, meetingDocuments: true, featureFlags: { ...DEFAULT_SETTINGS.featureFlags, 'plaud-import': true } }, app: { workspace: { getActiveFile: () => file } }, plaudImport: { processing: { regenerate }, names: { meetingOf: () => null } } };
        vi.resetModules();
        const fresh2 = await import('../src/commands/plaudImportCommands');
        await fresh2.regenerateMeetingSummary(plugin as never, file as never);
        expect(order).toEqual(['upgrade', 'remake']);
        order.length = 0;
        upgraded = { ok: false, error: 'meeting-docs-file-not-saved' };
        await fresh2.regenerateMeetingSummary(plugin as never, file as never);
        expect(order).toEqual(['upgrade']);
        expect(regenerate).toHaveBeenCalledTimes(1);
        vi.doUnmock('../src/services/meetingPipeline/meetingDocs/meetingDocumentsPorts');
    });

    it('tells the person the code the upgrade returned when it has guidance, else the general line', async () => {
        const { DEFAULT_SETTINGS } = await import('../src/core/settings');
        const told: string[] = [];
        let upgraded: { ok: boolean; error?: string } = { ok: false, error: 'meeting-docs-kept-out' };
        vi.doMock('../src/services/meetingPipeline/meetingDocs/meetingDocumentsPorts', () => ({ meetingDocuments: () => ({ upgradeNote: async () => upgraded }) }));
        vi.doMock('../src/core/friendlyErrors', async (orig) => {
            const real = await orig<typeof import('../src/core/friendlyErrors')>();
            return { ...real, describeError: (tr: never, code: string) => { told.push(code); return real.describeError(tr, code); } };
        });
        const file = { path: 'M/a.md', extension: 'md' };
        const regenerate = vi.fn(async () => ({ ok: true, value: { newActions: 0 } }));
        const plugin = { t: en, settings: { ...DEFAULT_SETTINGS, meetingDocuments: true, featureFlags: { ...DEFAULT_SETTINGS.featureFlags, 'plaud-import': true } }, app: { workspace: { getActiveFile: () => file } }, plaudImport: { processing: { regenerate }, names: { meetingOf: () => null } } };
        vi.resetModules();
        const fresh3 = await import('../src/commands/plaudImportCommands');
        await fresh3.regenerateMeetingSummary(plugin as never, file as never);
        upgraded = { ok: false, error: 'meeting-docs-file-not-saved' };
        await fresh3.regenerateMeetingSummary(plugin as never, file as never);
        upgraded = { ok: false, error: 'some-unknown-code' };
        await fresh3.regenerateMeetingSummary(plugin as never, file as never);
        expect(told).toEqual(['meeting-docs-kept-out', 'meeting-docs-file-not-saved', 'meeting-docs-agenda-check-not-updated']);
        expect(regenerate).not.toHaveBeenCalled();
        vi.doUnmock('../src/services/meetingPipeline/meetingDocs/meetingDocumentsPorts');
        vi.doUnmock('../src/core/friendlyErrors');
    });
});

describe('the fingerprint of the documents a reading used', () => {
    const doc = (path: string, text: string): ContextDocument => ({
        path, doc: { kind: 'pptx', places: [{ n: 1, title: 'Plan', parts: [{ kind: 'text', text }] }], pictures: [], hasNotes: false, counts: { total: 1, empty: 0, hidden: 0, shortened: 0, charts: 0, unread: 0 } } as never,
    });

    it('differs for the same words in another document, or other words at the same path', () => {
        const one = doc('Docs/a.pptx', 'Greenwood Aquatics supplies the pump');
        const same = doc('Docs/b.pptx', 'Greenwood Aquatics supplies the pump');
        expect(wordsOf([one])).toEqual(wordsOf([same]));
        expect(documentKeys([one])).not.toEqual(documentKeys([same]));
        expect(documentKeys([one])).not.toEqual(documentKeys([doc('Docs/a.pptx', 'Greenwood Aquatics supplies the liner')]));
        expect(documentKeys([one])).toEqual(documentKeys([doc('Docs/a.pptx', 'Greenwood Aquatics supplies the pump')]));
    });
});
