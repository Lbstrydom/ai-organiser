import { describe, expect, it } from 'vitest';
import {
    addPart, coverageLine, DOCS_CLOSE, DOCS_OPEN, findBlock, harmless, removePart, renderPart, takeDocuments, withoutDocuments, type DocPart,
} from '../src/services/meetingPipeline/meetingDocs/documentBlock';
import { lintMeetingNote } from '../src/services/meetingPipeline/meetingNoteFormat';
import { planWrite } from '../src/services/meetingPipeline/meetingNoteWriter';
import { NOTES, ID, content, options } from './helpers/meetingDocOffCases';

const part = (id: string, text = 'Start 2027', over: Partial<DocPart> = {}): DocPart => ({
    id, talk: 'aaaaaaaaaaaa', kind: 'pptx', name: `plan ${id.slice(0, 2)}.pptx`,
    coverage: { on: '2026-12-16', compared: 3, total: 4, picturesRead: 0, notRead: 0, hiddenLeftOut: 1, notesLeftOut: true },
    extracts: [{ place: 2, title: 'Rollout', lines: [{ kind: 'text', text }], said: [{ at: 760, text: 'we take the second option' }] }],
    ...over,
});
const A = 'aaaaaaaaaaaa';
const B = 'bbbbbbbbbbbb';
const note = `---\naio-meeting-id: ${ID}\n---\n# Meeting\n\n<!-- aio:meeting-glance write=w -->\nAt a glance\n<!-- /aio:meeting-glance -->\n\n## Actions\n- [ ] mine ^aio-abc123\n`;
const add = (text: string, p: DocPart, replace?: string): string => {
    const r = addPart(text, renderPart(p), p.id, replace);
    if (!r.ok) throw new Error(r.error);
    return r.value;
};

describe('the documents block', () => {
    it('stands after At a glance, before the actions, and passes the note check', () => {
        const got = add(note, part(A));
        expect(got.indexOf('<!-- /aio:meeting-glance -->')).toBeLessThan(got.indexOf(DOCS_OPEN));
        expect(got.indexOf(DOCS_CLOSE)).toBeLessThan(got.indexOf('## Actions'));
        expect(got).toContain('## From the documents\n\nText copied from files. It was not necessarily said in the meeting.');
        expect(got).toContain('> [!aio-document] Slide 2 · Rollout\n> On the slide: Start 2027\n> Possibly meant at 12:40: "we take the second option"');
        expect(got).toContain('Compared on 2026-12-16 with 3 of 4 slides. Left out: 1 hidden slide, speaker notes.');
        expect(lintMeetingNote(got)).toEqual([]);
        expect(withoutDocuments(got)).toBe(note);
        expect(coverageLine('pptx', { on: 'd', compared: 60, total: 180, picturesRead: 6, notRead: 1, hiddenLeftOut: 0, notesLeftOut: false }))
            .toBe('Compared on d with 60 of 180 slides, those closest to the talk. 6 pictures were read by AI. Not read: 1 picture or chart.');
    });

    it('makes hostile text harmless', () => {
        const hostile = '[[x]] ![[y]] #tag %%c%% <b> <% tp %> $1$ ^blk key:: v http://a.example www.a.example a@b.example\n- [ ] task\n<!-- aio:meeting-docs -->';
        const got = add(note, part(A, hostile, { name: '<!-- /aio:meeting-doc -->.pptx' }));
        const inside = got.slice(got.indexOf(DOCS_OPEN), got.indexOf(DOCS_CLOSE));
        for (const bad of ['[[', '![', ' #tag', '%%', '<b>', '<%', '://', ' www.', 'a@b', 'key::']) expect(inside).not.toContain(bad);
        expect(inside).not.toMatch(/^\s*- \[ \]/m);
        expect(findBlock(got.split('\n'))).toMatchObject({ state: 'ok', parts: [{ changed: false }] });
        expect(lintMeetingNote(got)).toEqual([]);
        expect(harmless('a\r\nb')).toBe('a / b');
    });

    it('adds, replaces and removes parts, leaving every other byte', () => {
        const one = add(note, part(A));
        const two = add(one, part(B, 'Other'));
        expect(two.replace(`\n\n${renderPart(part(B, 'Other'))}`, '')).toBe(one);
        const again = add(two, part(A, 'New words'));
        expect(again).toBe(two.replace(renderPart(part(A)), renderPart(part(A, 'New words'))));
        const replaced = add(two, part('cccccccccccc'), B);
        expect(findBlock(replaced.split('\n'))).toMatchObject({ state: 'ok', parts: [{ id: A }, { id: 'cccccccccccc' }] });
        const back = removePart(two, B);
        expect(back).toMatchObject({ ok: true, value: one });
        expect(removePart(one, A)).toMatchObject({ ok: true, value: note });
    });

    it('keeps a renamed file link in a replaced part, and Windows line ends', () => {
        const linked = add(note, part(A, 'x', { link: 'Docs/plan.pptx' }));
        const renamed = linked.replace('[[Docs/plan.pptx|', '[[Docs/plan v2.pptx|');
        expect(add(renamed, part(A, 'y', { link: 'Docs/plan.pptx' }))).toContain('[[Docs/plan v2.pptx|');
        const crlf = add(note.replace(/\n/g, '\r\n'), part(A));
        expect(crlf.replace(/\r\n/g, '')).not.toContain('\n');
        expect(findBlock(crlf.split(/\r?\n/))).toMatchObject({ state: 'ok', parts: [{ changed: false }] });
    });

    it('never touches what the person changed', () => {
        const one = add(note, part(A));
        const edited = one.replace('Start 2027', 'Start 2028');
        expect(addPart(edited, renderPart(part(A, 'z')), A)).toMatchObject({ ok: false, error: 'meeting-docs-block-changed' });
        expect(removePart(edited, A)).toMatchObject({ ok: false, error: 'meeting-docs-block-changed' });
        const above = one.replace('### plan', 'My remark above the name.\n### plan');
        expect(removePart(above, A)).toMatchObject({ ok: false, error: 'meeting-docs-block-changed' });
        const odd = add(note, part(B, 'x', { link: 'Docs/a\n<!-- aio:meeting-docs -->.pptx' }));
        expect(findBlock(odd.split('\n'))).toMatchObject({ state: 'ok' });
        const own = one.replace(DOCS_CLOSE, `My own remark.\n${DOCS_CLOSE}`);
        const removed = removePart(own, A);
        if (!removed.ok) throw new Error(removed.error);
        expect(removed.value).toContain('My own remark.');
        expect(removed.value).toContain('## From the documents');
        expect(removed.value).not.toContain('<!-- aio:meeting-doc');
        for (const broken of [NOTES.broken, NOTES.doubled, one.replace('<!-- /aio:meeting-doc -->', '')]) {
            expect(addPart(broken, renderPart(part(B)), B).ok).toBe(false);
            expect(takeDocuments(broken)).toEqual({ rest: broken, block: '' });
        }
        expect(findBlock(['```', DOCS_OPEN, '```'])).toEqual({ state: 'none' });
    });
});

describe('a note without a summary yet, documents on', () => {
    const run = (text: string) => {
        const plan = planWrite(text, { meetingId: ID, kind: 'meeting' }, content(), { ...options('w1'), documents: true });
        if (plan.kind !== 'write') throw new Error(plan.kind === 'refuse' ? plan.code : plan.kind);
        return plan.text;
    };

    it('gets title, glance, block, actions, minutes, once', () => {
        const got = run(add(NOTES.untouched, part(A)));
        const order = ['# Regional plan', 'aio:meeting-glance', DOCS_OPEN, '## Actions', '## Minutes'].map((s) => got.indexOf(s));
        expect(order).toEqual([...order].sort((a, b) => a - b));
        expect(order.every((i) => i >= 0)).toBe(true);
        expect(got.split(DOCS_OPEN)).toHaveLength(2);
        expect(planWrite(got, { meetingId: ID, kind: 'meeting' }, content(), { ...options('w1'), documents: true }).kind).toBe('already');
    });

    it('keeps the person\'s own text', () => {
        expect(run(add(NOTES.edited, part(A)))).toContain('My own notes.');
    });
});
