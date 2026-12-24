/** Files dropped into a meeting note: which are used, what a picture is, and text files. All names are invented. */
import { describe, expect, it } from 'vitest';
import { attendeesIn } from '../src/services/meetingPipeline/join/attendeeText';
import { appRanges } from '../src/utils/embedLinks';
import { OTHER_FILES_KEY, unusedFiles, withOtherFiles, type NoteLink } from '../src/services/meetingPipeline/join/fileStates';
import { textSections } from '../src/services/meetingPipeline/meetingDocs/textReader';
import { readDocument } from '../src/services/meetingPipeline/meetingDocs/documentReader';
import { titleLine } from '../src/ui/meetingFilesLine';

const NOTE = '---\naio-meeting-id: x\naio-agenda: "[[In/agenda.docx]]"\naio-documents: ["[[In/deck.pptx]]", "[[Files/Picture (ab12cd).md]]"]\n---\n\n# Review\n';
const embed = (path: string, inApp = false): NoteLink => ({ path, embed: true, inApp });
const link = (path: string, inApp = false): NoteLink => ({ path, embed: false, inApp });
const state = (links: NoteLink[], note = NOTE, sources: string[] = [], claimed: string[] = []) => unusedFiles({ note, links, sources, claimed: new Set(claimed) });

describe('files not used yet', () => {
    it('leaves out what a property names, what a picture file was read from and what the app claims', () => {
        expect(state([embed('In/agenda.docx'), embed('In/deck.pptx'), embed('In/shot.png'), embed('In/call.docx'), embed('In/new.png')], NOTE, ['In/shot.png'], ['In/call.docx'])).toEqual(['In/new.png']);
    });
    it('takes a picture dropped inside an app part, but no file the app links there', () => {
        expect(state([embed('In/new.png', true), link('In/old.pdf', true)])).toEqual(['In/new.png']);
    });
    it('takes a linked document but not a linked note, and says each file once', () => {
        expect(state([link('In/a.pdf'), link('Notes/Other.md'), embed('Notes/Shown.md'), embed('In/a.pdf'), embed('In/rec.mp3')])).toEqual(['In/a.pdf', 'Notes/Shown.md']);
    });
    it('a file left out stays out, beside earlier ones', () => {
        const once = withOtherFiles(NOTE, ['In/x.png']);
        const twice = withOtherFiles(once, ['In/y, z.png', 'In/x.png']);
        expect(twice.match(new RegExp(OTHER_FILES_KEY, 'g'))).toHaveLength(1);
        expect(state([embed('In/x.png'), embed('In/y, z.png')], twice)).toEqual([]);
        expect(withOtherFiles(twice, ['In/x.png'])).toBe(twice);
    });
    it('keeps a value the person broke as it is', () => {
        const broken = NOTE.replace('aio-agenda', 'aio-other-files: [oops\naio-agenda');
        expect(withOtherFiles(broken, ['In/x.png'])).toBe(broken);
        const many = Array.from({ length: 130 }, (_, i) => `In/${i}.png`);
        const all = withOtherFiles(NOTE, many);
        expect(withOtherFiles(all, [...many, 'In/last.png'])).toContain('In/last.png');
        expect(all).toContain('In/129.png');
    });
    it('finds the parts the app writes', () => {
        const text = 'a\n<!-- aio:meeting-minutes -->\n![[x.png]]\n<!-- /aio:meeting-minutes -->\nb';
        expect(appRanges(text)).toHaveLength(1);
        expect(appRanges('<!-- aio:meeting-minutes -->\nno end')).toEqual([]);
        const broken = '<!-- aio:meeting-minutes -->\n'.repeat(20_000);
        const from = performance.now();
        expect(appRanges(broken)).toEqual([]);
        expect(performance.now() - from).toBeLessThan(500);
    });
});

describe('a picture of an attendee list', () => {
    it('reads the people under the headings and nobody from the meeting text above', () => {
        const text = 'Weekly review\nBudget | Plans\nAnna Berg and Bo Lund agreed the plan in June.\nTracking\nOrganiser\nBerg, Anna | Sent on Thursday, 17/12/2026 at 13:58\nAttendees\nAccepted: 1\nBL | Lund, Bo | Required\nDidn\'t respond: 1\nCE | Ek, Cleo | Required';
        const names = attendeesIn(text).map((r) => r.name);
        expect(names).toEqual(expect.arrayContaining(['Bo Lund', 'Cleo Ek']));
        expect(names).not.toContain('Weekly review');
    });
    it.each([
        ['a slide with owners', 'Plan 2027\n# | Action | Lead\n1 | Pricing | Anna Berg\n2 | Service | Bo Lund'],
        ['a slide', 'People matter\nOur values\nTeamwork'],
        ['an empty picture', ''],
        ['one name only', 'Required\nAnna Berg'],
    ])('is not found in %s', (_name, text) => { expect(attendeesIn(text)).toEqual([]); });
});

describe('text files', () => {
    const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);
    const read = (name: string, b: Uint8Array) => readDocument(name, b, { notes: false, hidden: false }, {} as never);
    it('cuts Markdown at its headings and leaves its properties out', () => {
        expect(textSections('md', '---\nsecret: 1\n---\nIntro\n## Costs\nTen\n')).toEqual([{ title: '', text: 'Intro' }, { title: 'Costs', text: 'Ten' }]);
        expect(textSections('md', '## A\n~~~sh\n# not a heading\n~~~\n')).toEqual([{ title: 'A', text: '~~~sh\n# not a heading\n~~~' }]);
    });
    it('reads txt, md and csv', async () => {
        for (const name of ['a.txt', 'a.md', 'a.CSV']) expect(await read(name, bytes('Name,Cost\nPump,10'))).toMatchObject({ ok: true, value: { kind: 'text', places: [{ n: 1 }] } });
    });
    it('reads what Windows programs write', async () => {
        const utf16 = Uint8Array.from([0xff, 0xfe, ...[...'Käse'].flatMap((c) => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8])]);
        expect(await read('a.txt', utf16)).toMatchObject({ value: { places: [{ parts: [{ text: 'Käse' }] }] } });
        expect(await read('a.csv', Uint8Array.from([0x4b, 0xe4, 0x73, 0x65]))).toMatchObject({ value: { places: [{ parts: [{ text: 'Käse' }] }] } });
    });
    it('refuses noise and an empty file', async () => {
        expect(await read('a.txt', Uint8Array.from([1, 0, 2, 0, 3]))).toMatchObject({ ok: false, error: 'meeting-docs-unreadable' });
        expect(await read('a.txt', bytes(' \n'))).toMatchObject({ ok: false, error: 'meeting-docs-no-text' });
    });
    it('cuts a long file into parts and loses nothing', () => {
        const rows = Array.from({ length: 900 }, (_, i) => `row ${i},value`);
        const parts = textSections('csv', rows.join('\n'));
        expect(parts.length).toBeGreaterThan(2);
        expect(parts.flatMap((p) => p.text.split('\n'))).toEqual(rows);
    });
});

it('the line stands under the title of the note', () => {
    expect(titleLine(['---', 'a: 1', '---', '', '# Review', '## Actions'])).toBe(4);
    expect(titleLine(['## Actions'])).toBe(-1);
});
