/** A line claims no firmer or other status than the talk bears out. All invented. */
import { describe, expect, it } from 'vitest';
import { settleEvidence } from '../src/services/minutes/minutesEvidence';
import { priorMattersOf } from '../src/services/meetingPipeline/priorMatters';
import { presentOwners } from '../src/services/minutes/presentOwners';
import type { BriefInput } from '../src/services/meetingPipeline/execBrief';
import { buildLevels, codeLevelsBrief } from '../src/services/meetingPipeline/levelsBuild';
import { LEVELS_HEAD } from '../src/services/prompts/meetingLevelsPrompts';
import { getStyleSystemPrompt } from '../src/services/prompts/minutesPrompts';

const LINES = [
    { at: 10, speaker: 'Anna', text: 'I have just sent the link for the hedge plants to everybody.' },
    { at: 60, speaker: 'Ben', text: 'The owners of the garden will order the pond liner from the nursery.' },
    { at: 120, speaker: 'Anna', text: 'The hedge plants and the pond liner are in the nursery price list.' },
];
const OPTS = { participants: ['Anna', 'Ben'], confirmedSpeakers: new Set(['Anna', 'Ben']), day: '2026-12-10', meaning: true, levels: true as const };
const action = (text: string, owner: string, quote: string, at: string, over: Record<string, unknown> = {}) =>
    ({ text, owner, quote, source_timecodes: [at], state: 'agreed', ...over });
const SENT = (weight: string) => action('Send the link for the hedge plants', 'Anna', 'I have just sent the link for the hedge plants', '0:10', { state: 'done', weight });

describe('not agreed only when somebody refused', () => {
    it('a proposal nobody refused is "Proposed" on the short page', () => {
        const input: BriefInput = { rows: [{ id: 'P1', kind: 'proposed', text: 'Move to a weekly call' }], later: [], agenda: [], header: { attendees: ['Anna'], apologies: [], documents: [] }, checks: '', shape: '', reader: [] };
        const m = codeLevelsBrief(input, 'levels');
        if (!m.ok) throw new Error(m.error);
        const labels = [...m.value.sections.open, ...(m.value.levels?.also ?? [])].map((l) => l.label);
        expect(labels).toEqual(['Proposed']);
    });
});

describe('done in the meeting is never "Dropped"', () => {
    it('a small one is left out, a main one is told as done', () => {
        const small = settleEvidence({ actions: [SENT('small')] }, LINES, OPTS);
        expect([small.json.actions, small.apart.dropped, small.apart.small, small.json.notable_points]).toEqual([[], [], [], []]);
        const main = settleEvidence({ actions: [SENT('main')] }, LINES, OPTS);
        expect([main.json.actions, main.apart.dropped]).toEqual([[], []]);
        expect(main.json.notable_points.map((p) => p.text)).toEqual(['Send the link for the hedge plants (done in the meeting)']);
    });
    it('a promise, or a thing with a day, is never lost as done', () => {
        const dated = settleEvidence({ actions: [{ ...SENT('small'), due_date: '2026-12-11' }] }, LINES, OPTS);
        expect(dated.json.actions).toHaveLength(1);
        const twice = settleEvidence({ actions: [{ ...SENT('small'), state: 'agreed' }, SENT('small')] }, LINES, OPTS);
        expect(twice.json.actions.length + twice.apart.small.length).toBe(1);
    });
    it('without the short page "done" is read as before', () => {
        const off = settleEvidence({ actions: [SENT('main')] }, LINES, { ...OPTS, levels: undefined });
        expect([off.json.actions.length, off.unstated]).toEqual([1, ['A1']]);
    });
    it('a proposal line is still known as one when the note is made again', () => {
        const prior = priorMattersOf(null, '<!-- aio:meeting-glance layout=levels write=w1 -->\n## Still open\n\n- Proposed: Move to a weekly call\n<!-- /aio:meeting-glance -->\n');
        expect(prior).toEqual([{ kind: 'proposed', text: 'Move to a weekly call' }]);
    });
    it('the reading is asked to tell done from taken back', () => {
        const prompt = getStyleSystemPrompt({ minutesStyle: 'standard', outputLanguage: 'English', evidence: true, levels: true } as never);
        expect(prompt).toContain('"done" (done during the meeting itself)');
        expect(prompt).not.toContain('taken back later in the meeting, or done during it');
    });
    it('the summary is asked to keep how firm the words were', () => {
        expect(LEVELS_HEAD).toContain('how firm the words were');
    });
});

describe('a role is not a person who was away', () => {
    const owned = (owner: string) => settleEvidence({ actions: [action('Order the pond liner', owner, 'will order the pond liner from the nursery', '1:00')] }, LINES, OPTS);
    it('keeps the action of a role unmarked, and still marks an absent person', () => {
        const role = presentOwners(owned('Garden owners'), ['Anna', 'Ben'], [], true);
        expect(Object.values(role.evidence).map((e) => e.away)).toEqual([undefined]);
        for (const name of ['Carla van der Berg', 'Carla dos Santos', "Carla d'Arcy", 'Carla op de Beek']) {
            const person = presentOwners(owned(name), ['Anna', 'Ben'], [], true);
            expect(Object.values(person.evidence).map((e) => e.away)).toEqual([true]);
        }
    });
});

describe('a name said letter by letter', () => {
    const input: BriefInput = { rows: [], later: [], agenda: [], header: { attendees: ['Anna', 'Ben'], apologies: [], documents: [] }, checks: '', shape: '', reader: [] };
    it('keeps its bullet lead, so the bullet is not read as part of the one above', () => {
        const spelled = [{ at: 120, speaker: 'Anna', text: 'The price from Z. Q. X. is in the nursery price list.' }];
        const m = buildLevels({ input, actions: [], source: { actionIds: [], unsure: [], briefParts: [] }, lines: spelled, day: '2026-12-10', kind: 'levels' },
            { topics: [{ title: 'Plants', at: '2:00', bullets: [{ lead: 'ZQX', text: 'The price is in the nursery list', at: '2:00' }] }] });
        if (!m.ok) throw new Error(m.error);
        expect((m.value.brief.levels?.topics ?? []).flatMap((t) => t.bullets.map((b) => b.lead))).toEqual(['ZQX']);
    });
});
