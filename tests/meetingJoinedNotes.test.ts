import { describe, expect, it } from 'vitest';
import { shareLabels } from '../src/commands/meetingWordExport';
import { en } from '../src/i18n/en';
import { parseMeetingDocument } from '../src/services/meetingPipeline/meetingDocument';
import { toOrderOne, toOrderTwo } from '../src/services/meetingPipeline/meetingNoteOrder';
import { buildShareCopy } from '../src/services/meetingPipeline/shareCopy';
import { selected, shareSnapshot } from '../src/services/meetingPipeline/shareVersion';
import { MINE, levelsNote } from './helpers/levelsNote';
import { keepEmbeds } from '../src/services/meetingPipeline/join/keepEmbeds';
import { archivedTasks, relink } from '../src/services/meetingPipeline/join/placeholderText';
import { suggestPlaceholders, type PlaceholderFile } from '../src/services/meetingPipeline/join/placeholders';
import { parseMyNotes } from '../src/services/meetingPipeline/noteChanges/myNotes';
import { sketchName } from '../src/services/sketch/sketchPage';

const [A, B] = ['a'.repeat(12), 'b'.repeat(12)];
const file = (first: string, second: string): string => ['---', 'aio-notes-of: m1', '---', '', '## From "One"', `%% aio-note ${A} %%`, first, `%% aio-note-end ${A} %%`, '', '## From "Two"', `%% aio-note ${B} %%`, second, `%% aio-note-end ${B} %%`, ''].join('\n');

describe('notes that joined a meeting', () => {
    it('a code block left open in one hides no task of the next', () => {
        expect(archivedTasks(file('```\nsome code', '- [ ] Buy string')).map((t) => t.text)).toEqual(['Buy string']);
    });
    it('headings and lines that begin with a tag are the person\'s words; the app\'s own headings are not', () => {
        const words = parseMyNotes(file('## Decision: take the second offer', '#budget at most 40k'))!.entries.map((e) => e.text);
        expect(words).toEqual(['Decision: take the second offer', '#budget at most 40k']);
    });
});

it('a dropped picture stays when the part it stood in is not written any more', () => {
    const minutes = '<!-- aio:meeting-minutes -->\n## Topics\n![[a.png]]\n<!-- /aio:meeting-minutes -->\n';
    expect(keepEmbeds(`# T\n\n${minutes}`, '# T\n')).toBe('# T\n\n![[a.png]]\n');
});

it('the same picture dropped twice is kept once', () => {
    const minutes = '<!-- aio:meeting-minutes -->\n![[a.png]]\n![[a.png]]\n<!-- /aio:meeting-minutes -->\n';
    expect(keepEmbeds(minutes, '# T\n')).toBe('# T\n\n![[a.png]]\n');
});

it('a link gets its new target, not a new label or title', () => {
    const original = '[costs.csv](costs.csv "costs.csv")';
    const link = { start: 0, end: original.length, original, link: 'costs.csv' };
    expect(relink(original, [link], () => ({ from: 'Inbox/costs.csv', to: null }))).toBe('[costs.csv](Inbox/costs.csv "costs.csv")');
});

it('pages of which only some were made in the call are a question, not a clear match', () => {
    const at = (h: number, m: number): number => new Date(2026, 11, 23, h, m).getTime();
    const calls = [{ meetingId: 'm1', day: '2026-12-23', start: at(10, 0), lengthMs: 3_600_000 }];
    const note = (...times: number[]): PlaceholderFile => ({ path: 'In/U.md', basename: 'U', ctime: at(10, 5), mtime: Math.max(...times), frontmatter: undefined, embeds: times.map(sketchName) });
    const sure = (...times: number[]): unknown => suggestPlaceholders([note(...times)], calls, at(18, 0))[0]?.sure;
    expect(sure(at(10, 15), at(10, 40))).toBe(true);
    expect(sure(at(10, 15), at(15, 0))).toBeUndefined();
});

it('a picture or file dropped into a note never goes out with the shared version', () => {
    const labels = shareLabels({ t: en } as never);
    const share = (text: string): string => {
        const doc = parseMeetingDocument(text, { kind: 'meeting', basename: 'Garden plans', myNames: MINE });
        if (!doc.ok) throw new Error(doc.error);
        const snap = shareSnapshot(doc.value, labels);
        const copy = buildShareCopy(selected(snap, { details: true, out: new Set() }), labels);
        return `${JSON.stringify(snap.rows)}\n${copy.html}\n${copy.plain}`;
    };
    const lines = toOrderTwo(toOrderOne(levelsNote(), MINE), MINE).split('\n');
    const before = lines.join('\n');
    let tried = 0;
    // Dropped after any line of the note's body
    for (let i = lines.indexOf('---', 1) + 1; i < lines.length; i++) {
        const text = [...lines.slice(0, i + 1), '', '![[secret-shot.png]]', '![[Folder/secret-plan.pdf|Plan]]', '![secret](In/secret.png)', '', ...lines.slice(i + 1)].join('\n');
        expect(share(text), `after line ${i}: ${lines[i]}`).not.toContain('secret');
        tried++;
    }
    expect([tried > 20, share(before).length > 200]).toEqual([true, true]);
});
