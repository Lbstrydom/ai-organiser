/** Invariant 8 (every reading row stands exactly once) and 11 (an information note has no Decided, Still open or Actions). Invented. */
import { describe, expect, it } from 'vitest';
import { buildLevels, type LevelsInput } from '../src/services/meetingPipeline/levelsBuild';
import { lintLevels, renderLevelsBody } from '../src/services/meetingPipeline/levelsRender';
import type { BriefInput, Row } from '../src/services/meetingPipeline/execBrief';
import type { MeetingAction } from '../src/services/meetingPipeline/meetingNoteFormat';

const SAID: Array<[Row['kind'], string]> = [
    ['decision', 'The hedge will be planted along the eastern wall in spring'],
    ['question', 'Nobody knows who pays for the irrigation water'],
    ['inform-point', 'The nursery quoted 450 euros for forty hawthorn plants'],
    ['risk', 'Heavy clay soil near the gate may drown young roots'],
    ['inform-point', 'The village hall is booked for the harvest supper'],
    ['action', 'Order the hawthorn plants from the nursery'],
    ['later', 'The pond design waits until autumn'],
];
const LINES = SAID.map(([, text], i) => ({ at: (i + 1) * 100, speaker: 'Anna Berg', text: `${text}.` }));
const clock = (i: number): string => `0${Math.floor(((i + 1) * 100) / 60)}:${String(((i + 1) * 100) % 60).padStart(2, '0')}`;
const ROWS: Row[] = SAID.map(([kind, text], i) => ({ id: `${({ decision: 'D', question: 'Q', 'inform-point': 'P', risk: 'R', action: 'A', later: 'F' } as Record<string, string>)[kind]}${i}`, kind, text, at: clock(i), ...(kind === 'action' ? { owner: 'Ben' } : {}) }));
const ACTIONS: MeetingAction[] = ROWS.filter((r) => r.kind === 'action').map((r) => ({ text: r.text, owner: 'Ben', at: r.at, evidence: { state: 'agreed', ownerGround: 'promised', quote: r.text, at: r.at! } }));
const INPUT: BriefInput = { rows: ROWS, later: [], agenda: [], header: { attendees: ['Anna Berg'], apologies: [], documents: [] }, checks: '', shape: '', reader: ['Anna Berg'] };

let n = 0;
const render = (kind: 'levels' | 'info', told: number[]): { body: string; layout: 'levels' | 'info' } => {
    const reply = { topics: told.length === 0 ? [] : [{ title: 'Matters', at: clock(told[0]), bullets: told.map((i) => ({ lead: '', text: `${SAID[i][1]}.`, at: clock(i) })) }] };
    const x: LevelsInput = { input: INPUT, source: { actionIds: ACTIONS.map(() => 'A5'), unsure: [], briefParts: [] }, actions: ACTIONS, lines: LINES, kind, day: '2027-01-12' };
    const made = buildLevels(x, reply);
    if (!made.ok) throw new Error(made.error);
    const layout = made.value.brief.levels!.kind;
    return { layout, body: renderLevelsBody({ kind: 'meeting', layout, brief: made.value.brief, actions: made.value.actions }, { writeId: 'w1', myNames: ['Anna Berg'], newId: () => `a${String(n++).padStart(5, '0')}` }) };
};

/** Every set of rows the topics could tell, the empty one included */
const SUBSETS = Array.from({ length: 1 << SAID.length }, (_, mask) => SAID.map((_s, i) => i).filter((i) => mask & (1 << i)));

describe('every row of the reading stands exactly once', () => {
    it('in a working note, whatever the topics tell', () => {
        for (const told of SUBSETS) {
            const { body } = render('levels', told);
            for (const [kind, text] of SAID) {
                const times = body.split(text).length - 1;
                expect(times, `${kind} with topics telling ${told.join()}:\n${body}`).toBe(1);
            }
        }
    });
});

describe('an information note', () => {
    it('has none of the working sections, asks nothing without a request, and passes its own check', () => {
        for (const told of [[], [0], [2, 3], SAID.map((_s, i) => i)]) {
            const { body, layout } = render('info', told);
            expect(layout).toBe('info');
            expect(body).not.toMatch(/^## (Decided|Still open|Actions|Asked of you)$/m);
            expect(body).not.toMatch(/needed|No owner yet/);
            expect(body).not.toContain('- [ ]');
            expect(lintLevels(body, 'info')).toEqual([]);
        }
    });
});
