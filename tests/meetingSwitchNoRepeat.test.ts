// @vitest-environment happy-dom
/** What a live switch between the two kinds of note showed twice. Invented. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ai = vi.hoisted(() => ({ answer: (_p: string, _o: any): any => ({ success: false }) }));
vi.mock('../src/services/llmFacade', () => ({ pluginContext: () => ({}), summarizeText: async (_c: unknown, prompt: string, options: any) => ai.answer(prompt, options) }));
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: null, llm: WHO }) };
});

import { ok } from '../src/core/result';
import type { AIOrganiserSettings } from '../src/core/settings';
import type { BriefInput, Row } from '../src/services/meetingPipeline/execBrief';
import { buildLevels, withoutActionsShown, type LevelsInput } from '../src/services/meetingPipeline/levelsBuild';
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import { CHECK_HEAD } from '../src/services/prompts/meetingCheckPrompts';
import { LEVELS_HEAD } from '../src/services/prompts/meetingLevelsPrompts';
import { freeze, model, resetModel, seedMeeting } from './helpers/meetingNamesWorld';
import { rest, modelReply as reply, isWhole, firstNote as note, annasComputer as make, agendaPorts as ports } from './helpers/wholeMeetingWorld';

const LINES = [
    { at: 60, speaker: 'Anna Berg', text: 'Ben, please order the forty hedge plants from the nursery by Friday.' },
    { at: 120, speaker: 'Ben Holt', text: 'We have not settled who pays for the extra water until the meter readings are in.' },
];
const bare = (rows: Row[]): LevelsInput => {
    const input: BriefInput = { rows, later: [], agenda: [], header: { attendees: ['Anna Berg', 'Ben Holt'], apologies: [], documents: [] }, checks: '', shape: '', reader: ['Carla'] };
    return { input, actions: [], source: { actionIds: rows.filter((r) => r.kind === 'action').map((r) => r.id), unsure: [], briefParts: [] }, lines: LINES, day: '2026-12-10' };
};
const made = (rows: Row[], r: Record<string, unknown>) => { const m = buildLevels(bare(rows), r); if (!m.ok) throw new Error(m.error); return m.value.brief; };

describe('one matter, one line', () => {
    it('a matter put off is not also a question still open', () => {
        for (const kind of ['working', 'information']) {
            const brief = made([
                { id: 'Q1', kind: 'question', text: 'Who pays for the extra water is still undecided until the meter readings are in', at: '02:00' },
                { id: 'P1', kind: 'later', text: 'Who pays for the extra water (the committee is waiting for the meter readings)' },
            ], { kind });
            // A working meeting shows what was put off under Still open; an information meeting shows the question, and the other line goes
            const shown = [...brief.sections.open, ...brief.levels!.also].map((l) => l.id).filter((id) => id === 'Q1' || id === 'P1');
            expect(shown).toEqual([kind === 'working' ? 'P1' : 'Q1']);
        }
    });
    it('a request to another person is not listed beside the same action', () => {
        const brief = made([{ id: 'A1', kind: 'action', text: 'Order the forty hedge plants from the nursery', owner: 'Ben Holt', at: '01:00' }], {
            kind: 'information',
            asks: [{ who: 'Ben Holt', text: 'Order the forty hedge plants', by: 'before Friday', quote: 'please order the forty hedge plants', at: '1:00' }],
        });
        expect(brief.levels!.also.map((l) => [l.id, l.label, l.text])).toEqual([['A1', 'Ben Holt', 'Order the forty hedge plants from the nursery (before Friday)']]);
    });
});

describe('the edges of those rules', () => {
    const row: Row = { id: 'A1', kind: 'action', text: 'Order the forty hedge plants from the nursery', owner: 'Anna Berg', at: '01:00' };
    it('a request to somebody else than the owner of the action stays a line of its own', () => {
        const brief = made([row], { kind: 'information', asks: [{ who: 'Ben Holt', text: 'Order the forty hedge plants', quote: 'please order the forty hedge plants', at: '1:00' }] });
        expect(brief.levels!.also.map((l) => l.label)).toEqual(['Anna Berg', 'Ben Holt']);
    });
    it('a question answered but still open does not leave its put-off line beside it', () => {
        const brief = made([
            { id: 'Q1', kind: 'question', text: 'Who pays for the extra water is still undecided until the meter readings are in', at: '02:00' },
            { id: 'P1', kind: 'later', text: 'Who pays for the extra water (the committee is waiting for the meter readings)' },
        ], { kind: 'information', questions: [{ id: 'Q1', question: 'Who pays for the extra water', answer: 'Not settled until the meter readings are in', at: '2:00', open: true }] });
        expect(brief.levels!.also.map((l) => l.id)).not.toContain('P1');
        expect(brief.levels!.questions?.map((q) => q.id)).toEqual(['Q1']);
    });
    it('the same words under another owner in the kept list do not take a line out', () => {
        const brief = made([row], { kind: 'information' });
        const list = (who: string): string => `### ${who}\n- [ ] **Order the forty hedge plants from the nursery.** ^aio-abc123`;
        expect(withoutActionsShown(brief, list('Ben Holt')).levels!.also).toHaveLength(1);
        expect(withoutActionsShown(brief, list('Anna Berg')).levels!.also).toHaveLength(0);
    });
    it('a line taken out for a kept action list is no longer named by In short', () => {
        const brief = made([row], { kind: 'information', in_short: [{ text: 'The hedge plants are to be ordered', ids: ['A1'] }] });
        const out = withoutActionsShown(brief, '- [ ] **Order the forty hedge plants from the nursery.** ^aio-abc123');
        expect([out.levels!.also, out.bottom[0].ids]).toEqual([[], []]);
    });
});

describe('a switch of kind that keeps the action list', () => {
    const FOUND = {
        understanding: { purpose: 'Plan the garden', subjects: [] }, metadata: { title: 'Garden' }, participants: [], agenda: [], risks: [], notable_points: [], open_questions: [], deferred_items: [], decisions: [],
        actions: [{ text: 'Order the forty hedge plants from the nursery', owner: 'Ben Holt', quote: 'please order the forty hedge plants', source_timecodes: ['01:00'], state: 'agreed', weight: 'main' }],
    };
    beforeEach(() => {
        resetModel(); freeze(); vi.useFakeTimers({ now: Date.parse('2026-12-15T10:00:00Z'), toFake: ['Date'] });
        ai.answer = (_p, o) => (o?.stablePrefix === CHECK_HEAD ? reply({ fixes: [], missed: [] }) : o?.stablePrefix === LEVELS_HEAD ? reply({ kind: 'working', title: 'Garden' }) : isWhole(o) ? reply(FOUND) : reply({ title: 'Garden', subtitle: '', sections: [] }));
        model.suggest = async () => ok([]);
    });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

    it('does not list under "Also said" an action that still stands in the list', async () => {
        const c = make({ meetingSummaryStyle: 'sections', meetingNoteFunctions: true, meetingLevelsLayout: true } as Partial<AIOrganiserSettings>);
        await seedMeeting(c, 1, LINES);
        const path = c.journal().rec1.notePath;
        const r = new ProcessingRuntime(c.plugin, ports());
        await r.start(); await rest(r);
        expect(c.journal().rec1.stage).toBe('written');
        c.files.set(path, note(c).replace('- [ ] ', '- [x] '));
        const again = await r.regenerate(path, undefined, { reuse: true, kind: 'info' });
        r.stop();
        expect(again.ok).toBe(true);
        expect(note(c)).toContain('- [x] ');
        expect(note(c).split('Order the forty hedge plants')).toHaveLength(2);
    });

    it('reads the talk once: the switch uses the last reading', async () => {
        const c = make({ meetingSummaryStyle: 'sections', meetingNoteFunctions: true, meetingLevelsLayout: true } as Partial<AIOrganiserSettings>);
        await seedMeeting(c, 1, LINES);
        const path = c.journal().rec1.notePath;
        const r = new ProcessingRuntime(c.plugin, ports());
        await r.start(); await rest(r);
        const before = ai.answer;
        let read = 0;
        ai.answer = (p, o) => { if (isWhole(o) && o?.stablePrefix !== CHECK_HEAD && o?.stablePrefix !== LEVELS_HEAD) read++; return before(p, o); };
        const again = await r.regenerate(path, undefined, { kind: 'info' });
        r.stop();
        expect([again.ok, read]).toEqual([true, 0]);
    });
});
