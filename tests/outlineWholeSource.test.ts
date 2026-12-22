/** The whole source reaches the outline prompt, in its own order, without the plugin's markings (both kinds of outline). */
import { describe, expect, it } from 'vitest';
import { buildEvidenceCatalog, buildSourceCatalog } from '../src/services/presentationIr/evidenceCatalog';
import { outlineSourceText } from '../src/services/presentationIr/outlineSourceText';
import { gatherOutlineSources } from '../src/services/chat/outlineSources';
import { buildStoryboardPrompt, summaryRoom } from '../src/services/presentationIr/storyboardPrompts';
import { ACTION_LINES, DECIDED, LAST_ACTION, NOTE_LEVELS, NOTE_TODAY, OPEN, TOPIC_LINES, TOPIC_NAMES } from './helpers/outlineMeetingNote';

const LAYOUTS = [['today', NOTE_TODAY], ['levels', NOTE_LEVELS]] as const;
const catalogueOf = (note: string) => buildEvidenceCatalog([{ ref: 'Museum.md', content: outlineSourceText(note) }]);
const solid = (s: string): string => s.replace(/\s+/g, '');

describe.each(LAYOUTS)('a meeting note in the %s layout', (_name, note) => {
    const spans = catalogueOf(note);
    const evidence = buildStoryboardPrompt('Make a presentation', spans).split('<evidence_catalog>\n').pop() ?? '';

    it('reaches the prompt whole, the last item of the long list too', () => {
        for (const line of [...DECIDED, ...OPEN, ...ACTION_LINES, ...TOPIC_LINES, LAST_ACTION]) expect(evidence).toContain(line);
    });
    it('keeps the order of the note, and each topic stands with its text', () => {
        const at = [DECIDED[0], OPEN[0], ACTION_LINES[0], TOPIC_LINES[0], TOPIC_LINES[TOPIC_LINES.length - 1]].map((l) => evidence.indexOf(l));
        expect([...at].sort((a, b) => a - b)).toEqual(at);
        for (const t of TOPIC_NAMES) expect(spans.some((s) => s.text.includes(t) && s.text.length > t.length + 10), t).toBe(true);
    });
    it('carries no marking of the plugin', () => {
        expect(evidence).not.toMatch(/aio-|aio:|plaud|::|\[ \]|\^|\.m4a|\[!|write=|\(\d+:\d\d(:\d\d)?\)|\[\[/);
    });
    it('keeps what the fields say', () => {
        expect(evidence).toContain('due 2027-01-10');
        if (_name === 'levels') expect(evidence).toContain('date needed');
    });
});

describe('outlineSourceText', () => {
    it('gives a plain text back as it is, times and quotes included', () => {
        const plain = '# Plan\n\nLunch moves to noon (12:30).\n\n> A quote that stays.\n\n- one\n- two\n';
        expect(outlineSourceText(plain)).toBe(plain);
    });
    it('keeps the fields that are not its own', () => {
        expect(outlineSourceText('- Open day [at:: the old harbour] [cost:: 1,200]')).toBe('- Open day at: the old harbour cost: 1,200');
    });
    it('stays quick on comments that never close', () => {
        const began = Date.now();
        expect(outlineSourceText(Array.from({ length: 20_000 }, () => 'a <!-- unfinished').join('\n'))).toContain('unfinished');
        expect(Date.now() - began).toBeLessThan(3000);
    });
    it('leaves fenced code alone', () => {
        const code = '```\n<!-- keep --> [due:: x] ^aio-abc123\n```\n';
        expect(outlineSourceText(code)).toBe(code);
    });
    it('gives text after a callout back to the section it stands in', () => {
        const out = outlineSourceText('## Topics\n\n> [!note]- Roof\n> - It leaks\n\nAll agreed.\n');
        expect(out.indexOf('### Roof')).toBeLessThan(out.lastIndexOf('## Topics'));
        expect(out.lastIndexOf('## Topics')).toBeLessThan(out.indexOf('All agreed.'));
    });
    it('gives text after a callout no section when it had none', () => {
        const spans = buildSourceCatalog([{ ref: 'a', content: outlineSourceText('Introduction\n\n> [!note]- Roof\n> - Repair the roof\n\nThe ferry service ends in January') }]).spans;
        expect(spans.find((s) => s.text.includes('ferry'))?.section).toBeFalsy();
        expect(spans.find((s) => s.text.includes('Repair'))?.section).toBe('Roof');
        expect(JSON.stringify(spans)).not.toContain('\\f');
    });
    it('keeps a callout without text apart from what follows it', () => {
        const spans = buildSourceCatalog([{ ref: 'a', content: outlineSourceText('Introduction\n\n> [!note]- Roof\n\nThe ferry service ends in January') }]).spans;
        expect(spans.map((s) => s.text)).toEqual(['Introduction', 'Roof', 'The ferry service ends in January']);
    });
    it('removes every comment of a line', () => {
        expect(outlineSourceText('a<!--1--> b<!--2--> c <!-- open')).toBe('a b c <!-- open');
        const began = Date.now();
        expect(outlineSourceText('x<!--c-->'.repeat(20_000))).toHaveLength(20_000);
        expect(Date.now() - began).toBeLessThan(1000);
    });
    it('stays quick on a line full of comment openings that never close', () => {
        const began = Date.now();
        outlineSourceText('<!-- unfinished '.repeat(20_000));
        expect(Date.now() - began).toBeLessThan(1000);
    });
    it('reads links and removes comments over several lines', () => {
        expect(outlineSourceText('See [[a/b|the plan]] and [[Notes/Roof]].\n<!-- one\ntwo -->\nEnd')).toBe('See the plan and Roof.\n\nEnd');
    });
});

describe('buildSourceCatalog', () => {
    it('splits a long block and loses nothing', () => {
        const list = Array.from({ length: 60 }, (_, i) => `- Point ${i} about the slipway and its many uses in spring`).join('\n');
        const oneLine = Array.from({ length: 80 }, (_, i) => `Sentence ${i} says a thing.`).join(' ');
        const noSpaces = 'x'.repeat(2000);
        for (const content of [list, oneLine, noSpaces]) {
            const { spans, leftOut } = buildSourceCatalog([{ ref: 's', content }]);
            expect(solid(spans.map((s) => s.text).join(''))).toBe(solid(content));
            expect(Math.max(...spans.map((s) => s.text.length))).toBeLessThanOrEqual(600);
            expect(leftOut).toEqual([]);
        }
        expect(buildSourceCatalog([{ ref: 's', content: oneLine }]).spans.every((s) => s.text.endsWith('.'))).toBe(true);
    });
    it('has no limit on the number of spans', () => {
        const content = Array.from({ length: 200 }, (_, i) => `Item ${i}`).join('\n\n');
        expect(buildSourceCatalog([{ ref: 's', content }]).spans).toHaveLength(200);
    });
    it('names what did not fit the budget, and nothing after it slips in', () => {
        const content = '# A\nfirst text here\n# B\nsecond text that is far too long to fit in this budget\n# C\nc';
        const { spans, leftOut } = buildSourceCatalog([{ ref: 's', content }], { maxTotalChars: 40 });
        expect(spans.map((s) => s.section)).toEqual(['A']);
        expect(leftOut).toEqual([{ ref: 's', section: 'B' }, { ref: 's', section: 'C' }]);
    });
    it('starts its ids where the caller says', () => {
        expect(buildSourceCatalog([{ ref: 's', content: 'a\n\nb' }], { firstId: 8 }).spans.map((s) => s.id)).toEqual(['e8', 'e9']);
    });
    it('keeps a heading in code out of the sections', () => {
        expect(buildSourceCatalog([{ ref: 's', content: '# A\n```\n# not a heading\n```' }]).spans.map((s) => s.section)).toEqual(['A']);
    });
});

describe('gatherOutlineSources', () => {
    it('names a source that is only a few characters over, and never quotes the cut mark', () => {
        const text = Array.from({ length: 900 }, (_, i) => `Line ${i} tells of the slipway.`).join('\n\n');
        for (const over of [1, 5, 12, 20, 40]) {
            const got = gatherOutlineSources(undefined, [{ kind: 'note', ref: 'Long.md', content: text }], text.length - over);
            expect(got.cut).toEqual(['Long.md']);
            expect(JSON.stringify(got.catalog)).not.toContain('Content truncated');
        }
        expect(gatherOutlineSources(undefined, [{ kind: 'note', ref: 'Long.md', content: text }], text.length).cut).toEqual([]);
    });
});

it('a summary never asks for more slides than the model can write', () => {
    expect(summaryRoom(10)).toBe(13);
    expect(summaryRoom(9, 10)).toBe(10);
    expect(summaryRoom(10, 10)).toBe(10);
    expect(summaryRoom(20, 10)).toBe(10);
    expect(buildStoryboardPrompt('x', [], { kind: 'summarise', targetLength: 20, maxLength: 10 })).toContain('At most 10 slides');
    expect(buildStoryboardPrompt('x', [], { kind: 'summarise', targetLength: 10, maxLength: 10 })).not.toContain('Go over it');
    expect(buildStoryboardPrompt('x', [], { kind: 'summarise', targetLength: 10 })).toContain('to 13 at most, rather than put unrelated main topics on one slide');
});
