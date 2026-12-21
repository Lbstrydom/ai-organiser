/** Speaker names on the actions a remake keeps: which headings and words change, and what never does. All names are invented. */
import { describe, expect, it } from 'vitest';
import { en } from '../src/i18n/en';
import { parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { withoutGlanceWriteId } from '../src/services/meetingPipeline/remakeActions';
import { nameKeptActions } from '../src/services/meetingPipeline/keptActionNames';

const NOTE = [
    '## Actions', '',
    '### Speaker 1', '',
    '- [x] Send the plan to Speaker 1 and Speaker 10 [due:: 2026-12-30] ^aio-aaaaaa',
    '- [ ] Ask Speaker 10 about the room (Speaker 1, Speaker 10) ^aio-bbbbbb', '',
    '### Speaker 10', '',
    '- [ ] Book the room for Speaker 10 ^aio-cccccc', '',
    '### Louis', '',
    '- [ ] Own task with Speaker 1 in it', '',
].join('\n');
const LABELS = [{ label: 'Speaker 1', name: 'Bo Lund' }, { label: 'Speaker 10', name: 'Speaker 10' }];
const rows = (t: string): ReturnType<typeof parseMeetingActions>['lines'] => parseMeetingActions(t, ['Louis'], false).lines;

describe('naming the kept actions', () => {
    it('relabels Speaker 1 only, never Speaker 10, and keeps ticks, ids and fields', () => {
        const r = nameKeptActions(NOTE, LABELS, ['Louis'], new Set());
        expect(r.headings).toBe(1);
        expect(r.text).toContain('### Bo Lund');
        expect(r.text).toContain('### Speaker 10');
        expect(r.text).toContain('- [x] Send the plan to Bo Lund and Speaker 10 [due:: 2026-12-30] ^aio-aaaaaa');
        expect(r.text).toContain('- [ ] Ask Speaker 10 about the room (Bo Lund, Speaker 10) ^aio-bbbbbb');
        expect(r.text).toContain('- [ ] Book the room for Speaker 10 ^aio-cccccc');
        // The person's own line (no block id) is left as typed
        expect(r.text).toContain('- [ ] Own task with Speaker 1 in it');
        expect(rows(r.text).map((l) => [l.blockId, l.ticked, l.due])).toEqual(rows(NOTE).map((l) => [l.blockId, l.ticked, l.due]));
    });

    it('leaves a decided action, and the heading it stands under, as it is unless the caller verified its record (it keys on both)', () => {
        const all = new Set(['aio-aaaaaa', 'aio-bbbbbb', 'aio-cccccc']);
        expect(nameKeptActions(NOTE, LABELS, ['Louis'], all).text).toBe(NOTE);
        // One decided action keeps its heading; the open one beside it still gets the name in its words
        const some = nameKeptActions(NOTE, LABELS, ['Louis'], new Set(['aio-aaaaaa'])).text;
        expect(some).toContain('### Speaker 1\n');
        expect(some).toContain('Send the plan to Speaker 1 and Speaker 10 [due:: 2026-12-30]');
        expect(some).toContain('(Bo Lund, Speaker 10)');
    });

    it('relabels a decided action that the caller verified, and says what changed for its record', () => {
        const all = new Set(['aio-aaaaaa', 'aio-bbbbbb', 'aio-cccccc']);
        const r = nameKeptActions(NOTE, LABELS, ['Louis'], all, new Set(['aio-aaaaaa', 'aio-bbbbbb']));
        expect(r.text).toContain('### Bo Lund');
        expect(r.renamed.map((x) => [x.blockId, x.before.heading, x.after.heading, x.after.text])).toEqual([
            ['aio-aaaaaa', 'Speaker 1', 'Bo Lund', 'Send the plan to Bo Lund and Speaker 10'],
            ['aio-bbbbbb', 'Speaker 1', 'Bo Lund', 'Ask Speaker 10 about the room (Bo Lund, Speaker 10)'],
        ]);
        // One decided line of the heading that is not verified keeps the whole heading
        expect(nameKeptActions(NOTE, LABELS, ['Louis'], all, new Set(['aio-aaaaaa'])).text).toContain('### Speaker 1\n');
    });

    it('joins an existing heading of that name', () => {
        const note = NOTE.replace('### Louis', '### Bo Lund\n\n- [ ] Earlier task ^aio-dddddd\n\n### Louis');
        const r = nameKeptActions(note, LABELS, ['Louis'], new Set());
        expect(r.text.match(/### Bo Lund/g)).toHaveLength(1);
        expect(rows(r.text).filter((l) => l.heading === 'Bo Lund').map((l) => l.blockId).sort()).toEqual(['aio-aaaaaa', 'aio-bbbbbb', 'aio-dddddd']);
    });

    it('is byte-identical with no names, an unnamed label, or a name that is generic', () => {
        expect(nameKeptActions(NOTE, [], ['Louis'], new Set()).text).toBe(NOTE);
        expect(nameKeptActions(NOTE, [{ label: 'Speaker 1', name: 'Speaker 1' }], ['Louis'], new Set()).text).toBe(NOTE);
        expect(nameKeptActions(NOTE, [{ label: 'Speaker 1', name: 'Speaker 2' }], ['Louis'], new Set()).text).toBe(NOTE);
    });

    it('keeps Windows line ends', () => {
        const r = nameKeptActions(NOTE.replace(/\n/g, '\r\n'), LABELS, ['Louis'], new Set());
        expect(r.text).toContain('Bo Lund and Speaker 10 [due:: 2026-12-30] ^aio-aaaaaa\r\n');
        expect(r.text.replace(/\r\n/g, '\n')).toBe(nameKeptActions(NOTE, LABELS, ['Louis'], new Set()).text);
    });
});

describe('headings are planned against the final set', () => {
    const two = ['## Actions', '', '### Speaker 1', '', '- [ ] One ^aio-aaaaaa', '', '### Speaker 2', '', '- [ ] Two ^aio-bbbbbb', ''].join('\n');
    const both = [{ label: 'Speaker 1', name: 'Bo Lund' }, { label: 'Speaker 2', name: 'Bo Lund' }];
    it('two labels confirmed to one name join under one heading', () => {
        const r = nameKeptActions(two, both, ['Louis'], new Set());
        expect(r.text.match(/^### /gm)).toHaveLength(1);
        expect(rows(r.text).map((l) => [l.blockId, l.heading])).toEqual([['aio-aaaaaa', 'Bo Lund'], ['aio-bbbbbb', 'Bo Lund']]);
    });
    it('and under an existing heading of that name', () => {
        const r = nameKeptActions(two + '\n### Bo Lund\n\n- [ ] Three ^aio-cccccc\n', both, ['Louis'], new Set());
        expect(r.text.match(/^### /gm)).toHaveLength(1);
        expect(rows(r.text).every((l) => l.heading === 'Bo Lund')).toBe(true);
    });
    it('and under an existing heading that has no action yet', () => {
        const note = ['## Actions', '', '### Speaker 1', '', '- [ ] One ^aio-aaaaaa', '', '### Bo Lund', ''].join('\n');
        const r = nameKeptActions(note, [{ label: 'Speaker 1', name: 'Bo Lund' }], ['Louis'], new Set());
        expect(r.text.match(/^### /gm)).toHaveLength(1);
        expect(rows(r.text)[0].heading).toBe('Bo Lund');
    });
    it('all labels of a text are named together', () => {
        const note = ['## Actions', '', '### Speaker 1', '', '- [ ] Speaker 1 will contact Speaker 2 ^aio-aaaaaa', ''].join('\n');
        expect(nameKeptActions(note, [{ label: 'Speaker 1', name: 'Alice' }, { label: 'Speaker 2', name: 'Bob' }], ['Louis'], new Set()).text).toContain('- [ ] Alice will contact Bob');
    });
});

describe('what counts as unchanged', () => {
    it('ignores the write id of the glance marker only', () => {
        const a = '<!-- aio:meeting-glance write=abc -->\nText with write=abc in it\n';
        expect(withoutGlanceWriteId(a)).toBe(withoutGlanceWriteId(a.replace('write=abc -->', 'write=xyz -->')));
        expect(withoutGlanceWriteId(a)).not.toBe(withoutGlanceWriteId(a.replace('Text with write=abc', 'Text with write=xyz')));
    });
});

describe('the notices', () => {
    it('say it plainly', () => {
        expect(en.meetingNames.upToDate).toBe('The note is up to date. Its actions were already reviewed, so they were kept as they are.');
        expect(en.meetingNames.namesInKeptActions).toBe('Speaker names were added to the kept actions.');
    });
});
