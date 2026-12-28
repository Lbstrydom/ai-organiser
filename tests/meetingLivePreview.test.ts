/** @vitest-environment happy-dom */
import { describe, it, expect } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { editorLivePreviewField } from 'obsidian';
import { meetingHiddenRanges, meetingLivePreviewExtension } from '../src/ui/meetingLivePreview';

const HEAD = '---\naio-meeting-id: 11111111-2222-4333-8444-555555555555\naio-note-type: meeting\naio-note: x ^aio-abc123\n---\n';
const BODY = [
    '# Garden review',
    '<!-- aio:meeting-glance w1 -->',
    '- [ ] Order soil [due:: 2027-01-08] [at:: 01:57] ^aio-abc123',
    '> - [ ] Call Robin [due:: needed] ^aio-def456',
    '> <!-- /aio:meeting-glance -->',
    '```',
    '<!-- aio:x --> [due:: 1] ^aio-abc123',
    '```',
    'Written as `[due:: 2027-01-08]` here',
    '<!-- aio:a --> my own words <!-- b -->',
    '<!-- my own comment -->',
    '<!-- aio-own-name Robin -->',
].join('\n');
const NOTE = HEAD + BODY;

const shown = (text: string, active: number[] = []): [string, string][] =>
    meetingHiddenRanges(text, new Set(active)).map((r) => [r.kind === 'field' ? r.label : r.kind, text.slice(r.from, r.to)]);
const lineOf = (needle: string): number => NOTE.slice(0, NOTE.indexOf(needle)).split('\n').length;

describe('what Live Preview hides of a meeting note', () => {
    it('hides marker lines, block ids and fields, and leaves properties, code and the person\'s words', () => {
        expect(shown(NOTE)).toEqual([
            ['marker', '<!-- aio:meeting-glance w1 -->'],
            ['due 2027-01-08', '[due:: 2027-01-08]'],
            ['01:57', '[at:: 01:57]'],
            ['block-id', ' ^aio-abc123'],
            ['date needed', '[due:: needed]'],
            ['block-id', ' ^aio-def456'],
            ['marker', '<!-- /aio:meeting-glance -->'],
            ['marker', '<!-- aio-own-name Robin -->'],
        ]);
        const markers = meetingHiddenRanges(NOTE, new Set()).flatMap((r) => (r.kind === 'marker' ? [r.whole] : []));
        expect(markers).toEqual([true, false, true]);
    });
    it('shows a line with the cursor as written', () => {
        const rest = shown(NOTE, [lineOf('- [ ] Order soil')]);
        expect(rest.map((r) => r[0])).toEqual(['marker', 'date needed', 'block-id', 'marker', 'marker']);
    });
    it('takes a voice note by its type and a claimed note by its id, and nothing else', () => {
        const line = '\nText ^aio-abc123';
        expect(shown(`---\naio-note-type: voice\n---${line}`)).toHaveLength(1);
        expect(shown(`---\naio-meeting-id: x\n---${line}`)).toHaveLength(1);
        for (const other of [`---\ntags: a\n---${line}`, `---\naio-note-type: other\n---${line}`, `aio-note-type: meeting${line}`]) expect(shown(other)).toEqual([]);
    });
});

describe('the Live Preview extension', () => {
    const editor = (live: boolean, doc = NOTE): EditorView => new EditorView({
        parent: document.body,
        state: EditorState.create({ doc, extensions: [(editorLivePreviewField as any).init(() => live), meetingLivePreviewExtension()] }),
    });
    it('draws the labels without changing the text', () => {
        const v = editor(true);
        expect(Array.from(v.dom.querySelectorAll('.ai-organiser-meeting-field'), (e) => e.textContent)).toEqual(['due 2027-01-08', '01:57', 'date needed']);
        expect(v.contentDOM.textContent).not.toContain('^aio-def456');
        expect(v.dom.querySelectorAll('.ai-organiser-meeting-marker-line')).toHaveLength(2);
        expect(v.state.doc.toString()).toBe(NOTE);
        v.destroy();
    });
    it('keeps a mark hidden until the person has been in the note, also with the cursor on it', () => {
        const at = NOTE.indexOf('<!-- aio-own-name');
        // The editor says it has the focus without taking it in the DOM: happy-dom reports a selection change in the middle of an
        // update, which a browser never does, and CodeMirror refuses that.
        for (const userEvent of ['select', 'input']) {
            const v = editor(true);
            Object.defineProperty(v, 'hasFocus', { get: () => true });
            const hidden = (): boolean => !v.contentDOM.textContent!.includes('aio-own-name');
            v.dispatch({ selection: { anchor: at } });
            expect(hidden()).toBe(true);
            v.dispatch(userEvent === 'select'
                ? { selection: { anchor: at + 1 }, userEvent }
                : { changes: { from: at + 1, insert: ' ' }, selection: { anchor: at + 2 }, userEvent });
            expect(hidden()).toBe(false);
            v.destroy();
        }
    });
    it('does nothing in source mode', () => {
        const v = editor(false);
        expect(v.dom.querySelector('.ai-organiser-meeting-field, .ai-organiser-meeting-marker-line')).toBeNull();
        expect(v.contentDOM.textContent).toContain('^aio-def456');
        v.destroy();
    });
});
