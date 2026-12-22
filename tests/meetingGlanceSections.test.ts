/**
 * The sections meeting summary (glance v2): parsing, grounding, safety, order, storage and rendering.
 */
import { describe, expect, it } from 'vitest';
import { ok } from '../src/core/result';
import { generateMeetingContent, type GenerateMeetingPorts } from '../src/services/meetingPipeline/generateMeetingContent';
import { SECTIONS_OUT_CHARS, isGlanceV2, isSafeText, type GlanceV2 } from '../src/services/meetingPipeline/glanceSections';
import { groundValue, parseSections, quantitiesIn, safeText } from '../src/services/meetingPipeline/glanceSectionsParse';
import { lintMeetingNote, renderGlance, renderNoteBody, type MeetingContent } from '../src/services/meetingPipeline/meetingNoteFormat';
import { replaceOwnedBlocks } from '../src/services/meetingPipeline/meetingNoteWriter';
import { parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { isNoteContent } from '../src/services/meetingPipeline/processingRuntime';
import { buildMeetingGlancePrompt, buildMeetingSectionsPrompt } from '../src/services/prompts/meetingGlancePrompts';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';

const lines: TranscriptLine[] = [
    { at: 10, speaker: 'Louis (Speaker 1)', text: 'Welcome, this is the Bolivia delivery review.' },
    { at: 190, speaker: 'Speaker 2', text: 'The committed window was 2028-2029 but the best indication is now 2030.' },
    { at: 340, speaker: 'Randa (Speaker 3)', text: 'The total requirement is 140 MW and fuel costs 70 EUR per unit.' },
    { at: 400, speaker: 'Randa (Speaker 3)', text: 'The sponsors believe they can find financial solutions, but could no longer deliver the plant physically on the schedule promised.' },
    { at: 500, speaker: 'Speaker 2', text: 'We could use interim 9L32 engines, available earlier, but they cannot convert to gas.' },
    { at: 520, speaker: 'Louis (Speaker 1)', text: 'Or phase it: 30-40 MW early. First credit committee approval, then sponsor equity.' },
    { at: 600, speaker: 'Louis (Speaker 1)', text: 'Agreed: we ask the lenders for a bridge facility.' },
];

const reply = (o: unknown): string => JSON.stringify(o);
const full = {
    title: 'Bolivia power delivery review',
    subtitle: 'Sponsors weigh delivery moving to 2030 against financing options.',
    sections: [
        { kind: 'quote', at: '06:40', text: 'could no longer deliver the plant physically on the schedule promised' },
        { kind: 'context', heading: 'Bolivia power need', tag: 'Context', at: '05:40', text: 'The plant must supply the processing facility.' },
        { kind: 'options', heading: 'Engine alternatives', tag: 'technical', at: '08:20', options: [
            { name: 'Interim 9L32 engines', pros: ['Available earlier'], cons: ['Cannot convert to gas'] },
            { name: 'Phased deployment', pros: ['30-40 MW early'], cons: [] },
        ] },
        { kind: 'figures', heading: 'Key figures', at: '05:40', figures: [
            { label: 'Total requirement', value: '140 MW', at: '05:40' },
            { label: 'Best delivery indication', from: '2028-2029', to: '2030', at: '03:10' },
        ] },
        { kind: 'sequence', heading: 'Financing sequence', tag: 'Financing', at: '08:40', steps: [{ title: 'Credit committee approval' }, { title: 'Sponsor equity', detail: 'Committed first' }] },
        { kind: 'risk', heading: 'Physical delivery shift', tag: 'Schedule risk', at: '03:10', text: 'Delivery moved beyond the committed window.' },
        { kind: 'decision', heading: 'Bridge facility', tag: 'Decision', at: '10:00', points: ['Ask the lenders for a bridge facility'] },
    ],
};

const parse = (o: unknown): NonNullable<ReturnType<typeof parseSections>> => {
    const r = parseSections(reply(o), lines);
    if (!r) throw new Error('parse returned null');
    return r;
};

describe('parsing and order', () => {
    it('keeps grounded sections, in the fixed kind order, at most five', () => {
        const r = parse(full);
        expect(r.title).toBe('Bolivia power delivery review');
        expect(r.glance.subtitle).toBe(full.subtitle);
        expect(r.glance.sections.map((s) => s.kind)).toEqual(['decision', 'risk', 'figures', 'options', 'sequence']);
        expect(r.dropped).toBeGreaterThanOrEqual(2); // the quote is never kept; context is cut by the five-section cap
        expect(isGlanceV2(r.glance)).toBe(true);
    });
    it('tags come only from the closed list; case is normalised and an unknown tag is dropped with the section kept', () => {
        const r = parse({ sections: [
            { kind: 'risk', heading: 'A', tag: 'schedule RISK', at: '03:10', text: 'x' },
            { kind: 'context', heading: 'B', tag: 'Industrial need', at: '05:40', text: 'y' },
        ] });
        const [risk, context] = r.glance.sections as Array<{ tag?: string }>;
        expect(risk.tag).toBe('Schedule risk');
        expect(context.tag).toBeUndefined();
        expect(r.dropped).toBe(1);
    });
    it('an unknown kind, a section whose time is not in the transcript, or a list below its minimum is dropped', () => {
        const r = parse({ sections: [
            { kind: 'mood', heading: 'x', at: '03:10', text: 'x' },
            { kind: 'risk', heading: 'Late', at: '59:00', text: 'x' },
            { kind: 'options', heading: 'One option', at: '08:20', options: [{ name: 'Interim 9L32 engines', pros: [], cons: [] }] },
            { kind: 'sequence', heading: 'One step', at: '08:40', steps: [{ title: 'Approval' }] },
            { kind: 'context', heading: 'Kept', at: '00:10', text: 'Kept text' },
        ] });
        expect(r.glance.sections.map((s) => s.kind)).toEqual(['context']);
        expect(r.dropped).toBe(4);
    });
    it('nothing usable is null (the generation error path); a subtitle alone is kept', () => {
        expect(parseSections('not json', lines)).toBeNull();
        expect(parseSections(reply({ sections: [{ kind: 'risk', heading: 'x', at: '59:00', text: 'x' }] }), lines)).toBeNull();
        const r = parse({ subtitle: 'Only a subtitle', sections: [] });
        expect(r.glance).toEqual({ schemaVersion: 2, subtitle: 'Only a subtitle', sections: [] });
    });
    it('the total visible text stays within the budget', () => {
        const long = 'word '.repeat(60).trim();
        const r = parse({ subtitle: 'x', sections: Array.from({ length: 5 }, () => ({ kind: 'decision', heading: 'H', at: '10:00', points: [long, long, long, long] })) });
        expect(r.glance.sections.length).toBeLessThan(5);
        expect(isGlanceV2(r.glance)).toBe(true);
    });
});

describe('grounding', () => {
    it('a figure is grounded as a whole quantity: the number with its own unit, said near its time', () => {
        const window = [lines[2]];
        expect(groundValue('140 MW', window)).toBe(true);
        expect(groundValue('140 megawatts', window)).toBe(true);
        expect(groundValue('140', window)).toBe(true);
        expect(groundValue('140 EUR', window)).toBe(false); // 140 is MW, 70 is EUR: never mixed
        expect(groundValue('€70', window)).toBe(true);
        expect(groundValue('70 MW', window)).toBe(false);
        expect(groundValue('Premium', window)).toBe(false);
        expect(groundValue('2028-2029', [lines[1]])).toBe(true);
        expect(groundValue('2028-2031', [lines[1]])).toBe(false);
        expect(quantitiesIn('1,200 kW and 1.5 %')).toEqual([{ n: '1200', scale: '', unit: 'kw' }, { n: '1.5', scale: '', unit: '%' }]);
    });
    it('a sign is part of the number; a range hyphen is not a sign', () => {
        const margin = [{ at: 0, text: 'The operating margin is -5% this year, from 2028-2029.' }];
        expect(groundValue('5%', margin)).toBe(false);
        expect(groundValue('-5%', margin)).toBe(true);
        expect(groundValue('−5 %', margin)).toBe(true);
        expect(groundValue('2029', margin)).toBe(true);
        expect(groundValue('-2029', margin)).toBe(false);
        expect(groundValue('-5%', [{ at: 0, text: 'Margin is 5% now.' }])).toBe(false);
        const spaced = [{ at: 0, text: 'Delivery in 2028 - 2029, early phase 30 - 40 MW.' }];
        expect(groundValue('2028-2029', spaced)).toBe(true);
        expect(groundValue('40 MW', spaced)).toBe(true);
        expect(groundValue('-40 MW', spaced)).toBe(false);
        const tight = [{ at: 0, text: 'Early phase 30 -40 MW.' }];
        expect(groundValue('40 MW', tight)).toBe(true);
        expect(groundValue('-40 MW', tight)).toBe(false);
    });
    it('a scale word is part of the magnitude, not the unit', () => {
        const window = [{ at: 0, text: 'Financing of 140 million EUR covers 140 MW.' }];
        expect(groundValue('140 million EUR', window)).toBe(true);
        expect(groundValue('€140m', [{ at: 0, text: 'We need €140 million.' }])).toBe(true);
        expect(groundValue('€140m', [{ at: 0, text: 'We need €140 thousand.' }])).toBe(false);
        expect(groundValue('140m', [{ at: 0, text: 'The pier is 140 m long.' }])).toBe(true);
        expect(groundValue('140m', [{ at: 0, text: 'We need €140 million.' }])).toBe(false);
        expect(groundValue('140 million MW', window)).toBe(false);
        expect(groundValue('140 EUR', window)).toBe(false);
        expect(groundValue('140 MW', window)).toBe(true);
        expect(groundValue('140 bn EUR', window)).toBe(false);
    });
    it('a figure whose own time is given but not grounded is dropped, not moved to the section time', () => {
        const r = parse({ sections: [{ kind: 'figures', heading: 'F', at: '05:40', figures: [
            { label: 'Moved', value: '140 MW', at: '59:00' },
            { label: 'Malformed', value: '140 MW', at: 'soon' },
            { label: 'Inherited', value: '140 MW' },
        ] }] });
        expect((r.glance.sections[0] as { figures: unknown[] }).figures).toEqual([{ label: 'Inherited', at: '05:40', value: '140 MW' }]);
        expect(r.dropped).toBe(2);
    });
    it('a figure said far from its time, or a change whose end was not said, is dropped', () => {
        const r = parse({ sections: [{ kind: 'figures', heading: 'F', at: '05:40', figures: [
            { label: 'Far', value: '2030', at: '10:00' },
            { label: 'Change', from: '2028-2029', to: '2031', at: '03:10' },
            { label: 'Kept', value: '140 MW', at: '05:40' },
        ] }] });
        const figs = (r.glance.sections[0] as { figures: unknown[] }).figures;
        expect(figs).toEqual([{ label: 'Kept', at: '05:40', value: '140 MW' }]);
    });
    it('prose with a number the transcript never contains loses that field, never just the digit', () => {
        const r = parse({ subtitle: 'Delivery slips to 2035', sections: [
            { kind: 'risk', heading: 'Slip to 2035', at: '03:10', text: 'x' },
            { kind: 'decision', heading: 'Bridge', at: '10:00', points: ['Ask for 99 million', 'Ask the lenders'] },
        ] });
        expect(r.glance.subtitle).toBeUndefined();
        expect(r.glance.sections).toEqual([{ kind: 'decision', heading: 'Bridge', at: '10:00', points: ['Ask the lenders'] }]);
    });
    it('a quote is never kept, also when the transcript has its exact words', () => {
        const q = { kind: 'quote', at: '06:40', text: lines[3].text };
        const r = parse({ subtitle: 'Sponsors weigh the delivery date.', sections: [q, full.sections[6]] });
        expect(r.glance.sections.map((s) => s.kind)).toEqual(['decision']);
        expect(r.dropped).toBe(1);
        expect(parseSections(reply({ sections: [q] }), lines)).toBeNull();
    });
    it('the prompt does not ask for a quote', () => {
        expect(buildMeetingSectionsPrompt('', 'English')).not.toMatch(/"quote"/);
    });
});

describe('a time that lost its hour', () => {
    const talk: TranscriptLine[] = [
        { at: 600, speaker: 'Anna', text: 'The garden needs water, and the budget is 40 euros.' },
        { at: 1200, speaker: 'Ben', text: 'We talk about birds and the old ladder.' },
        { at: 4200, speaker: 'Anna', text: 'So the fence is painted green before the summer party.' },
        { at: 4210, speaker: 'Ben', text: 'The paint costs 900 euros.' },
        { at: 8410, speaker: 'Carla', text: 'The gate costs 75 euros.' },
    ];
    const at = (section: Record<string, unknown>, on = talk) => parseSections(reply({ title: 'Garden', subtitle: 'The garden.', sections: [section] }), on)?.glance.sections[0];
    const fence = { kind: 'decision', heading: 'Green fence', at: '10:00', points: ['The fence is painted green before the summer'] };
    const figure = (value: string, when: string) => ({ kind: 'figures', heading: 'Costs', at: '10:00', figures: [{ label: 'Cost', value, at: when }] });

    it('a section stands where its words were said', () => {
        expect(at(fence)?.at).toBe('1:10:00');
        expect(at({ ...fence, at: '0:10:00' })?.at).toBe('1:10:00');
    });

    it('a section keeps its time when the words do not clearly point elsewhere', () => {
        expect(at({ kind: 'context', heading: 'Garden', at: '10:00', text: 'The garden needs water.' })?.at).toBe('10:00');
        expect(at({ kind: 'context', heading: 'Plans', at: '20:00', text: 'A fence.' })?.at).toBe('20:00');
        // Words that do not end up in the note have no say
        expect(at({ kind: 'context', heading: 'Garden', at: '10:00', text: 'The garden needs water.', source_text: 'So the fence is painted green before the summer party.' })?.at).toBe('10:00');
        expect(at({ ...fence, at: '1:10:00' })?.at).toBe('1:10:00');
        expect(at(fence, talk.slice(0, 2))?.at).toBe('10:00');
    });

    it('a figure said an hour later is kept, with its real time, when only one hour fits', () => {
        expect(at(figure('900 euros', '10:10'))).toMatchObject({ figures: [{ value: '900 euros', at: '1:10:10' }] });
        expect(at(figure('40 euros', '10:10'))).toMatchObject({ figures: [{ value: '40 euros', at: '10:10' }] });
        expect(at(figure('900 euros', '10:10'), [...talk, { at: 7810, speaker: 'Ben', text: 'Yes, 900 euros.' }])).toBeUndefined();
        expect(at(figure('75 euros', '1:10:10'))).toBeUndefined();
    });
});

describe('a time that lost its hour, in a minute where nobody spoke', () => {
    const talk: TranscriptLine[] = [
        { at: 1200, speaker: 'Ben', text: 'We talk about birds and the old ladder.' },
        { at: 4200, speaker: 'Anna', text: 'So the fence is painted green before the summer party, for 900 euros.' },
    ];
    const at = (section: Record<string, unknown>) => parseSections(reply({ title: 'Garden', subtitle: 'The garden.', sections: [section] }), talk)?.glance.sections[0];

    it('is corrected when the words or the amount say so, else the section goes', () => {
        expect(at({ kind: 'decision', heading: 'Green fence', at: '10:00', points: ['The fence is painted green'] })?.at).toBe('1:10:00');
        expect(at({ kind: 'decision', heading: 'A pond', at: '10:00', points: ['The pond is dug'] })).toBeUndefined();
        expect(at({ kind: 'figures', heading: 'Costs', at: '20:00', figures: [{ label: 'Cost', value: '900 euros', at: '10:00' }] })).toMatchObject({ figures: [{ at: '1:10:00' }] });
        expect(at({ kind: 'figures', heading: 'Costs', at: '20:00', figures: [{ label: 'Cost', value: '800 euros', at: '10:00' }] })).toBeUndefined();
        expect(at({ kind: 'decision', heading: 'Green fence', at: 'soon', points: ['The fence is painted green'] })).toBeUndefined();
    });
});

describe('text that runs long', () => {
    it('a heading a little over the asked length is kept whole; a far longer one ends in an ellipsis at a word', () => {
        const heading = 'Competition squeezes mid-size plants and supply is tight until 2030';
        expect(heading.length).toBeGreaterThan(60);
        const r = parse({ sections: [{ kind: 'risk', heading, at: '03:10', text: 'Delivery moved.' }] });
        expect(r.glance.sections[0]).toMatchObject({ heading });
        const cut = safeText('supply stays tight '.repeat(20), 100, true);
        expect(cut).toMatch(/(?:supply|stays|tight)…$/);
        expect(cut.length).toBeLessThanOrEqual(100);
        expect(isSafeText(cut, true)).toBe(true);
    });
    it('text over the bound ends at its last whole sentence when that keeps at least half', () => {
        expect(safeText('The first sentence is here. The second one runs on', 40)).toBe('The first sentence is here.');
        expect(safeText('Short. The second one runs on and on', 24)).toBe('Short. The second one…');
        // A word is never cut through, however early the last space is; a single word too long for the place is dropped.
        expect(safeText(`Long part ${'ab-'.repeat(20)}`, 40)).toBe('Long part…');
        expect(safeText('x'.repeat(50), 40)).toBe('');
        expect(safeText('Exactly at the bound.', 21)).toBe('Exactly at the bound.');
    });
    it('a figure value that runs long is whole, or stops at its first clause, or is dropped', () => {
        const value = (v: string, at = '05:40'): unknown => {
            const r = parseSections(reply({ sections: [
                { kind: 'figures', heading: 'F', at: '05:40', figures: [{ label: 'L', value: v, at }] },
                { kind: 'risk', heading: 'R', at: '03:10', text: 'Delivery moved.' },
            ] }), lines);
            const s = r?.glance.sections.find((x) => x.kind === 'figures');
            return s?.kind === 'figures' ? s.figures[0].value : undefined;
        };
        expect(value('140 MW, more than first planned')).toBe('140 MW, more than first planned');
        expect(value('140 MW, which is a good deal more than anyone at the table had planned for')).toBe('140 MW');
        // A range is never shortened to its first number.
        expect(value('30 - 40 MW, up from the much lower level of the year before that one', '08:40')).toBe('30 - 40 MW');
        expect(value('30 - 40 MW up from the much lower level of the year before that one', '08:40')).toBeUndefined();
        expect(value('140 MW which is a good deal more than anyone at the table had planned for')).toBeUndefined();
    });
    it('the prompt still asks for the short lengths', () => {
        const prompt = buildMeetingSectionsPrompt('', 'English');
        expect(prompt).toContain('"heading" (at most 60 characters)');
        expect(prompt).toContain('(each value at most 24 characters');
    });
});

describe('safety of model text', () => {
    it('removes structure, embeds, links, HTML and block ids; what is left passes the stored check', () => {
        const hostile = [
            'line one\nline two', '<!-- /aio:meeting-glance --> end', 'task ^aio-abc123', '- [ ] fake action', '# heading', '> quote',
            '[!note] callout', '![](https://evil.example/x.png?d=1) leak', '![[Private note]] embed', '[[Link]] here', 'see [x](https://e.x)',
            '<img src=x onerror=1> html', '**bold** run', '1. listed',
            'hide %% the rest', 'a ==highlight==', '~~struck~~', 'cost $5 or $6', 'note^[inline]', 'see [^1]', 'about #Topic here',
            '*lone star', 'ends with \\', '__init__',
        ];
        for (const h of hostile) {
            const s = safeText(h, 200);
            expect(s === '' || isSafeText(s), `${h} -> ${s}`).toBe(true);
            expect(s).not.toMatch(/<!--|-->|\^aio-|!\[|\[\[|\]\(|<img|\*|\\|\n|\[!|%%|==|~~|\$.*\$|\^\[|\[\^|(?:^|\s)#\w/);
        }
        expect(safeText('Delivery | schedule', 60, true)).toBe('Delivery / schedule');
    });
    it('a heading carrying the owned-block close marker cannot end the block early', () => {
        const r = parse({ sections: [{ kind: 'risk', heading: 'x <!-- /aio:meeting-glance --> y', at: '03:10', text: 'Delivery moved.' }] });
        const content: MeetingContent = { kind: 'meeting', glance: r.glance, actions: [], minutes: 'm' };
        const body = renderNoteBody(content, { writeId: 'w', myNames: [] });
        expect(body.match(/<!-- \/aio:meeting-glance -->/g)).toHaveLength(1);
        const note = `---\naio-meeting-id: x\n---\n\n# T\n\n${body}`;
        const again = replaceOwnedBlocks(note, renderNoteBody({ ...content, glance: { schemaVersion: 2, sections: [] , subtitle: 'New' } }, { writeId: 'w2', myNames: [] }));
        expect(again).not.toBeNull();
        expect(again!.match(/<!-- aio:meeting-glance/g)).toHaveLength(1);
    });
});

describe('stored content', () => {
    const v2 = (): GlanceV2 => parse(full).glance;
    const meeting = (glance: unknown): unknown => ({ kind: 'meeting', glance, actions: [], minutes: 'm' });
    it('a classic sidecar is still accepted; a valid v2 sidecar is accepted', () => {
        expect(isNoteContent(meeting({ keyFacts: [], options: [], nextSteps: [] }))).toBe(true);
        expect(isNoteContent(meeting(v2()))).toBe(true);
    });
    it('a hostile or malformed v2 sidecar is rejected (and so regenerated, never rendered)', () => {
        const bad: Array<(g: GlanceV2) => unknown> = [
            (g) => ({ ...g, schemaVersion: 3 }),
            () => ({ schemaVersion: 2, sections: [] }),
            (g) => ({ ...g, subtitle: 'a\nb' }),
            (g) => ({ ...g, sections: [{ kind: 'risk', heading: 'x <!-- /aio:meeting-glance -->', at: '03:10', text: 't' }] }),
            (g) => ({ ...g, sections: [{ kind: 'risk', heading: 'x', tag: 'Mood', at: '03:10', text: 't' }] }),
            (g) => ({ ...g, sections: [{ kind: 'risk', heading: 'x', at: '3:10', text: 't' }] }),
            (g) => ({ ...g, sections: [{ kind: 'risk', heading: 'x', at: '00:99', text: 't' }] }),
            (g) => ({ ...g, sections: [{ kind: 'risk', heading: 'x', at: '01:03:10', text: 't' }] }),
            (g) => ({ ...g, sections: [{ kind: 'risk', heading: 'x', at: '03:10', text: 'hidden %% comment' }] }),
            (g) => ({ ...g, sections: [{ kind: 'risk', heading: 'x #tag', at: '03:10', text: 't' }] }),
            (g) => ({ ...g, sections: [{ kind: 'risk', heading: 'x', at: '03:10', text: 't', points: ['p'] }] }),
            (g) => ({ ...g, sections: [{ kind: 'quote', at: '06:40', text: 'q' }, { kind: 'quote', at: '06:40', text: 'q' }] }),
            (g) => ({ ...g, sections: [{ kind: 'risk', heading: 'a', at: '03:10', text: 't' }, { kind: 'decision', heading: 'b', at: '10:00', points: ['p'] }] }),
            (g) => ({ ...g, sections: Array.from({ length: 6 }, () => ({ kind: 'decision', heading: 'b', at: '10:00', points: ['p'] })) }),
            (g) => ({ ...g, sections: [{ kind: 'decision', heading: 'b', at: '10:00', points: ['- [ ] task ^aio-abcdef'] }] }),
            (g) => ({ ...g, sections: [{ kind: 'context', heading: 'b', at: '10:00', text: '![x](https://evil.example/a)' }] }),
        ];
        for (const f of bad) expect(isNoteContent(meeting(f(v2())))).toBe(false);
    });
    it('stored content renders by its own version, whatever the current setting', () => {
        const classic = renderGlance({ keyFacts: [], options: [], nextSteps: [], purpose: 'P' }, 'w');
        expect(classic).toContain('[!aio-purpose] Purpose');
        const sections = renderGlance(v2(), 'w');
        expect(sections).toContain('[!aio-decision] Bridge facility · Decision');
        expect(sections).not.toContain('aio-purpose');
    });
});

describe('rendering', () => {
    const content = (): MeetingContent => ({
        kind: 'meeting', glance: parse(full).glance, minutes: '## Notes\n\n- point',
        actions: [{ text: 'Check 9L32 capacity', owner: 'Louis' }, { text: 'Update the group', owner: 'Trevor' }],
    });
    const body = (): string => renderNoteBody(content(), { writeId: 'w', myNames: ['Louis'], newId: (() => { let i = 0; return () => `id${String(i++).padStart(4, '0')}`; })() });
    it('renders the subtitle, then each section as a titled callout with a visible tag', () => {
        const md = renderGlance(parse(full).glance, 'w');
        expect(md).toBe([
            '<!-- aio:meeting-glance write=w -->', '## At a glance', '',
            'Sponsors weigh delivery moving to 2030 against financing options.', '',
            '> [!aio-decision] Bridge facility · Decision', '> - Ask the lenders for a bridge facility', '> ', '> (10:00)', '',
            '> [!aio-risk] Physical delivery shift · Schedule risk', '> Delivery moved beyond the committed window. (03:10)', '',
            '> [!aio-figures] Key figures', '> - **140 MW** · Total requirement (05:40)', '> - 2028-2029 → **2030** · Best delivery indication (03:10)', '',
            '> [!aio-options] Engine alternatives · Technical',
            '> > [!aio-option] Interim 9L32 engines', '> > - Pro: Available earlier', '> > - Con: Cannot convert to gas', '> ',
            '> > [!aio-option] Phased deployment', '> > - Pro: 30-40 MW early', '> ', '> (08:20)', '',
            '> [!aio-sequence] Financing sequence · Financing', '> 1. **Credit committee approval**', '> 2. **Sponsor equity** — Committed first', '> ', '> (08:40)',
            '<!-- /aio:meeting-glance -->', '',
        ].join('\n'));
    });
    it('a quote that an older note already stores still validates and renders', () => {
        const stored: GlanceV2 = { schemaVersion: 2, sections: [{ kind: 'quote', at: '06:40', text: lines[3].text, speaker: 'Randa' }] };
        expect(isGlanceV2(stored)).toBe(true);
        expect(renderGlance(stored, 'w')).toContain(`> [!aio-quote] In their words\n> "${lines[3].text}"\n> — Randa (06:40)\n`);
    });
    it('the whole note lints clean, and the actions parser sees only the Actions section', () => {
        const md = body();
        expect(lintMeetingNote(md)).toEqual([]);
        const parsed = parseMeetingActions(md, ['Louis'], false);
        expect(parsed.lines.map((l) => l.text)).toEqual(['Check 9L32 capacity', 'Update the group']);
    });
});

describe('generation', () => {
    const ports = (seen: { prompt?: string; max?: number }, text: string, style?: 'sections' | 'classic'): GenerateMeetingPorts => ({
        callLlm: async (prompt, maxTokens) => { seen.prompt = prompt; seen.max = maxTokens; return ok({ text, truncated: false }); },
        minutes: async () => ok({ actions: [], markdown: 'm' }),
        spokenTasks: () => [], language: 'English', inputBudgetChars: 50_000, log: () => undefined,
        ...(style ? { summaryStyle: style } : {}),
    });
    it('without a style, or with classic, the classic prompt runs unchanged', async () => {
        for (const style of [undefined, 'classic'] as const) {
            const seen: { prompt?: string } = {};
            const made = await generateMeetingContent(lines, ports(seen, '{"key_facts":[],"options":[],"next_steps":[]}', style), new AbortController().signal);
            expect(made.ok).toBe(true);
            expect(seen.prompt).toBe(buildMeetingGlancePrompt(seen.prompt!.slice(seen.prompt!.indexOf('<transcript>\n') + 13, -'\n</transcript>'.length), 'English'));
        }
    });
    it('the sections style sends the sections prompt with its derived output cap and stores a v2 glance', async () => {
        const seen: { prompt?: string; max?: number } = {};
        const made = await generateMeetingContent(lines, ports(seen, reply(full), 'sections'), new AbortController().signal);
        expect(made.ok).toBe(true);
        expect(seen.prompt).toContain('"sections"');
        expect(seen.prompt!.startsWith(buildMeetingSectionsPrompt('', 'English').slice(0, 200))).toBe(true);
        expect(seen.max).toBe(Math.ceil((SECTIONS_OUT_CHARS / 3.5) * 1.25) + 64);
        expect(made.ok && made.value.layout === undefined && 'schemaVersion' in made.value.glance && made.value.glance.schemaVersion).toBe(2);
        expect(made.ok && made.value.title).toBe('Bolivia power delivery review');
    });
    it('an unusable sections reply is the existing generation error', async () => {
        const made = await generateMeetingContent(lines, ports({}, '{"sections":[]}', 'sections'), new AbortController().signal);
        expect(made.ok ? 'ok' : made.error).toBe('plaud-process-generate-failed');
    });
});
