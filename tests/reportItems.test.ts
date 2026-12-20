import { describe, it, expect } from 'vitest';
import { readReportItems, waitingNameOf, tickDone, sanitizeInline } from '../src/services/inboxSweep/sweepReport';
import { kindOfText } from '../src/services/inboxSweep/tasksRouting';
import { legacyTaskKeys } from '../src/services/inboxSweep/sweepItemIdentity';
import { sweepLineText } from '../src/services/inboxSweep/sweepLineText';

const id = (n: number): string => `aio-${String(n).repeat(8)}-1111-1111-1111-${String(n).repeat(12)}`;
const task = (n: number, text: string, ticked = false, src = '[[0 Inbox/Call.md]]'): string => `- [${ticked ? 'x' : ' '}] ${text} (${src}) <!-- aio:task id=${id(n)} -->`;
const section = (day: string, ...lines: string[]): string => ['<!-- aio:sweep run=run-abc123 -->', `## Sweep ${day}`, ...lines, '<!-- /aio:sweep -->'].join('\n');

describe('readReportItems', () => {
    const report = ['# My report', '', section('2026-12-01', task(1, 'Waiting for Anna: the signed offer @home'), task(2, 'Waiting: old form (Anna)', true), task(3, 'Plain task', false, '[[Notes/A.md]]')), ''].join('\n');
    it('reads id, text, tick, the section day, the source and the name of a waiting line', () => {
        const r = readReportItems(report);
        expect(r.ok && r.value).toEqual([
            { id: id(1), text: 'Waiting for Anna: the signed offer', ticked: false, day: '2026-12-01', source: '0 Inbox/Call.md', waiting: { name: 'Anna' }, line: 4 },
            { id: id(2), text: 'Waiting: old form (Anna)', ticked: true, day: '2026-12-01', source: '0 Inbox/Call.md', waiting: { name: null }, line: 5 },
            { id: id(3), text: 'Plain task', ticked: false, day: '2026-12-01', source: 'Notes/A.md', waiting: null, line: 6 },
        ]);
    });
    it('skips a section without a valid date, a damaged line, and anything inside code', () => {
        const text = [section('2026-13-45', task(1, 'Waiting for A: x')), section('2026-12-02', '- [ ] no marker here', `- [ ] bad id <!-- aio:task id=aio-nope -->`, task(2, 'Waiting for B: y')), '```', section('2026-12-03', task(3, 'Waiting for C: z')), '```', '## Sweep 2026-12-04', task(4, 'outside any run marker')].join('\n');
        const r = readReportItems(text);
        expect(r.ok && r.value.map((i) => i.id)).toEqual([id(2), id(4)]);
    });
    it('a report over 2 MB is not read, and that is an error, not an empty list', () => {
        const r = readReportItems(`${'x'.repeat(2 * 1024 * 1024 + 1)}\n`);
        expect(r).toEqual({ ok: false, error: 'sweep-report-too-large' });
    });
    it('a malformed 1 MB line is read in linear time, and a good line beside it still reads', () => {
        const bad = `- [ ] ${' ([['.repeat(250_000)} <!-- aio:task id=${id(5)} -->`;
        const bad2 = `- [ ] ${' (source: '.repeat(100_000)} <!-- aio:task id=${id(6)} -->`;
        const text = section('2026-12-01', bad, bad2, task(1, 'Fine', false, '[[A.md]]'));
        const started = Date.now();
        const r = readReportItems(text);
        expect(Date.now() - started).toBeLessThan(2000);
        expect(r.ok && r.value.map((i) => i.id)).toEqual([id(1)]);
    });
    it('the forms of the line tail read as before', () => {
        const forms = section('2026-12-01', `- [ ] words (source: a note) <!-- aio:task id=${id(1)} -->`, task(2, 'x ([[odd]] y', false, '[[B|alias#h]]'), `- [ ] w ([[]]) <!-- aio:task id=${id(3)} -->`, `- [ ] w (source: a) b) <!-- aio:task id=${id(4)} -->`);
        const r = readReportItems(forms);
        expect(r.ok && r.value.map((i) => [i.id, i.text, i.source])).toEqual([[id(1), 'words', null], [id(2), 'x ([[odd]] y', 'B']]);
    });
    it('reads a CRLF report', () => {
        const r = readReportItems(report.replace(/\n/g, '\r\n'));
        expect(r.ok && r.value).toHaveLength(3);
    });
    it('a report with no section is an empty list, and that is true', () => {
        expect(readReportItems('# Nothing yet\n')).toEqual({ ok: true, value: [] });
    });
});

describe('waitingNameOf', () => {
    it('is the text between "Waiting for " and the first ": ", freed of link and escape characters', () => {
        expect(waitingNameOf('Waiting for Anna Berg: the offer')).toBe('Anna Berg');
        expect(waitingNameOf('Waiting for \\[\\[Anna\\]\\]: the offer')).toBe('Anna');
        expect(waitingNameOf('Waiting for [[People/Anna|Anna]]: the offer')).toBe('Anna');
        expect(waitingNameOf('Waiting for Anna: a: b')).toBe('Anna');
    });
    it('is nothing for the old form, an empty name or another line', () => {
        expect(waitingNameOf('Waiting: the offer (Anna)')).toBeNull();
        expect(waitingNameOf('Waiting for : x')).toBeNull();
        expect(waitingNameOf('Waiting for Anna the offer')).toBeNull();
        expect(waitingNameOf('Call Anna')).toBeNull();
    });
});

describe('every reader of a waiting line gives both forms the same kind', () => {
    const forms = ['Waiting: Sam to send the SOW (Sam)', 'Waiting for Sam: Sam to send the SOW'];
    it('the kind of a record written before kinds were stored', () => {
        for (const f of forms) expect(kindOfText(f)).toBe('waiting_for');
        expect(kindOfText('Waiting for the bus is boring')).toBe('next_action');
    });
    it('the legacy keys drop the kind prefix', () => {
        for (const f of forms) expect(legacyTaskKeys(f)).toContain('|sam to send the sow');
    });
    it('the report reader marks both as waiting; only the new one has a name', () => {
        const r = readReportItems(section('2026-12-01', task(1, forms[0]), task(2, forms[1])));
        expect(r.ok && r.value.map((i) => i.waiting)).toEqual([{ name: null }, { name: 'Sam' }]);
    });
    it('Done ticks either form by its id', () => {
        const text = section('2026-12-01', task(1, forms[0]), task(2, forms[1]));
        const out = tickDone(text, new Set([id(1), id(2)]));
        expect(out.ticked).toBe(2);
    });
});

describe('the name in a new sweep line (switch on)', () => {
    const item = (text: string, waitingOn?: string) => ({ kind: 'waiting_for' as const, text, ...(waitingOn === undefined ? {} : { waitingOn }) });
    it('with the name known: the meeting-action form', () => {
        expect(sweepLineText(item('the signed offer', 'Anna'), true)).toBe('Waiting for Anna: the signed offer');
    });
    it('the old form stays when the switch is off, whatever the name', () => {
        expect(sweepLineText(item('the signed offer', 'Anna'), false)).toBe('Waiting: the signed offer (Anna)');
        expect(sweepLineText(item('the signed offer'), false)).toBe('Waiting: the signed offer');
    });
    it('a name with a colon, over 60 characters, empty, with link characters or unknown: as before', () => {
        for (const bad of ['Anna: B', 'a'.repeat(61), '  ', '[[Anna]]', 'A\\B', 'Anna\nBerg']) expect(sweepLineText(item('x', bad), true)).toBe(`Waiting: x (${bad})`);
        expect(sweepLineText(item('x'), true)).toBe('Waiting: x');
    });
    it('only a waiting item changes; the other kinds are as they were', () => {
        expect(sweepLineText({ kind: 'next_action', text: 'Call' }, true)).toBe('Call');
        expect(sweepLineText({ kind: 'project', text: 'Launch' }, true)).toBe('Project: Launch');
        expect(sweepLineText({ kind: 'someday_maybe', text: 'Learn' }, true)).toBe('Someday: Learn');
    });
    it('the new line reads back as the same name from the report text', () => {
        const line = sweepLineText(item('send it', 'Anna Berg'), true);
        expect(waitingNameOf(sanitizeInline(line))).toBe('Anna Berg');
    });
});

describe('a literal source delimiter inside the words', () => {
    it('does not outrank the whole trailing link', () => {
        const id = 'aio-12345678-1234-1234-1234-123456789abc';
        const text = ['<!-- aio:sweep run=r1 -->', '## Sweep 2026-12-18', `- [ ] Waiting for Anna: Discuss (source: draft ([[Meetings/Anna]]) <!-- aio:task id=${id} -->`, '<!-- /aio:sweep -->'].join('\n');
        const r = readReportItems(text);
        expect(r.ok && r.value.map((x) => x.source)).toEqual(['Meetings/Anna']);
    });
});
