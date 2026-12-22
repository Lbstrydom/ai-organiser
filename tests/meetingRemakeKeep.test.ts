/**
 * A remake keeps every Decided and Still open line the note still shows, unless the new reading shows the same matter there (its wording
 * then wins) or the person took the line out. The lines are read from the note itself, so a note whose stored brief is not on file keeps
 * them too; an action, a point told or a row of the detailed minutes about the same subject holds no matter; "prod" is "production"; and an
 * agenda heading is settled by a settled point under it. Every case failed before the fix. Invented meetings only.
 */
import { describe, expect, it, vi } from 'vitest';
import { logger } from '../src/utils/logger';
import { settleEvidence } from '../src/services/minutes/minutesEvidence';
import { minutesRows } from '../src/services/meetingPipeline/leanMinutes';
import { carryForward, heldBy, priorMattersOf, withoutTakenOut, type PriorMatter } from '../src/services/meetingPipeline/priorMatters';
import { tellsMatter, isStoredExecBrief } from '../src/services/meetingPipeline/execBrief';
import { sameWord } from '../src/services/meetingPipeline/execBriefFigure';
import { keepBriefIn, parseBriefStore, isExecBriefStore } from '../src/services/meetingPipeline/execBriefFinish';
import type { ExecBriefV1 } from '../src/services/meetingPipeline/execBriefShape';
import { agendaCheckLines, meetingAgendaPoints } from '../src/services/meetingPipeline/meetingDocs/agendaCheck';
import { briefInput, builtBrief } from './helpers/briefFixtures';

/** A bakery's planning call. */
const LINES = [
    { at: 0, speaker: 'Mira', text: 'Let us start with the new oven and the weekend rota.' },
    { at: 60, speaker: 'Tomas', text: 'The test kitchen keeps the sourdough starter, the shop does not get it.' },
    { at: 140, speaker: 'Mira', text: 'Flour deliveries might stop over the holidays, the mill closes for two weeks.' },
    { at: 300, speaker: 'Tomas', text: 'The ordering screen will be switched off in the live shop for now.' },
    { at: 420, speaker: 'Mira', text: 'I will call the mill about deliveries before Friday.' },
];
const RAW = {
    metadata: { title: 'Bakery', date: '2026-12-16' },
    participants: [{ name: 'Mira' }, { name: 'Tomas' }],
    agenda: [], decisions: [], risks: [], notable_points: [], open_questions: [], deferred_items: [], actions: [],
};
const reading = (raw: object = {}) => settleEvidence({ ...RAW, ...raw }, LINES, { day: '2026-12-16' });

const STARTER: PriorMatter = { kind: 'decision', text: 'The test kitchen keeps the sourdough starter; the shop does not get it.' };
const FLOUR: PriorMatter = { kind: 'risk', text: 'Flour deliveries may stop over the holidays while the mill is closed.' };
/** Grounded by an earlier reading of the same talk, in words the talk never says */
const PASTRY: PriorMatter = { kind: 'later', text: 'Seasonal pastry range (the pastry chef asked to revisit it after the busy season)' };
const OVEN: PriorMatter = { kind: 'question', text: 'Which supplier installs the new deck oven?' };
const RENT: PriorMatter = { kind: 'proposed', text: 'Rent a second oven for the weekend rush' };

/** A brief note as the brief layout renders it, with a later note and the options weighed under their lines */
const NOTE = [
    '---', 'aio-layout: brief', '---',
    '<!-- aio:meeting-glance layout=brief write=w-old -->',
    '## Bottom line', '', '- The bakery keeps its starter in the test kitchen.', '',
    '## Decided', '', `- ${STARTER.text}`, '',
    '## Still open', '',
    `- Risk: ${FLOUR.text}`,
    '  - Added 2026-12-17: the mill confirmed the closure',
    `- Put off: ${PASTRY.text}`,
    `- ${OVEN.text}`,
    '- Options weighed:',
    `  - ${RENT.text}: Pro: covers the rush; Con: costly`,
    '  - Bake overnight: Pro: no rent',
    '<!-- /aio:meeting-glance -->', '',
    '## Next steps', '', '- [ ] Call the mill about deliveries. [due:: 2026-12-18] ^aio-abc123', '',
    '## Worth knowing', '', '- The ordering screen goes off in the live shop.',
].join('\n');

describe('the earlier lines come from the note itself', () => {
    it('with no stored brief: every line of Decided and Still open, its kind from the section and its label, each option by its name', () => {
        expect(priorMattersOf(null, NOTE)).toEqual([
            STARTER, FLOUR, PASTRY, OVEN,
            { kind: 'proposed', text: RENT.text }, { kind: 'proposed', text: 'Bake overnight' },
        ]);
    });

    it('with no stored brief, a remake whose reading passes over them all keeps them all', () => {
        const prior = priorMattersOf(null, NOTE);
        const out = carryForward(reading(), prior, LINES);
        expect(out.carried).toEqual(prior);
        expect(out.dropped).toEqual([]);
        const rows = minutesRows(out.settled).map((r) => [r.kind, r.text]);
        expect(rows).toEqual(expect.arrayContaining([['decision', STARTER.text], ['risk', FLOUR.text], ['later', PASTRY.text], ['question', OVEN.text], ['proposed', RENT.text]]));
    });

    it('a stored brief is a hint: a line it rendered takes its kind and words; a line taken out is gone', () => {
        const brief = { sections: { decided: [{ id: 'D1', text: STARTER.text }], open: [{ id: 'Q1', label: 'Supplier', text: 'which one installs the oven' }], worth: [], added: [] } } as unknown as ExecBriefV1;
        const note = ['## Decided', '', `- ${STARTER.text}`, '', '## Still open', '', '- Supplier: which one installs the oven'].join('\n');
        expect(priorMattersOf(brief, note)).toEqual([STARTER, { kind: 'question', text: 'which one installs the oven' }]);
        // Without the brief, a label the brief layout never writes is part of the question
        expect(priorMattersOf(null, note)).toEqual([STARTER, { kind: 'question', text: 'Supplier: which one installs the oven' }]);
        expect(priorMattersOf(null, NOTE.replace(`- Risk: ${FLOUR.text}\n`, ''))).not.toContainEqual(FLOUR);
    });
});

describe('nesting in Decided and Still open is by indent within the section', () => {
    it('a whole list indented by two or three spaces keeps every line', () => {
        for (const pad of ['  ', '   ']) {
            const note = ['## Decided', '', `${pad}- ${STARTER.text}`, '', '## Still open', '', `${pad}- Risk: ${FLOUR.text}`, `${pad}- ${OVEN.text}`].join('\n');
            expect(priorMattersOf(null, note)).toEqual([STARTER, FLOUR, OVEN]);
        }
    });
    it('a mixed list keeps the lines under their parent: options under Options weighed, a later note under its line', () => {
        const note = [
            '## Still open', '',
            '  - Options weighed:',
            `      - ${RENT.text}: Pro: covers the rush`,
            '        - Added 2026-12-17: the rental firm is booked out',
            '      - Bake overnight:',
            `  - Risk: ${FLOUR.text}`,
            '     - Added 2026-12-17: the mill confirmed the closure',
            `  - ${OVEN.text}`,
        ].join('\n');
        expect(priorMattersOf(null, note)).toEqual([{ kind: 'proposed', text: RENT.text }, { kind: 'proposed', text: 'Bake overnight' }, FLOUR, OVEN]);
        // Each section finds its own least indent
        const two = `## Decided\n\n    - ${STARTER.text}\n\n## Still open\n\n- Risk: ${FLOUR.text}\n  - a later note\n`;
        expect(priorMattersOf(null, two)).toEqual([STARTER, FLOUR]);
    });
});

describe('only a Decided or Still open line of the new reading holds an earlier matter', () => {
    it('an action naming the same subject does not take the place of a Still open risk', () => {
        const fresh = reading({ actions: [{ text: 'Call the mill about flour deliveries over the holidays.', owner: 'Mira', due_date: '2026-12-18', quote: 'I will call the mill about deliveries', source_timecodes: ['07:00'], state: 'agreed', weight: 'main' }] });
        expect(heldBy(FLOUR.text, minutesRows(fresh).map((r) => r.text))).toBe(true);
        const out = carryForward(fresh, [FLOUR], LINES);
        expect(out.carried).toEqual([FLOUR]);
        expect(minutesRows(out.settled).filter((r) => r.kind === 'risk').map((r) => r.text)).toEqual([FLOUR.text]);
    });

    it('a point told about the same subject (Worth knowing or Also discussed) holds no matter either', () => {
        const fresh = reading({ notable_points: [{ text: 'The test kitchen keeps the sourdough starter and the shop does not get it.' }] });
        expect(carryForward(fresh, [STARTER], LINES).carried).toEqual([STARTER]);
    });

    it('the same matter in Decided or Still open of a new reading of other talk: its wording wins, and the earlier line is not added', () => {
        const fresh = reading({ risks: [{ text: 'The mill closes for two weeks, so flour deliveries might stop over the holidays.' }] });
        expect(carryForward(fresh, [FLOUR], LINES, { talkChanged: true })).toEqual({ settled: fresh, carried: [], dropped: [], replaced: 0 });
    });

    it('the same matter in a new reading of the same talk: the earlier line stays as it was, and the new row goes', () => {
        const fresh = reading({ risks: [{ text: 'The mill closes, so flour deliveries might stop over the holidays.' }] });
        const out = carryForward(fresh, [FLOUR], LINES);
        expect(out).toMatchObject({ carried: [FLOUR], replaced: 1 });
        expect(minutesRows(out.settled).filter((r) => r.kind === 'risk' && r.text !== '').map((r) => r.text)).toEqual([FLOUR.text]);
    });

    it('a new row of the same matter that says more (here how long) stays beside the earlier line', () => {
        const longer = 'The mill closes for two weeks, so flour deliveries might stop over the holidays.';
        const out = carryForward(reading({ risks: [{ text: longer }] }), [FLOUR], LINES);
        expect(out).toMatchObject({ carried: [FLOUR], replaced: 0 });
        expect(minutesRows(out.settled).filter((r) => r.kind === 'risk' && r.text !== '').map((r) => r.text)).toEqual([longer, FLOUR.text]);
    });

    it('"prod" is "production": the same decision in both words is one matter, never shown twice', () => {
        expect(sameWord('prod', 'production')).toBe(true);
        expect(sameWord('configs', 'configuration')).toBe(true);
        expect(sameWord('dev', 'developer')).toBe(false);
        const earlier: PriorMatter = { kind: 'decision', text: 'Ordering mode will be disabled in production.' };
        const fresh = reading({ decisions: [{ text: 'The ordering function will be disabled in prod.', quote: 'switched off in the live shop', source_timecodes: ['05:00'], state: 'agreed', made: 'here' }] });
        expect(tellsMatter(earlier.text, 'The ordering function will be disabled in prod.')).toBe(true);
        expect(carryForward(fresh, [earlier], LINES, { talkChanged: true }).carried).toEqual([]);
        // The same talk: the earlier line is kept, and the decision in other words is not shown beside it
        const same = carryForward(fresh, [earlier], LINES);
        expect(same).toMatchObject({ carried: [earlier], replaced: 1 });
        expect(minutesRows(same.settled).filter((r) => r.kind === 'decision').map((r) => r.text)).toEqual([earlier.text]);
    });
});

describe('the talk is checked again only when it changed', () => {
    it('unchanged (or unknown): a line the talk does not hold word for word is kept; changed: it is dropped', () => {
        expect(carryForward(reading(), [PASTRY], LINES).carried).toEqual([PASTRY]);
        expect(carryForward(reading(), [PASTRY], LINES, { talkChanged: false }).carried).toEqual([PASTRY]);
        expect(carryForward(reading(), [PASTRY], LINES, { talkChanged: true })).toMatchObject({ carried: [], dropped: [PASTRY] });
    });

    it('the brief keeps what the talk was, and a stored brief with a malformed one is not valid', () => {
        const rows = [{ id: 'D1', kind: 'decision' as const, text: STARTER.text }];
        const heard = 'ab'.repeat(32);
        const brief = builtBrief(briefInput(rows, { heard }), null);
        expect(brief.heard).toBe(heard);
        expect(builtBrief(briefInput(rows), null)).not.toHaveProperty('heard');
        expect(isStoredExecBrief({ ...brief, heard: 'not a hash' })).toBe(false);
    });
});

describe('the brief store loses only a brief that is not valid', () => {
    const good = builtBrief(briefInput([{ id: 'D1', kind: 'decision', text: STARTER.text }]), null);
    const text = JSON.stringify({ v: 1, meetingId: 'm1', briefs: [{ writeId: 'w2', brief: { v: 9 } }, { writeId: 'w1', brief: good }, { writeId: '', brief: good }] });
    it('reads the store without the bad entry, where it used to discard every brief', () => {
        expect(isExecBriefStore(JSON.parse(text))).toBe(false);
        expect(parseBriefStore(text, 'm1')).toEqual({ v: 1, meetingId: 'm1', briefs: [{ writeId: 'w1', brief: good }] });
        expect(parseBriefStore(text, 'm2')).toBeNull();
        expect(parseBriefStore('{"v":1', 'm1')).toBeNull();
    });
    it('a new brief kept beside a bad entry keeps the good ones too', async () => {
        const disk = new Map<string, string>([['d/m1.json', text]]);
        const files = { exists: async (p: string) => p === 'd' || disk.has(p), read: async (p: string) => disk.get(p)!, write: async (p: string, t: string) => { disk.set(p, t); }, mkdir: async () => undefined };
        await keepBriefIn(files, 'd', 'd/m1.json', 'm1', 'w3', good);
        expect(JSON.parse(disk.get('d/m1.json')!).briefs.map((b: { writeId: string }) => b.writeId)).toEqual(['w3', 'w1']);
    });
});

describe('an agenda heading is settled by a settled point under it', () => {
    const AGENDA = ['Ordering', 'Oven', 'Switch the ordering screen off in the live shop until the new menu is ready', 'Agree the oven supplier'];
    it('a heading no item names, whose words all stand in a settled point, is settled; one under an open point is not', () => {
        const points = meetingAgendaPoints(AGENDA, [{ kind: 'decision', agenda: 3 }, { kind: 'question', agenda: 4 }], [{ point: 1, discussed: true, at: '05:00' }, { point: 2, discussed: true, at: '00:10' }]);
        expect(points.map((p) => p.state)).toEqual(['settled', 'discussed', 'settled', 'open']);
        expect(agendaCheckLines(points, [])).toEqual(['2 of 4 agenda points settled', '- Oven: discussed, nothing recorded (00:10)', '- Agree the oven supplier: not agreed']);
    });
    it('a point with an item of its own keeps its own state, and a longer point is never settled by a shorter one', () => {
        const points = meetingAgendaPoints(['Ordering screen', 'Ordering', 'Switch the ordering screen off'], [{ kind: 'question', agenda: 1 }, { kind: 'decision', agenda: 2 }]);
        expect(points.map((p) => p.state)).toEqual(['open', 'settled', 'unsure']);
    });
});

describe('round 2: a line taken out while the remake ran, the heading rule, the store log', () => {
    const rows = [
        { id: 'D1', kind: 'decision' as const, text: STARTER.text },
        { id: 'R1', kind: 'risk' as const, text: FLOUR.text },
        { id: 'Q1', kind: 'question' as const, text: OVEN.text },
    ];
    const brief = builtBrief(briefInput(rows), { title: '', bullets: [{ text: 'The mill may close over the holidays.', ids: ['R1'] }], worth: [] } as never);
    const before = ['## Decided', '', `- ${STARTER.text}`, '', '## Still open', '', `- Risk: ${FLOUR.text}`, `- ${OVEN.text}`].join('\n');
    it('a line the note no longer shows at the write is not written back, and a Bottom line bullet resting on it goes too', () => {
        expect(brief.bottom).toEqual([{ text: 'The mill may close over the holidays.', ids: ['R1'], by: 'model' }]);
        expect(withoutTakenOut(brief, before, before)).toBe(brief);
        // Changed elsewhere, nothing taken out: the same brief
        expect(withoutTakenOut(brief, before, `${before}\n\nMy own line.`)).toBe(brief);
        const now = before.replace(`- Risk: ${FLOUR.text}\n`, '');
        const out = withoutTakenOut(brief, before, now);
        expect(out.sections.open.map((l) => l.text)).toEqual([OVEN.text]);
        expect(out.sections.decided.map((l) => l.text)).toEqual([STARTER.text]);
        expect(out.bottom).toHaveLength(1);
        expect(out.bottom[0].by).toBe('code');
        expect(isStoredExecBrief(out)).toBe(true);
    });
    it('the heading rule never settles a point the reading said was not talked about, and matches whole words only', () => {
        const AGENDA = ['Ordering', 'Order', 'Switch the ordering screen off in the live shop'];
        const points = meetingAgendaPoints(AGENDA, [{ kind: 'decision', agenda: 3 }], [{ point: 1, discussed: false, at: '' }, { point: 2, discussed: true, at: '00:10' }]);
        expect(points.map((p) => p.state)).toEqual(['not-discussed', 'discussed', 'settled']);
    });
    it('a store entry left out is logged; reading it writes nothing', () => {
        const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
        const text = JSON.stringify({ v: 1, meetingId: 'm1', briefs: [{ writeId: 'w2', brief: { v: 9 } }, { writeId: 'w1', brief }] });
        expect(parseBriefStore(text, 'm1')?.briefs.map((b) => b.writeId)).toEqual(['w1']);
        expect(warn).toHaveBeenCalledWith('MeetingPipeline', expect.stringContaining('1 stored brief'));
        warn.mockClear();
        expect(parseBriefStore(JSON.stringify({ v: 1, meetingId: 'm1', briefs: [{ writeId: 'w1', brief }] }), 'm1')).not.toBeNull();
        expect(warn).not.toHaveBeenCalled();
        warn.mockRestore();
    });
});
